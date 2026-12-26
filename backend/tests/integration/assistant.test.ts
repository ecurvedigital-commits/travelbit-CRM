/**
 * Claude CRM assistant, end-to-end with a scripted Claude transport (no network):
 * reads go through the real API as the user (RBAC + scoping), writes wait for Confirm.
 */
import { beforeAll, afterAll, describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import type { Express } from 'express';
import type Anthropic from '@anthropic-ai/sdk';
import { resetDatabase, getApp, createUser, login, auth } from './helpers';

let app: Express;
let prisma: typeof import('../../src/lib/prisma').prisma;
let S: typeof import('../../src/services/assistant/assistant');
const T: Record<string, string> = {};
const U: Record<string, { id: string; email: string }> = {};
const E: Record<string, { id: string; code: string; customerId: string | null }> = {};

type Body = Anthropic.Beta.MessageCreateParamsNonStreaming;
const requests: Body[] = [];
let script: ((body: Body) => Anthropic.Beta.BetaMessage)[] = [];

const msg = (content: unknown[], stop_reason: string): Anthropic.Beta.BetaMessage =>
  ({ id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: 'claude-opus-5-6', content, stop_reason, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }) as unknown as Anthropic.Beta.BetaMessage;
const toolUse = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input });
const text = (t: string) => ({ type: 'text', text: t });
/** tool_result blocks the CRM sent back in the last request */
const lastResults = (body: Body) => {
  const last = body.messages[body.messages.length - 1];
  return (Array.isArray(last.content) ? last.content : []).filter((b) => b.type === 'tool_result') as Anthropic.Beta.BetaToolResultBlockParam[];
};

beforeAll(async () => {
  await resetDatabase();
  prisma = (await import('../../src/lib/prisma')).prisma;
  S = await import('../../src/services/assistant/assistant');
  S.__setAssistantTransport(async (body) => {
    requests.push(JSON.parse(JSON.stringify(body)));
    const next = script.shift();
    if (!next) throw new Error('unexpected Claude call');
    return next(body);
  });
  app = await getApp();
  for (const role of ['SUPER_ADMIN', 'PARTNER_AGENT'] as const) {
    U[role] = await createUser(role);
    T[role] = (await login(app, U[role].email)).token;
  }
  U.C1 = await createUser('CONSULTANT', { name: 'Consultant One' });
  U.C2 = await createUser('CONSULTANT', { name: 'Consultant Two' });
  T.C1 = (await login(app, U.C1.email)).token;
  for (const [k, phone, who] of [['mine', '9811100001', 'C1'], ['other', '9811100002', 'C2']] as const) {
    const res = await request(app).post('/api/enquiries').set(auth(T.SUPER_ADMIN)).send({ name: `Ravi ${k}`, phone, source: 'CALL', packageInterest: 'Kedarnath Yatra' });
    expect(res.status).toBe(201);
    const id = res.body.id ?? res.body.enquiry?.id;
    expect((await request(app).post(`/api/enquiries/${id}/assign`).set(auth(T.SUPER_ADMIN)).send({ assignedToId: U[who].id })).status).toBe(200);
    E[k] = await prisma.enquiry.findUniqueOrThrow({ where: { id }, select: { id: true, code: true, customerId: true } });
  }
});

afterAll(async () => {
  S?.__setAssistantTransport(null);
  await prisma?.$disconnect();
});

async function newChat(token: string) {
  const res = await request(app).post('/api/assistant/chats').set(auth(token));
  expect(res.status).toBe(201);
  return res.body.id as string;
}

