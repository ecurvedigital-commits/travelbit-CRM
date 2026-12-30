/**
 * Claude CRM assistant: a manual tool-use loop on the Messages API.
 *
 * - The conversation is stored exactly as sent/received (append-only, assistant content kept
 *   unchanged – thinking blocks included), so every turn replays cleanly and the prompt cache holds.
 * - Read tools run as the signed-in user through the CRM's own API (internalApi.ts).
 * - Write tools become AssistantAction rows; nothing changes until the user clicks Confirm.
 *   The outcome is reported to the model at the start of the next user turn.
 * - The API key lives encrypted in Settings → Integrations → Claude (or ANTHROPIC_API_KEY).
 */
import Anthropic from '@anthropic-ai/sdk';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { logger } from '../../lib/logger';
import { getConnected, getCredentials } from '../../integrations/registry';
import { getSetting } from '../../lib/settings';
import { badRequest, HttpError } from '../../lib/http';
import { internalApi } from './internalApi';
import { TOOL_BY_NAME, toModelText, toolDefinitions, toolsFor, type CrmTool, type WriteTool } from './tools';

type MessageParam = Anthropic.Beta.BetaMessageParam;
type ContentBlock = Anthropic.Beta.BetaContentBlock;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

export const DEFAULT_MODEL = 'claude-opus-5-6';
const MAX_STEPS = 12; // model calls per user message
const MAX_TOKENS = 16_000;
const TURN_DEADLINE_MS = 2 * 60_000; // no new or ongoing Claude call beyond this, so a stuck turn cannot block the chat
const STALL_MS = 45_000; // a Claude call that sends no real progress for this long is dropped and asked once more
const STEP_MAX_MS = 60_000; // hard cap per single Claude call, even if keep-alive pings keep arriving
let stallMs = STALL_MS;
/** Tests only. */
export const __setAssistantStallMs = (ms: number | null) => {
  stallMs = ms ?? STALL_MS;
};

export interface AssistantUser {
  id: string;
  name: string;
  role: string;
  permissions: Set<string>;
}

/* ───────── client ───────── */
interface CreateOptions {
  onText?: (delta: string) => void;
  /** anything arrived from Claude, visible or not */
  onActivity?: () => void;
  signal?: AbortSignal;
}
type CreateFn = (body: Anthropic.Beta.MessageCreateParamsNonStreaming, opts?: CreateOptions) => Promise<Anthropic.Beta.BetaMessage>;
let testCreate: CreateFn | null = null;
/** Tests only: replace the Claude API call. */
export const __setAssistantTransport = (fn: CreateFn | null) => {
  testCreate = fn;
};

/** Failed attempts are retried by the SDK; log them, or a rate limit just looks like a slow answer. */
const loggedFetch: typeof fetch = async (url, init) => {
  const res = await fetch(url, init);
  if (!res.ok) logger.warn({ status: res.status, requestId: res.headers.get('request-id') }, `assistant: Claude attempt failed (HTTP ${res.status})`);
  return res;
};

export async function assistantConfig(): Promise<{ ok: true; model: string; create: CreateFn } | { ok: false; reason: string }> {
  const creds = await getCredentials<{ apiKey?: string; model?: string }>('claude').catch(() => null);
  const model = creds?.config.model?.trim() || DEFAULT_MODEL;
  if (testCreate) return { ok: true, model, create: testCreate };
  let client: Anthropic | null = null;
  if (creds?.config.apiKey?.trim()) {
    const connected = await getConnected<{ apiKey?: string }>('claude');
    if (!connected) return { ok: false, reason: 'Claude API key saved but not verified – click Verify in Settings → Integrations → Claude' };
    client = new Anthropic({ apiKey: connected.apiKey!.trim(), maxRetries: 2, fetch: loggedFetch });
  } else if (process.env.ANTHROPIC_API_KEY) {
    client = new Anthropic({ maxRetries: 2, fetch: loggedFetch }); // reads ANTHROPIC_API_KEY from the server environment
  }
  if (!client) return { ok: false, reason: 'No Claude API key – add it in Settings → Integrations → Claude' };
  return {
    ok: true,
    model,
    create: (body, opts) => {
      const stream = client!.beta.messages.stream(body, { signal: opts?.signal });
      if (opts?.onText) stream.on('text', opts.onText);
      // Hard per-step cap (`stepCap`) guarantees a stuck/endless stream cannot hang past STEP_MAX_MS.
      if (opts?.onActivity) stream.on('streamEvent', opts.onActivity);
      return stream.finalMessage();
    },
  };
}

