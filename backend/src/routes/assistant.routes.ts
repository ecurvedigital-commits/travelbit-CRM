/**
 * Claude CRM assistant – every staff role with `assistant.use`.
 * Chats are private to their owner. Proposed changes run only on POST /actions/:id/confirm.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import type Anthropic from '@anthropic-ai/sdk';
import { prisma } from '../lib/prisma';
import { ah, badRequest, notFound } from '../lib/http';
import { requirePermission } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { audit } from '../lib/audit';
import { logger } from '../lib/logger';
import { assistantConfig, chatContext, decideAction, liveTurn, runTurn, toDisplay, DEFAULT_MODEL, type AssistantUser } from '../services/assistant/assistant';

const r = Router();
r.use(requirePermission('assistant.use'));

const me = (req: Request): AssistantUser => ({ id: req.user!.id, name: req.user!.name, role: req.user!.role, permissions: req.user!.permissions as Set<string> });
const auth = (req: Request) => {
  const h = req.headers.authorization;
  if (!h) throw badRequest('Missing session');
  return h;
};

async function ownChat(req: Request, id: string) {
  const chat = await prisma.assistantChat.findFirst({ where: { id, userId: req.user!.id } });
  if (!chat) throw notFound('Chat');
  return chat;
}

const actionView = (a: { id: string; tool: string; summary: string; input: unknown; status: string; error: string | null; result: unknown; createdAt: Date; decidedAt: Date | null }) => {
  const input = { ...(a.input as Record<string, unknown>) };
  delete input.summary;
  return { id: a.id, tool: a.tool, summary: a.summary, input, status: a.status, error: a.error, result: a.result, createdAt: a.createdAt, decidedAt: a.decidedAt };
};

r.get(
  '/status',
  ah(async (_req, res) => {
    const cfg = await assistantConfig();
    res.json(cfg.ok ? { available: true, model: cfg.model, reason: null } : { available: false, model: null, reason: cfg.reason });
  }),
);

r.get(
  '/chats',
  ah(async (req, res) => {
    const chats = await prisma.assistantChat.findMany({ where: { userId: req.user!.id }, orderBy: { updatedAt: 'desc' }, take: 50, select: { id: true, title: true, updatedAt: true, createdAt: true } });
    res.json(chats);
  }),
);

r.post(
  '/chats',
  ah(async (req, res) => {
    const cfg = await assistantConfig();
    const chat = await prisma.assistantChat.create({ data: { userId: req.user!.id, model: cfg.ok ? cfg.model : DEFAULT_MODEL, context: await chatContext(me(req)) } });
    res.status(201).json({ id: chat.id, title: chat.title, items: [], actions: [] });
  }),
);

r.get(
  '/chats/:id',
  ah(async (req, res) => {
    const chat = await ownChat(req, req.params.id);
    const actions = await prisma.assistantAction.findMany({ where: { chatId: chat.id }, orderBy: { createdAt: 'asc' } });
    res.json({ id: chat.id, title: chat.title, model: chat.model, items: toDisplay(chat.messages as unknown as Anthropic.Beta.BetaMessageParam[]), actions: actions.map(actionView), usage: { input: chat.tokensIn, output: chat.tokensOut } });
  }),
);

r.delete(
  '/chats/:id',
  ah(async (req, res) => {
    const chat = await ownChat(req, req.params.id);
    await prisma.assistantChat.delete({ where: { id: chat.id } });
    res.json({ ok: true });
  }),
);

/** Progress of the current turn (polled by the panel). */
r.get(
  '/chats/:id/live',
  ah(async (req, res) => {
    const chat = await prisma.assistantChat.findFirst({ where: { id: req.params.id, userId: req.user!.id }, select: { id: true } });
    if (!chat) throw notFound('Chat');
    res.json(liveTurn(chat.id));
  }),
);

r.post(
  '/chats/:id/messages',
  validate(z.object({ text: z.string().trim().min(1).max(8000), background: z.boolean().optional() })),
  ah(async (req, res) => {
    const chat = await ownChat(req, req.params.id);
    if (req.body.background) {
      // answer at once; the turn goes on without this connection and is followed through /live
      let started = () => {};
      const start = new Promise<void>((resolve) => (started = resolve));
      const turn = runTurn(chat.id, me(req), auth(req), req.body.text, started);
      await Promise.race([start, turn]); // a turn that cannot start still fails here, as a normal error
      turn.catch((e) => logger.warn({ err: (e as Error).message, chatId: chat.id }, `assistant: background turn failed (${chat.id}): ${(e as Error).message}`)); // reported through /live
      return res.status(202).json(liveTurn(chat.id));
    }
    const out = await runTurn(chat.id, me(req), auth(req), req.body.text);
    const actions = await prisma.assistantAction.findMany({ where: { id: { in: out.actions.map((a) => a.id) } }, orderBy: { createdAt: 'asc' } });
    res.json({ reply: out.reply, actions: actions.map(actionView), usage: out.usage });
  }),
);

for (const verb of ['confirm', 'reject'] as const) {
  r.post(
    `/actions/:id/${verb}`,
    ah(async (req, res) => {
      const a = await decideAction(req.params.id, me(req), auth(req), verb === 'confirm');
      await audit(req, verb === 'confirm' ? 'ASSISTANT_ACTION_CONFIRMED' : 'ASSISTANT_ACTION_REJECTED', 'AssistantAction', a.id, { tool: a.tool, status: a.status });
      res.json(actionView(a));
    }),
  );
}

export default r;