describe('Claude CRM assistant', () => {
  it('customer messages are sent at once – no Confirm step – and the real outcome goes back to Claude', async () => {
    const chatId = await newChat(T.C1);
    script = [
      () => msg([toolUse('tu_m1', 'send_customer_message', { summary: 'Note for Ravi', customerId: E.mine.customerId, channel: 'NOTE', text: 'Called, will share Kedarnath options tomorrow.' })], 'tool_use'),
      (body) => {
        const [r] = lastResults(body);
        expect(r.is_error).toBeFalsy();
        expect(String(r.content)).toMatch(/Ran immediately/);
        return msg([text('Saved the note.')], 'end_turn');
      },
    ];
    const res = await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'Add a note for Ravi' });
    expect(res.status).toBe(200);
    expect(res.body.actions).toHaveLength(1);
    expect(res.body.actions[0].status).toBe('CONFIRMED'); // already done, nothing to press
    expect(await prisma.message.count({ where: { body: 'Called, will share Kedarnath options tomorrow.' } })).toBe(1);
    const a = await prisma.assistantAction.findFirstOrThrow({ where: { chatId } });
    expect(a.reported).toBe(true);
    // a second confirm cannot run it again
    expect((await request(app).post(`/api/assistant/actions/${a.id}/confirm`).set(auth(T.C1))).status).toBe(400);
    // the tool definition tells Claude it is immediate
    const def = (requests[requests.length - 1].tools ?? []).find((t) => 'name' in t && t.name === 'send_customer_message') as { description: string };
    expect(def.description).toMatch(/IMMEDIATELY/);
    expect(def.description).not.toMatch(/NOT executed until/);
  });

  it('partner agents cannot use it', async () => {
    expect((await request(app).get('/api/assistant/chats').set(auth(T.PARTNER_AGENT))).status).toBe(403);
  });

  it('reads CRM data as the user – a consultant only sees their own enquiries', async () => {
    const chatId = await newChat(T.C1);
    script = [
      () => msg([toolUse('tu_1', 'list_enquiries', { query: 'Ravi' })], 'tool_use'),
      (body) => {
        const [r] = lastResults(body);
        expect(r.is_error).toBeFalsy();
        expect(String(r.content)).toContain(E.mine.code);
        expect(String(r.content)).not.toContain(E.other.code); // scoped by the real route
        return msg([text(`You have ${E.mine.code}.`)], 'end_turn');
      },
    ];
    const res = await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'Show my Ravi leads' });
    expect(res.status).toBe(200);
    expect(res.body.reply).toContain(E.mine.code);
    expect(res.body.actions).toEqual([]);
    // the request is built as documented: tools are strict, adaptive defaults, refusal fallback, caching
    const first = requests[requests.length - 2];
    expect(first.model).toBe('claude-opus-5-6');
    expect(first.tools!.every((t) => (t as { strict?: boolean }).strict === true)).toBe(true);
    expect(first.tools!.some((t) => (t as { name: string }).name === 'run_report')).toBe(false); // no report.read for consultants
    expect(first.fallbacks).toBe('default');
    expect(first.output_config?.effort).toBe('low');

    const view = await request(app).get(`/api/assistant/chats/${chatId}`).set(auth(T.C1));
    expect(view.body.items.map((i: { role: string }) => i.role)).toEqual(['user', 'assistant']);
    expect(view.body.items[0].text).toBe('Show my Ravi leads');
    expect(view.body.items[1].tools).toEqual(['list_enquiries']);
  });

  it('a write is only proposed; Confirm runs it through the real route, and the outcome is reported next turn', async () => {
    const chatId = await newChat(T.C1);
    script = [
      () => msg([text('Preparing the note.'), toolUse('tu_n', 'add_enquiry_note', { summary: 'Add note: customer wants helicopter', enquiryId: E.mine.id, body: 'Customer wants helicopter for Kedarnath' })], 'tool_use'),
      (body) => {
        expect(String(lastResults(body)[0].content)).toMatch(/NOT done yet/);
        return msg([text('Note ready – please confirm.')], 'end_turn');
      },
    ];
    const res = await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'Note that he wants a helicopter' });
    expect(res.status).toBe(200);
    expect(res.body.actions).toHaveLength(1);
    const action = res.body.actions[0];
    expect(action.status).toBe('PENDING');
    expect(await prisma.activity.count({ where: { enquiryId: E.mine.id, type: 'NOTE' } })).toBe(0); // nothing happened yet

    const ok = await request(app).post(`/api/assistant/actions/${action.id}/confirm`).set(auth(T.C1));
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('CONFIRMED');
    expect(await prisma.activity.count({ where: { enquiryId: E.mine.id, type: 'NOTE' } })).toBe(1);
    expect((await request(app).post(`/api/assistant/actions/${action.id}/confirm`).set(auth(T.C1))).status).toBe(400); // never twice

    script = [
      (body) => {
        const last = body.messages[body.messages.length - 1];
        const note = (last.content as Anthropic.Beta.BetaTextBlockParam[])[0].text;
        expect(note).toContain(action.id);
        expect(note).toContain('confirmed by the user and done');
        // earlier assistant content is replayed unchanged
        expect(JSON.stringify(body.messages)).toContain('Preparing the note.');
        return msg([text('Done – the note is saved.')], 'end_turn');
      },
    ];
    expect((await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'Did it save?' })).status).toBe(200);
    expect((await prisma.assistantAction.findUniqueOrThrow({ where: { id: action.id } })).reported).toBe(true);
  });

  it('a proposal on a record the user cannot see fails immediately, and invalid input is returned as an error', async () => {
    const chatId = await newChat(T.C1);
    script = [
      () => msg([toolUse('tu_x', 'add_enquiry_note', { summary: 'Note', enquiryId: E.other.id, body: 'x' }), toolUse('tu_y', 'change_enquiry_status', { summary: 'Mark lost', enquiryId: E.mine.id, status: 'LOST' })], 'tool_use'),
      (body) => {
        const [a, b] = lastResults(body); // both results in ONE user message
        expect(a.is_error).toBe(true);
        expect(String(a.content)).toMatch(/not found/i);
        expect(b.is_error).toBe(true);
        expect(String(b.content)).toMatch(/lostReason/);
        return msg([text('I could not do that.')], 'end_turn');
      },
    ];
    const res = await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'Note on the other lead, and mark mine lost' });
    expect(res.status).toBe(200);
    expect(res.body.actions).toEqual([]);
  });

  it('rejecting leaves the record untouched; another user cannot decide or open the chat', async () => {
    const chatId = await newChat(T.C1);
    script = [
      () => msg([toolUse('tu_s', 'change_enquiry_status', { summary: 'Move to CONTACTED', enquiryId: E.mine.id, status: 'CONTACTED' })], 'tool_use'),
      () => msg([text('Confirm to move it.')], 'end_turn'),
    ];
    const res = await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'Mark contacted' });
    const id = res.body.actions[0].id;
    expect((await request(app).post(`/api/assistant/actions/${id}/confirm`).set(auth(T.SUPER_ADMIN))).status).toBe(400);
    expect((await request(app).get(`/api/assistant/chats/${chatId}`).set(auth(T.SUPER_ADMIN))).status).toBe(404);
    const rej = await request(app).post(`/api/assistant/actions/${id}/reject`).set(auth(T.C1));
    expect(rej.body.status).toBe('REJECTED');
    expect((await prisma.enquiry.findUniqueOrThrow({ where: { id: E.mine.id } })).status).toBe('NEW');
  });

  it('a failed turn (refusal) saves nothing, so the history stays valid', async () => {
    const chatId = await newChat(T.C1);
    script = [() => msg([], 'refusal')];
    const res = await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'something' });
    expect(res.status).toBe(400);
    expect((await prisma.assistantChat.findUniqueOrThrow({ where: { id: chatId } })).messages).toEqual([]);
  });

  it('a schema-enforcement failure is discarded and retried once', async () => {
    const chatId = await newChat(T.C1);
    script = [() => msg([toolUse('bad', 'add_enquiry_note', {})], 'schema_enforcement_failed'), () => msg([text('Hello!')], 'end_turn')];
    const res = await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'hi' });
    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('Hello!');
    expect(await prisma.assistantAction.count({ where: { chatId } })).toBe(0);
  });

  it('a background turn answers at once, can be followed through /live, and blocks a second message meanwhile', async () => {
    const chatId = await newChat(T.C1);
    const send = (body: object) => request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send(body);
    const live = (t = T.C1) => request(app).get(`/api/assistant/chats/${chatId}/live`).set(auth(t));
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    S.__setAssistantTransport(async (body, opts) => {
      requests.push(JSON.parse(JSON.stringify(body)));
      opts?.onText?.('Half ');
      await gate;
      opts?.onText?.('done.');
      return msg([text('Half done.')], 'end_turn');
    });
    const started = await send({ text: 'slow one', background: true });
    expect(started.status).toBe(202);
    expect(started.body.running).toBe(true);
    expect((await live()).body).toMatchObject({ running: true, text: 'slow one', reply: 'Half ' });
    expect((await live(T.SUPER_ADMIN)).status).toBe(404);
    expect((await send({ text: 'again', background: true })).status).toBe(400);
    release();
    await vi.waitFor(async () => expect((await live()).body.running).toBe(false), 5000);
    const view = await request(app).get(`/api/assistant/chats/${chatId}`).set(auth(T.C1));
    expect(view.body.items[1].text).toBe('Half done.');
  });

  it('a turn that fails after sending a message shows its error and tells Claude about the message next time', async () => {
    const chatId = await newChat(T.C1);
    script = [
      () => msg([toolUse('tu_f', 'send_customer_message', { summary: 'Note for Ravi', customerId: E.mine.customerId, channel: 'NOTE', text: 'Sent before failing' })], 'tool_use'),
      () => msg([], 'refusal'),
      (body) => {
        expect(JSON.stringify(body.messages)).toContain('confirmed by the user and done');
        return msg([text('Already saved.')], 'end_turn');
      },
    ];
    S.__setAssistantTransport(async (body) => script.shift()!(body));
    const url = `/api/assistant/chats/${chatId}`;
    expect((await request(app).post(`${url}/messages`).set(auth(T.C1)).send({ text: 'note it', background: true })).status).toBe(202);
    await vi.waitFor(async () => expect((await request(app).get(`${url}/live`).set(auth(T.C1))).body.error).toMatch(/declined/), 5000);
    await vi.waitFor(async () => expect((await prisma.assistantAction.findFirstOrThrow({ where: { chatId } })).reported).toBe(false), 5000);
    expect((await request(app).post(`${url}/messages`).set(auth(T.C1)).send({ text: 'note it' })).status).toBe(200);
  });

  it('a lead created just after midnight IST counts as that day, and list rows are trimmed', async () => {
    await prisma.enquiry.update({ where: { id: E.mine.id }, data: { createdAt: new Date('2026-03-10T00:30:00+05:30'), gclid: 'track-me' } });
    const day = (d: string) => request(app).get(`/api/enquiries?from=${d}&to=${d}`).set(auth(T.C1));
    expect((await day('2026-03-10')).body.total).toBe(1);
    expect((await day('2026-03-09')).body.total).toBe(0);
    const chatId = await newChat(T.C1);
    S.__setAssistantTransport(async (body) => {
      const [r] = lastResults(body);
      if (!r) return msg([toolUse('tu_d', 'list_enquiries', { from: '2026-03-10', to: '2026-03-10' })], 'tool_use');
      expect(String(r.content)).toContain(E.mine.code);
      expect(String(r.content)).not.toContain('track-me');
      return msg([text('One lead.')], 'end_turn');
    });
    expect((await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'leads' })).status).toBe(200);
  });

  it('a stalled Claude call is asked again once; a second stall ends the turn with an error', async () => {
    const chatId = await newChat(T.C1);
    const hang = (signal?: AbortSignal) => new Promise<never>((_r, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted'))));
    let calls = 0;
    S.__setAssistantStallMs(100);
    try {
      S.__setAssistantTransport(async (_b, opts) => {
        if (++calls === 1) {
          opts?.onText?.('Half an ans');
          return hang(opts?.signal);
        }
        return msg([text('Full answer.')], 'end_turn');
      });
      const send = () => request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'hi' });
      const ok = await send();
      expect(ok.status).toBe(200);
      expect(ok.body.reply).toBe('Full answer.');
      expect(calls).toBe(2);
      calls = 0;
      S.__setAssistantTransport(async (_b, opts) => {
        calls++;
        return hang(opts?.signal);
      });
      const bad = await send();
      expect(bad.status).toBe(504);
      expect(calls).toBe(2);
    } finally {
      S.__setAssistantStallMs(null);
    }
  });

  it('today’s follow-ups go to Claude as short rows with IST times, by the Indian calendar day', async () => {
    const { businessDay } = await import('../../src/services/automation/time');
    const { start, end } = businessDay();
    // 00:10 and 23:50 IST are "today" whatever time zone the server runs in; one minute before midnight is not
    const add = (title: string, dueAt: Date) => prisma.followUp.create({ data: { title, dueAt, type: 'CALL', enquiryId: E.mine.id, customerId: E.mine.customerId, assignedToId: U.C1.id, attachments: [{ name: 'secret-file.pdf' }] } });
    await add('early', new Date(start.getTime() + 600_000));
    await add('late', new Date(end.getTime() - 600_000));
    await add('yesterday', new Date(start.getTime() - 60_000));
    const chatId = await newChat(T.C1);
    S.__setAssistantTransport(async (body) => {
      const [r] = lastResults(body);
      if (!r) return msg([toolUse('tu_fu', 'list_follow_ups', { tab: 'today' })], 'tool_use');
      const d = JSON.parse(String(r.content));
      expect(d.items.map((i: { title: string }) => i.title)).toEqual(['early', 'late']);
      expect(d.items[0].due).toMatch(/12:10 am IST$/i);
      expect(d.items[0].enquiry.code).toBe(E.mine.code);
      expect(d.items[0].customer.name).toBe('Ravi mine');
      expect(String(r.content)).not.toContain('secret-file');
      return msg([text('Two calls.')], 'end_turn');
    });
    const res = await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'What are my follow-ups today?' });
    expect(res.status).toBe(200);
    expect(res.body.reply).toBe('Two calls.');
  });

  it('a long conversation reaches Claude with its latest messages', async () => {
    const conv = await prisma.conversation.create({ data: { customerId: E.mine.customerId!, channel: 'WHATSAPP' } });
    await prisma.message.createMany({ data: Array.from({ length: 60 }, (_v, i) => ({ conversationId: conv.id, direction: 'INBOUND' as const, channel: 'WHATSAPP' as const, status: 'DELIVERED' as const, body: `line-${i}.`, createdAt: new Date(Date.now() - (60 - i) * 60_000) })) });
    const chatId = await newChat(T.C1);
    S.__setAssistantTransport(async (body) => {
      const [r] = lastResults(body);
      if (!r) return msg([toolUse('tu_c', 'get_customer_conversation', { customerId: E.mine.customerId })], 'tool_use');
      expect(String(r.content)).toContain('line-59.');
      expect(String(r.content)).not.toContain('line-0.');
      return msg([text('Read.')], 'end_turn');
    });
    expect((await request(app).post(`/api/assistant/chats/${chatId}/messages`).set(auth(T.C1)).send({ text: 'what did he write?' })).status).toBe(200);
  });

  it('reports when no Claude key is configured', async () => {
    S.__setAssistantTransport(null);
    const prev = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    const st = await request(app).get('/api/assistant/status').set(auth(T.C1));
    expect(st.body.available).toBe(false);
    expect(st.body.reason).toMatch(/Claude API key/);
    if (prev) process.env.ANTHROPIC_API_KEY = prev;
  });
});