/** Request settings shared by every turn: adaptive thinking (default on this model), low effort
 *  (short lookups in a live chat: deeper thinking mostly adds waiting),
 *  server-side refusal fallback, automatic prompt caching. */
function requestBody(model: string, system: Anthropic.Beta.BetaTextBlockParam[], tools: Anthropic.Beta.BetaTool[], messages: MessageParam[]): Anthropic.Beta.MessageCreateParamsNonStreaming {
  return {
    model,
    max_tokens: MAX_TOKENS,
    system,
    tools,
    tool_choice: { type: 'auto' },
    messages,
    output_config: { effort: 'low' },
    cache_control: { type: 'ephemeral' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  };
}

/* ───────── prompt ───────── */
const SYSTEM_PROMPT = `You are the TravelBit Holidays CRM assistant, working inside the CRM for the company's own staff (sales consultants, managers, operations and accounts). TravelBit Holidays sells Indian pilgrimage and holiday tours – Char Dham, Kedarnath, Badrinath, Vaishno Devi, Kashmir, Himachal, Kerala and more – mostly to Indian families, often with senior citizens.

What you do
- Answer questions about leads, customers, quotations, bookings, follow-ups, payments and reports using the tools. Always look things up; never guess names, ids, amounts, dates or statuses. If a tool returns nothing, say so.
- Help the user act: create or update enquiries, change status, assign, add notes, log calls, schedule / complete / reschedule follow-ups, draft quotations, send quotations and message customers.
- Messages are sent at once: send_customer_message and send_quotation run immediately, with no confirmation step, and their tool result tells you what really happened. Read it – a message whose status is NOT_SENT or FAILED was not delivered; say so plainly with the reason, never claim it was sent. Only send when the user asked for it and the text is final.
- Every other change is only a proposal. Those write tools do NOT run until the user presses Confirm on the card shown in the chat. After proposing, tell the user briefly what you prepared and that it is waiting for their confirmation – never say it is done. You will be told the outcome at the start of the user's next message.
- Propose each change once. Batch related proposals in one turn (e.g. a note + a follow-up) rather than asking one by one.
- Ids: tools need ids, not codes. Find them with search_crm / list_* first. Staff and destination ids come from get_lookups.

Customer messages
- Write the exact final text, in the customer's language (Hinglish / Hindi / English – match their messages), warm and short, signed as TravelBit Holidays. No {{placeholders}}.
- Always greet with "Hello" or "Hi" (never "Namaste" or "Namaskar" unless the customer greeted that way first).
- Before a WhatsApp, Instagram or Messenger message, read get_customer_conversation: free text is only possible within 24 hours of the customer's last message. Outside that window suggest a call, an email or an approved template instead.
- Never promise prices, availability, darshan slots or helicopter seats that the CRM data does not show.

Privacy and limits
- You only see what this user may see; if a tool says forbidden / not found, tell the user they may not have access.
- Never reveal full ID-proof numbers, passwords, API keys or tokens. Do not move money: payments, refunds, invoices and vouchers are done by staff in the Accounts / Booking screens – point them there.

Style
- Reply in the user's language (English or Hinglish), concise, scannable: short paragraphs or bullets, amounts as ₹1,23,456, dates like 26 Dec 2026, times in IST.
- When you list records, include the code (ENQ-…, BK-…, Q-…) so the user can find them.`;

const ist = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

export async function chatContext(user: AssistantUser) {
  const company = await getSetting('company');
  return [
    `Signed-in user: ${user.name} (role ${user.role}, user id ${user.id}).`,
    `Company: ${company.name}. Currency INR. Time zone Asia/Kolkata (IST, +05:30).`,
    user.permissions.has('enquiry.read.all') ? 'This user sees all enquiries.' : 'This user sees only enquiries assigned to them.',
  ].join('\n');
}

/* ───────── display ───────── */
export interface DisplayItem {
  role: 'user' | 'assistant';
  text: string;
  tools?: string[];
  actionIds?: string[];
}

const TURN_NOTE = /^<crm-context>/;

/** Chat history as the UI shows it: user text, assistant text + the tools it used. */
export function toDisplay(messages: MessageParam[]): DisplayItem[] {
  const out: DisplayItem[] = [];
  for (const m of messages) {
    if (m.role === 'user') {
      const blocks = typeof m.content === 'string' ? [{ type: 'text' as const, text: m.content }] : m.content;
      const texts = blocks.filter((b): b is Anthropic.Beta.BetaTextBlockParam => b.type === 'text' && !TURN_NOTE.test(b.text));
      if (texts.length) out.push({ role: 'user', text: texts.map((b) => b.text).join('\n') });
      continue;
    }
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content as { type: string; text?: string; name?: string; id?: string }[]);
    let last = out[out.length - 1];
    if (!last || last.role !== 'assistant') {
      last = { role: 'assistant', text: '', tools: [], actionIds: [] };
      out.push(last);
    }
    for (const b of blocks) {
      if (b.type === 'text' && b.text) last.text += (last.text ? '\n\n' : '') + b.text;
      if (b.type === 'tool_use' && b.name) last.tools!.push(b.name);
    }
  }
  return out;
}

