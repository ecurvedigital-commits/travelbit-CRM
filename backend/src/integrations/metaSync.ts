import { prisma } from '../lib/prisma';
import { graphWithPage, pageConfig, senderProfile, type InstagramConfig } from './meta';
import { getCredentials } from './registry';
import { normaliseSubmission } from '../services/formMapping';
import { createEnquiryFromSubmission, handleInboundSocial } from '../services/enquiry.service';
import { isClearCustomer } from './leadVerifier';
import { onInboundMessage } from '../services/automation';
import { getConversation } from '../services/messaging.service';
import { emitToStaff } from '../lib/socket';
import { logger } from '../lib/logger';

interface GraphLead {
  id: string;
  created_time?: string;
  campaign_name?: string;
  ad_name?: string;
  platform?: string;
  field_data?: { name: string; values: string[] }[];
}

interface GraphAttachment {
  mime_type?: string;
  name?: string;
  file_url?: string;
  image_data?: { url?: string };
  video_data?: { url?: string };
}

interface GraphMessage {
  id: string;
  message?: string;
  created_time?: string;
  from?: { id: string; name?: string; username?: string };
  attachments?: { data?: GraphAttachment[] };
}

interface GraphConversation {
  id: string;
  updated_time?: string;
  participants?: { data?: { id: string; name?: string; username?: string }[] };
  messages?: { data?: GraphMessage[] };
}

/** Pulls historical Facebook & Instagram Lead Ad submissions for the connected Page. */
export async function syncMetaLeads(): Promise<{ forms: number; imported: number; skipped: number }> {
  const page = await pageConfig();
  if (!page?.pageId) throw new Error('Facebook Page not configured');

  const formsRes = await graphWithPage<{ data?: { id: string; name?: string }[] }>(`/${page.pageId}/leadgen_forms?fields=id,name&limit=25`, 15_000);
  const forms = formsRes.data ?? [];
  let imported = 0;
  let skipped = 0;

  const formLeads: { form: { id: string; name?: string }; leads: GraphLead[] }[] = [];
  for (let i = 0; i < forms.length; i += 5) {
    const batch = forms.slice(i, i + 5);
    const settled = await Promise.allSettled(
      batch.map((form) =>
        graphWithPage<{ data?: GraphLead[] }>(
          `/${form.id}/leads?fields=id,created_time,field_data,campaign_name,ad_name,platform&limit=50`,
          15_000,
        ).then((r) => ({ form, leads: r.data ?? [] })),
      ),
    );
    for (const s of settled) if (s.status === 'fulfilled') formLeads.push(s.value);
  }

  for (const { form, leads } of formLeads) {
    for (const lead of leads) {
      const exists = await prisma.webhookEvent.findUnique({ where: { provider_eventId: { provider: 'meta_leads', eventId: lead.id } } });
      if (exists) {
        skipped++;
        continue;
      }
      if (!lead.field_data?.length) {
        skipped++;
        continue;
      }
      const instagram = String(lead.platform ?? '').toLowerCase() === 'ig' || String(lead.platform ?? '').toLowerCase() === 'instagram';
      const payload = Object.fromEntries(lead.field_data.map((f) => [f.name, f.values?.[0]]));
      const sub = normaliseSubmission(payload, {
        formKey: `meta_${form.id}`,
        formName: form.name || (instagram ? 'Instagram Lead Ad' : 'Facebook Lead Ad'),
        kind: 'ENQUIRY',
      });
      await createEnquiryFromSubmission(
        sub,
        { utmSource: instagram ? 'instagram' : 'facebook', utmMedium: 'lead_ad', utmCampaign: lead.campaign_name },
        { sourceOverride: instagram ? 'INSTAGRAM' : 'META_LEAD_AD', rawPayload: payload },
      );
      await prisma.webhookEvent.create({
        data: { provider: 'meta_leads', eventId: lead.id, type: 'leadgen', payload: { leadgenId: lead.id, formId: form.id, synced: true } as never, signatureValid: true, status: 'PROCESSED', processedAt: new Date() },
      });
      imported++;
    }
  }
  return { forms: forms.length, imported, skipped };
}