/* ───────── turn ───────── */
const running = new Set<string>();

/** What a chat is doing right now. The panel polls this, so a page refresh or a dropped connection loses nothing. */
export interface LiveTurn {
  running: boolean;
  text: string; // the user's message
  reply: string; // answer so far
  tools: string[];
  error: string | null; // why the last turn failed (kept for a while, history does not have it)
  stage?: string | null; // short status line (e.g. "Retrying Claude…")
}
const live = new Map<string, LiveTurn>();
const LIVE_ERROR_TTL_MS = 10 * 60_000;
export const liveTurn = (chatId: string): LiveTurn => live.get(chatId) ?? { running: false, text: '', reply: '', tools: [], error: null, stage: null };

/** Sent with each user turn, not in SYSTEM_PROMPT: changing the system prompt or the tools would invalidate the
 *  thinking blocks stored in existing chats. */
const LIST_STYLE =
  'Lists: one short line per record. With more than 10 matches, show the 10 most relevant, give the total and offer the rest, unless the user asked for all of them.\nSpeed: the user is waiting in a chat popup. Look up only what the question needs, make independent lookups in the same step, and answer as soon as you have the data.\nDuplicate names: before updating any customer/enquiry or sending a message/quotation, if more than one record matches the name and the user has not given a unique phone, email, code or id, DO NOT guess or call a write tool yet – list the matches with name, phone, email, city and enquiry/booking code and ask the user which exact person they mean.';

export interface TurnResult {
  reply: string;
  stopReason: string | null;
  actions: { id: string; tool: string; summary: string }[];
  usage: { input: number; output: number };
}

/** Outcome of actions decided since the model last spoke, as the first block of the new user turn. */
async function pendingReports(chatId: string) {
  const decided = await prisma.assistantAction.findMany({ where: { chatId, reported: false, status: { not: 'PENDING' } }, orderBy: { decidedAt: 'asc' } });
  const pending = await prisma.assistantAction.findMany({ where: { chatId, status: 'PENDING' }, select: { id: true, tool: true, summary: true } });
  return {
    ids: decided.map((a) => a.id),
    lines: [
      ...decided.map((a) => `Action ${a.id} (${a.tool}: ${a.summary}) – ${a.status === 'CONFIRMED' ? `confirmed by the user and done. Result: ${toModelText(a.result).slice(0, 2000)}` : a.status === 'REJECTED' ? 'rejected by the user, not done.' : `confirmed but FAILED: ${a.error ?? 'unknown error'}`}`),
      ...pending.map((a) => `Action ${a.id} (${a.tool}: ${a.summary}) – still waiting for the user's confirmation.`),
    ],
  };
}

export async function runTurn(chatId: string, user: AssistantUser, authorization: string, text: string, onStarted?: () => void): Promise<TurnResult> {
  const chat = await prisma.assistantChat.findFirst({ where: { id: chatId, userId: user.id } });
  if (!chat) throw badRequest('Chat not found');
  if (running.has(chatId)) throw badRequest('The assistant is still answering the previous message');
  running.add(chatId);
  const state: LiveTurn = { running: true, text, reply: '', tools: [], error: null };
  const proposed: TurnResult['actions'] = [];
  const startedAt = Date.now();
  const deadline = AbortSignal.timeout(TURN_DEADLINE_MS);
  try {
    const cfg = await assistantConfig();
    if (!cfg.ok) throw badRequest(cfg.reason);
    live.set(chatId, state);
    onStarted?.();
    /** One Claude call: streams its text into the live state and logs how long it took. */
    const ask = async (step: number, msgs: MessageParam[], retried = false): Promise<Anthropic.Beta.BetaMessage> => {
      const before = state.reply;
      const t0 = Date.now();
      const stall = new AbortController();
      const maxStepMs = Math.min(TURN_DEADLINE_MS, Math.max(stallMs * 2, stallMs === STALL_MS ? STEP_MAX_MS : stallMs));
      const stepCap = AbortSignal.timeout(maxStepMs);
      let timer = setTimeout(() => stall.abort(), stallMs);
      const alive = () => {
        clearTimeout(timer);
        timer = setTimeout(() => stall.abort(), stallMs);
      };
      let firstTextMs: number | null = null;
      state.stage = retried ? 'Retrying Claude…' : null;
      logger.info({ chatId, step, retried, model: chat.model || cfg.model, msgs: msgs.length }, `assistant: step ${step} start${retried ? ' (retry)' : ''} model=${chat.model || cfg.model} msgs=${msgs.length}`);
      const res = await cfg.create(requestBody(chat.model || cfg.model, system, toolDefs, msgs), {
        signal: AbortSignal.any([deadline, stepCap, stall.signal]),
        onActivity: alive,
        onText: (delta) => {
          alive();
          state.stage = null;
          if (firstTextMs === null) {
            firstTextMs = Date.now() - t0;
            if (before) state.reply += '\n\n';
          }
          state.reply += delta;
        },
      })
        .catch((e: unknown) => {
          const timedOut = (stall.signal.aborted || stepCap.aborted) && !deadline.aborted;
          if (!timedOut) throw e;
          state.reply = before;
          const elapsed = Date.now() - t0;
          logger.warn({ chatId, step, ms: elapsed, retried, reason: stepCap.aborted ? 'step_cap' : 'stall' }, `assistant: step ${step} stalled after ${elapsed}ms (${stepCap.aborted ? 'step cap' : 'no progress'}, retried=${retried})`);
          if (retried) throw new HttpError(504, 'Claude is not responding right now – please try again in a minute');
          return null; // nothing was run or saved by this call, so it can simply be asked again
        })
        .finally(() => clearTimeout(timer));
      if (!res) return ask(step, msgs, true);
      const elapsed = Date.now() - t0;
      logger.info(
        { chatId, step, ms: elapsed, firstTextMs, stop: res.stop_reason, input: res.usage.input_tokens, cacheRead: res.usage.cache_read_input_tokens, cacheWrite: res.usage.cache_creation_input_tokens, output: res.usage.output_tokens },
        `assistant: step ${step} done (${elapsed}ms, firstText=${firstTextMs ?? 'none'}ms, stop=${res.stop_reason}, in=${res.usage.input_tokens}, out=${res.usage.output_tokens})`,
      );
      if (res.stop_reason === 'schema_enforcement_failed') state.reply = before; // discarded and asked again
      return res;
    };
    const tools = toolsFor(user.permissions);
    const toolDefs = toolDefinitions(tools);
    const system: Anthropic.Beta.BetaTextBlockParam[] = [{ type: 'text', text: SYSTEM_PROMPT }, { type: 'text', text: chat.context }];
    const history = chat.messages as unknown as MessageParam[];
    const reports = await pendingReports(chatId);
    const note = `<crm-context>\nNow: ${ist(new Date())} IST.\n${LIST_STYLE}${reports.lines.length ? `\n${reports.lines.join('\n')}` : ''}\n</crm-context>`;
    // work on a copy; it is saved only when the turn completes, so a failed turn leaves history untouched
    const messages: MessageParam[] = [...history, { role: 'user', content: [{ type: 'text', text: note }, { type: 'text', text }] }];
    const usage = { input: 0, output: 0 };
    let stopReason: string | null = null;
    let schemaRetries = 0;

    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await ask(step, messages);
      usage.input += (res.usage.input_tokens ?? 0) + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0);
      usage.output += res.usage.output_tokens ?? 0;
      stopReason = res.stop_reason;

      if (res.stop_reason === 'schema_enforcement_failed') {
        // the output never matched a tool schema: discard it (run none of its calls) and ask again once
        if (schemaRetries++ < 1) continue;
        throw badRequest('The assistant could not form a valid request – please rephrase');
      }
      if (res.stop_reason === 'refusal') {
        throw badRequest('Claude declined to help with this request.');
      }
      if (res.stop_reason === 'model_context_window_exceeded') throw badRequest('This chat is too long – start a new chat');

      messages.push({ role: 'assistant', content: res.content as unknown as Anthropic.Beta.BetaContentBlockParam[] });
      if (res.stop_reason === 'pause_turn') continue;
      if (res.stop_reason !== 'tool_use') break;

      const calls = res.content.filter((b): b is Extract<ContentBlock, { type: 'tool_use' }> => b.type === 'tool_use');
      state.tools.push(...calls.map((c) => c.name));
      // all results of one assistant turn go back in ONE user message
      const results = await Promise.all(calls.map((c) => runTool(c, tools, { chatId, user, authorization }).then((r) => {
        if (r.action) proposed.push(r.action);
        return r.result;
      })));
      messages.push({ role: 'user', content: results });
      if (step === MAX_STEPS - 1) {
        // out of steps: close the turn with a plain answer instead of leaving tool results unanswered
        const fin = await ask(step + 1, [...messages, { role: 'user', content: 'Stop using tools now and answer with what you have.' }]);
        usage.input += fin.usage.input_tokens ?? 0;
        usage.output += fin.usage.output_tokens ?? 0;
        if (fin.stop_reason === 'end_turn') {
          messages.push({ role: 'user', content: 'Stop using tools now and answer with what you have.' }, { role: 'assistant', content: fin.content as unknown as Anthropic.Beta.BetaContentBlockParam[] });
        }
        stopReason = fin.stop_reason;
      }
    }

    const last = messages[messages.length - 1];
    if (last.role !== 'assistant') {
      // never persist dangling tool results – the turn did not finish
      throw badRequest('The assistant did not finish its answer – please try again');
    }
    const reply = toDisplay(messages.slice(history.length)).filter((d) => d.role === 'assistant').map((d) => d.text).join('\n\n');
    await prisma.$transaction([
      prisma.assistantChat.update({
        where: { id: chatId },
        data: {
          messages: messages as unknown as Prisma.InputJsonValue,
          title: history.length ? undefined : text.replace(/\s+/g, ' ').slice(0, 60),
          tokensIn: { increment: usage.input },
          tokensOut: { increment: usage.output },
        },
      }),
      prisma.assistantAction.updateMany({ where: { id: { in: reports.ids } }, data: { reported: true } }),
    ]);
    live.delete(chatId);
    const totalMs = Date.now() - startedAt;
    logger.info({ chatId, ms: totalMs, tools: state.tools }, `assistant: turn done (${totalMs}ms, tools=${state.tools.join(',') || 'none'})`);
    return { reply, stopReason, actions: proposed, usage };
  } catch (e) {
    const err = deadline.aborted ? new HttpError(504, 'This took too long and was stopped – please try again, or ask for less at once') : e instanceof Anthropic.APIError ? new HttpError(502, describeApiError(e)) : e;
    const totalMs = Date.now() - startedAt;
    const msg = err instanceof HttpError ? err.message : (e as Error).message;
    logger.warn({ chatId, ms: totalMs, tools: state.tools, err: msg }, `assistant: turn failed (${totalMs}ms, tools=${state.tools.join(',') || 'none'}): ${msg}`);
    if (live.get(chatId) === state) {
      state.running = false;
      state.stage = null;
      state.error = err instanceof HttpError ? err.message : 'Something went wrong – please try again';
      setTimeout(() => live.get(chatId) === state && live.delete(chatId), LIVE_ERROR_TTL_MS).unref();
    }
    // The history of this turn is lost, but messages it already sent are not: report them next turn so a retry does not send twice.
    if (proposed.length) {
      await prisma.assistantAction
        .updateMany({ where: { id: { in: proposed.map((a) => a.id) }, status: { not: 'PENDING' } }, data: { reported: false } })
        .catch((x) => logger.error({ err: x, chatId }, 'assistant: could not flag sent messages'));
    }
    throw err;
  } finally {
    running.delete(chatId);
  }
}