/** Pulls recent historical Messenger or Instagram DM conversations into the CRM Inbox. */
export async function syncSocialConversations(
  platform: 'messenger' | 'instagram',
  opts: { onlyUpdated?: boolean } = {},
): Promise<{ conversations: number; messages: number }> {
  const page = await pageConfig();
  if (!page?.pageId) throw new Error('Facebook Page not configured');
  const igCfg = platform === 'instagram' ? (await getCredentials<InstagramConfig>('instagram'))?.config : null;
  const ownIds = new Set([page.pageId, ...(igCfg?.igAccountId ? [igCfg.igAccountId] : [])]);
  const channel = platform === 'instagram' ? 'INSTAGRAM' : 'MESSENGER';

  const list = await graphWithPage<{ data?: GraphConversation[] }>(
    `/${page.pageId}/conversations?platform=${platform}&fields=id,updated_time,participants&limit=20`,
    15_000,
  );
  let candidates = list.data ?? [];

  // In background polling, skip conversations whose updated_time hasn't moved past our stored lastMessageAt.
  if (opts.onlyUpdated && candidates.length) {
    const senderIds = candidates
      .map((gc) => gc.participants?.data?.find((p) => p.id && !ownIds.has(p.id))?.id)
      .filter((id): id is string => !!id);
    const existing = senderIds.length
      ? await prisma.conversation.findMany({
          where: { channel, externalId: { in: senderIds } },
          select: { externalId: true, lastMessageAt: true },
        })
      : [];
    const lastByExt = new Map(existing.map((c) => [c.externalId, c.lastMessageAt.getTime()]));
    candidates = candidates.filter((gc) => {
      const sid = gc.participants?.data?.find((p) => p.id && !ownIds.has(p.id))?.id;
      const lastMs = sid ? lastByExt.get(sid) : undefined;
      if (!lastMs || !gc.updated_time) return true;
      const updMs = new Date(gc.updated_time).getTime();
      return Number.isNaN(updMs) || updMs > lastMs + 5_000;
    });
  }

  const res: { data: GraphConversation[] } = { data: [] };
  for (let i = 0; i < candidates.length; i += 5) {
    const batch = candidates.slice(i, i + 5);
    const settled = await Promise.allSettled(
      batch.map((gc) =>
        graphWithPage<{ data?: GraphMessage[] }>(
          `/${gc.id}/messages?fields=id,message,from,created_time,attachments{mime_type,name,file_url,image_data,video_data}&limit=20`,
          12_000,
        ).then((m) => ({ ...gc, messages: { data: m.data ?? [] } })),
      ),
    );
    for (const s of settled) if (s.status === 'fulfilled') res.data.push(s.value);
  }

  let convCount = 0;
  let msgCount = 0;
  for (const gc of res.data ?? []) {
    const msgs = [...(gc.messages?.data ?? [])].reverse();
    const customerPart = gc.participants?.data?.find((p) => p.id && !ownIds.has(p.id));
    const senderId = customerPart?.id || msgs.find((m) => m.from?.id && !ownIds.has(m.from.id))?.from?.id;
    if (!senderId) continue;

    const profile = customerPart?.name || customerPart?.username ? { name: customerPart.name || `@${customerPart.username}` } : await senderProfile(channel, senderId);
    // judge the customer by what they wrote themselves, anywhere in the chat – not by our own greeting or their first "Hi"
    const theirs = msgs.filter((m) => m.from?.id && !ownIds.has(m.from.id));
    const theirTexts = theirs.map((m) => m.message).filter((t): t is string => !!t);
    const lastWrote = theirs.at(-1)?.created_time;
    const preview = theirTexts.find((t) => isClearCustomer({ channel, text: t })) ?? theirTexts.at(-1) ?? (theirs.some((m) => m.attachments?.data?.length) ? '[attachment]' : `${channel === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} chat`);
    const resSocial = await handleInboundSocial(channel, senderId, profile.name, preview, lastWrote ? new Date(lastWrote) : undefined);
    if (!resSocial) continue;
    const { customer } = resSocial;
    const conv = await getConversation(customer.id, channel, senderId);

    let latestAt = conv.lastMessageAt;
    let newForConv = 0;
    for (const m of msgs) {
      if (!m.id) continue;
      const outbound = m.from?.id ? ownIds.has(m.from.id) : false;
      const createdAt = m.created_time ? new Date(m.created_time) : new Date();
      if (createdAt > latestAt) latestAt = createdAt;
      const atts = (m.attachments?.data ?? [])
        .map((a) => {
          const url = a.image_data?.url || a.video_data?.url || a.file_url;
          if (!url) return null;
          const type = a.image_data?.url || a.mime_type?.startsWith('image/')
            ? 'image'
            : a.video_data?.url || a.mime_type?.startsWith('video/')
              ? 'video'
              : a.mime_type?.startsWith('audio/')
                ? 'audio'
                : 'file';
          return { type, url, name: a.name, mimeType: a.mime_type };
        })
        .filter((x): x is NonNullable<typeof x> => !!x);
      const mediaUrl = atts[0]?.url;
      const body = m.message || (atts.length ? atts.map((a) => `[${a.type}${a.name ? `: ${a.name}` : ''}]`).join(' ') : '[attachment]');
      const existing = await prisma.message.findUnique({ where: { externalId: m.id }, select: { id: true } });
      if (!existing) {
        const stored = await prisma.message.create({
          data: {
            conversationId: conv.id,
            direction: outbound ? 'OUTBOUND' : 'INBOUND',
            channel,
            body,
            mediaUrl,
            status: outbound ? 'SENT' : 'RECEIVED',
            externalId: m.id,
            createdAt,
            meta: { synced: true, ...(atts.length ? { attachments: atts } : {}) } as never,
          },
        });
        msgCount++;
        if (!outbound) newForConv++;
        // history from a sync never triggers automations; a message from the last hour does
        if (!outbound && Date.now() - createdAt.getTime() < 3_600_000) onInboundMessage({ customerId: customer.id, enquiryId: resSocial.enquiryId, messageId: stored.id, channel, text: body, at: createdAt });
      }
    }
    await prisma.conversation.update({
      where: { id: conv.id },
      data: { lastMessageAt: latestAt, ...(newForConv ? { unreadCount: { increment: newForConv } } : {}) },
    });
    if (newForConv) emitToStaff('inbox:message', { conversationId: conv.id, customerName: profile.name, preview: preview.slice(0, 80) });
    convCount++;
  }
  return { conversations: convCount, messages: msgCount };
}