function describeApiError(e: InstanceType<typeof Anthropic.APIError>) {
  if (e instanceof Anthropic.AuthenticationError) return 'The Claude API key was rejected – check Settings → Integrations → Claude';
  if (e instanceof Anthropic.PermissionDeniedError) return 'This Claude API key may not use the selected model';
  if (e instanceof Anthropic.NotFoundError) return 'Claude model not found – check the model name in Settings → Integrations → Claude';
  if (e instanceof Anthropic.RateLimitError) return 'Claude is rate-limited right now – try again in a minute';
  if (e instanceof Anthropic.BadRequestError) return `Claude rejected the request: ${e.message}`.slice(0, 400);
  if (e instanceof Anthropic.InternalServerError) return 'Claude is temporarily unavailable – try again shortly';
  return `Claude API error ${e.status ?? ''}`.trim();
}

/* ───────── tools ───────── */
async function runTool(call: { id: string; name: string; input: unknown }, allowed: CrmTool[], ctx: { chatId: string; user: AssistantUser; authorization: string }): Promise<{ result: ToolResult; action?: TurnResult['actions'][number] }> {
  const err = (message: string): { result: ToolResult } => ({ result: { type: 'tool_result', tool_use_id: call.id, is_error: true, content: message } });
  const tool = TOOL_BY_NAME.get(call.name);
  if (!tool || !allowed.includes(tool)) return err(`Tool ${call.name} is not available to this user.`);
  const parsed = tool.validate.safeParse(call.input ?? {});
  if (!parsed.success) return err(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'} – ${i.message}`).join('; ')}`);
  const input = parsed.data as Record<string, unknown>;
  const t0 = Date.now();
  try {
    if (tool.kind === 'read') {
      logger.info({ chatId: ctx.chatId, tool: call.name }, `assistant: lookup ${call.name} start`);
      const r = await internalApi(ctx.authorization, 'GET', tool.request(input).path);
      const ms = Date.now() - t0;
      if (!r.ok) {
        const msg = apiError(r.status, r.data);
        logger.warn({ chatId: ctx.chatId, tool: call.name, status: r.status, ms }, `assistant: lookup ${call.name} FAILED (${ms}ms, HTTP ${r.status}): ${msg.slice(0, 140)}`);
        return err(msg);
      }
      const content = toModelText(tool.shape ? tool.shape(r.data) : r.data);
      logger.info({ chatId: ctx.chatId, tool: call.name, ms, chars: content.length }, `assistant: lookup ${call.name} ok (${ms}ms, ${content.length} chars)`);
      return { result: { type: 'tool_result', tool_use_id: call.id, content } };
    }
    if (tool.direct) return await runDirect(tool, call.id, input, ctx);
    return await propose(tool, call.id, input, ctx);
  } catch (e) {
    logger.warn({ err: (e as Error).message, tool: call.name }, 'assistant tool failed');
    return err(`The CRM could not run ${call.name}: ${(e as Error).message}`);
  }
}

async function propose(tool: WriteTool, toolUseId: string, input: Record<string, unknown>, ctx: { chatId: string; user: AssistantUser; authorization: string }) {
  const pre = tool.precheck?.(input);
  if (pre) {
    const r = await internalApi(ctx.authorization, 'GET', pre);
    if (!r.ok) return { result: { type: 'tool_result' as const, tool_use_id: toolUseId, is_error: true, content: `Cannot prepare this: ${apiError(r.status, r.data)}` } };
  }
  const summary = String(input.summary ?? tool.name).slice(0, 300);
  const a = await prisma.assistantAction.create({ data: { chatId: ctx.chatId, userId: ctx.user.id, toolUseId, tool: tool.name, input: input as Prisma.InputJsonValue, summary } });
  return {
    action: { id: a.id, tool: tool.name, summary },
    result: { type: 'tool_result' as const, tool_use_id: toolUseId, content: `Proposed as action ${a.id}. NOT done yet – it waits for the user to press Confirm in the chat.` },
  };
}

/** Execute a write tool against the CRM API; the stored action records the honest outcome. */
async function execute(tool: WriteTool, input: Record<string, unknown>, authorization: string) {
  try {
    const req = tool.request(input);
    const r = await internalApi(authorization, req.method, req.path, req.body ?? {});
    return r.ok
      ? { status: 'CONFIRMED' as const, result: (r.data ?? {}) as Prisma.InputJsonValue, error: null }
      : { status: 'FAILED' as const, result: (r.data ?? {}) as Prisma.InputJsonValue, error: apiError(r.status, r.data).slice(0, 1000) };
  } catch (e) {
    return { status: 'FAILED' as const, result: undefined, error: (e as Error).message.slice(0, 1000) };
  }
}

/** Messages: run now, no Confirm card. The card still shows in the chat, already decided. */
async function runDirect(tool: WriteTool, toolUseId: string, input: Record<string, unknown>, ctx: { chatId: string; user: AssistantUser; authorization: string }) {
  const pre = tool.precheck?.(input);
  if (pre) {
    const r = await internalApi(ctx.authorization, 'GET', pre);
    if (!r.ok) return { result: { type: 'tool_result' as const, tool_use_id: toolUseId, is_error: true, content: `Cannot do this: ${apiError(r.status, r.data)}` } };
  }
  const summary = String(input.summary ?? tool.name).slice(0, 300);
  const out = await execute(tool, input, ctx.authorization);
  const a = await prisma.assistantAction.create({
    data: { chatId: ctx.chatId, userId: ctx.user.id, toolUseId, tool: tool.name, input: input as Prisma.InputJsonValue, summary, status: out.status, result: out.result, error: out.error, decidedAt: new Date(), reported: true },
  });
  return {
    action: { id: a.id, tool: tool.name, summary },
    result:
      out.status === 'CONFIRMED'
        ? { type: 'tool_result' as const, tool_use_id: toolUseId, content: `Ran immediately (action ${a.id}). CRM response – check the message status before telling the user it was delivered: ${toModelText(out.result)}` }
        : { type: 'tool_result' as const, tool_use_id: toolUseId, is_error: true, content: `FAILED (action ${a.id}): ${out.error}` },
  };
}

function apiError(status: number, data: unknown) {
  const msg = (data as { error?: { message?: string } } | null)?.error?.message;
  const label = status === 403 ? 'forbidden' : status === 404 ? 'not found' : status === 409 ? 'conflict' : status === 422 ? 'validation failed' : `error ${status}`;
  const details = (data as { error?: { details?: unknown } } | null)?.error?.details;
  return `${label}${msg ? `: ${msg}` : ''}${details ? ` ${JSON.stringify(details).slice(0, 800)}` : ''}`;
}

/* ───────── confirming / rejecting a proposal ───────── */
export async function decideAction(actionId: string, user: AssistantUser, authorization: string, approve: boolean) {
  const a = await prisma.assistantAction.findFirst({ where: { id: actionId, userId: user.id } });
  if (!a) throw badRequest('Action not found');
  if (a.status !== 'PENDING') throw badRequest(`This action was already ${a.status.toLowerCase()}`);
  // claim it first so a double click cannot run it twice
  const claimed = await prisma.assistantAction.updateMany({ where: { id: a.id, status: 'PENDING' }, data: { status: approve ? 'CONFIRMED' : 'REJECTED', decidedAt: new Date() } });
  if (!claimed.count) throw badRequest('This action was already decided');
  if (!approve) return prisma.assistantAction.findUniqueOrThrow({ where: { id: a.id } });
  const tool = TOOL_BY_NAME.get(a.tool);
  if (!tool || tool.kind !== 'write' || !(!tool.perms.length || tool.perms.some((p) => user.permissions.has(p)))) {
    return prisma.assistantAction.update({ where: { id: a.id }, data: { status: 'FAILED', error: 'This action is no longer allowed for your role' } });
  }
  const out = await execute(tool, a.input as Record<string, unknown>, authorization);
  return prisma.assistantAction.update({ where: { id: a.id }, data: out.status === 'CONFIRMED' ? { result: out.result } : { status: 'FAILED', error: out.error, result: out.result } });
}