/** Meta's error, with the fix spelled out for the usual missing-permission cases. */
function explain(e: unknown, what: string): string {
  const raw = (e as Error).message || 'Unknown error';
  const msg = /abort|timeout/i.test(raw) ? 'Meta took too long to answer; try Sync again in a minute' : raw;
  const perms = ['pages_manage_ads', 'leads_retrieval', 'pages_messaging', 'pages_read_engagement', 'pages_manage_metadata', 'instagram_manage_messages', 'instagram_basic'].filter((p) => msg.includes(p));
  if (perms.length) return `${what}: Meta needs the ${perms.join(', ')} permission. Generate the System user token again with it ticked and paste it under Meta app.`;
  if (/permission|#200|#10\b|#230/i.test(msg)) return `${what}: Meta refused (${msg}). Check the System user token has the Page and its permissions (pages_manage_ads and leads_retrieval for Lead Ads; pages_messaging for Messenger; instagram_manage_messages for Instagram).`;
  return `${what}: ${msg}`;
}

/**
 * Facebook "Sync old data": Lead Ads and Messenger chats are pulled separately, so one
 * failing (usually a missing permission) never hides the result of the other.
 */
export async function syncFacebook(): Promise<{ ok: boolean; detail: string }> {
  const parts: string[] = [];
  let ok = false;
  try {
    const l = await syncMetaLeads();
    parts.push(`Lead Ads: ${l.imported} new from ${l.forms} forms (${l.skipped} already in CRM).`);
    ok = true;
  } catch (e) {
    parts.push(explain(e, 'Lead Ads not synced'));
  }
  try {
    const c = await syncSocialConversations('messenger');
    parts.push(`Messenger: ${c.messages} messages across ${c.conversations} chats.`);
    ok = true;
  } catch (e) {
    parts.push(explain(e, 'Messenger not synced'));
  }
  return { ok, detail: parts.join(' ') };
}

export async function syncInstagram(): Promise<{ ok: boolean; detail: string }> {
  try {
    const c = await syncSocialConversations('instagram');
    return { ok: true, detail: `Instagram: ${c.messages} DM messages across ${c.conversations} chats.` };
  } catch (e) {
    return { ok: false, detail: explain(e, 'Instagram not synced') };
  }
}

/**
 * Background safety-net poller for Lead Ads, Messenger, and Instagram so new leads/DMs
 * appear automatically without clicking "Sync old data" even if a Meta webhook was delayed.
 */
export async function pollMetaInboxes() {
  const [fb, ig] = await Promise.all([
    getCredentials('meta_leads').catch(() => null),
    getCredentials('instagram').catch(() => null),
  ]);
  if (fb?.status === 'CONNECTED') {
    await syncMetaLeads().catch((err) => logger.debug({ err }, 'background meta leads poll skipped'));
    await syncSocialConversations('messenger', { onlyUpdated: true }).catch((err) => logger.debug({ err }, 'background messenger poll skipped'));
  }
  if (ig?.status === 'CONNECTED') {
    await syncSocialConversations('instagram', { onlyUpdated: true }).catch((err) => logger.debug({ err }, 'background instagram poll skipped'));
  }
}

/**
 * Waits up to `waitMs` for a sync task so HTTP requests never hit reverse-proxy 504 timeouts;
 * if it is still running, lets it finish in the background and push live Socket.IO updates.
 */
export async function runSyncWithTimeout<T extends { ok: boolean; detail: string }>(
  fn: () => Promise<T>,
  fallbackDetail = 'Sync started in the background — new leads and messages will appear automatically.',
  waitMs = 12_000,
): Promise<T | { ok: boolean; detail: string }> {
  let timer: NodeJS.Timeout | undefined;
  const work = fn().catch((err) => {
    logger.warn({ err }, 'background sync failed');
    return { ok: false, detail: (err as Error).message || 'Sync failed' };
  });
  try {
    return await Promise.race([
      work,
      new Promise<{ ok: boolean; detail: string }>((resolve) => {
        timer = setTimeout(() => resolve({ ok: true, detail: fallbackDetail }), waitMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
