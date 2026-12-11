import { prisma } from '../lib/prisma';
import { graphWithPage, pageConfig, senderProfile, type InstagramConfig } from './meta';
import { getCredentials } from './registry';
import { normaliseSubmission } from '../services/formMapping';
import { createEnquiryFromSubmission, handleInboundSocial } from '../services/enquiry.service';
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

  const formsRes = await graphWithPage<{ data?: { id: string; name?: string }[] }>(`/${page.pageId}/leadgen_forms?fields=id,name&limit=25`, 30_000);
  const forms = formsRes.data ?? [];
  let imported = 0;
  let skipped = 0;

  for (const form of forms) {
    const leadsRes = await graphWithPage<{ data?: GraphLead[] }>(
      `/${form.id}/leads?fields=id,created_time,field_data,campaign_name,ad_name,platform&limit=50`,
      30_000,
    );
    for (const lead of leadsRes.data ?? []) {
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
export async function syncSocialConversations(platform: 'messenger' | 'instagram'): Promise<{ conversations: number; messages: number }> {
  const page = await pageConfig();
  if (!page?.pageId) throw new Error('Facebook Page not configured');
  const igCfg = platform === 'instagram' ? (await getCredentials<InstagramConfig>('instagram'))?.config : null;
  const ownIds = new Set([page.pageId, ...(igCfg?.igAccountId ? [igCfg.igAccountId] : [])]);
  const channel = platform === 'instagram' ? 'INSTAGRAM' : 'MESSENGER';

  // Meta is slow on conversation history: list the chats first (light call), then fetch
  // each chat's recent messages separately, so no single request runs into the timeout.
  const list = await graphWithPage<{ data?: GraphConversation[] }>(`/${page.pageId}/conversations?platform=${platform}&fields=id,updated_time,participants&limit=20`, 45_000);
  const res: { data: GraphConversation[] } = { data: [] };
  for (const gc of list.data ?? []) {
    try {
      const m = await graphWithPage<{ data?: GraphMessage[] }>(`/${gc.id}/messages?fields=id,message,from,created_time,attachments{mime_type,name,file_url,image_data,video_data}&limit=20`, 30_000);
      res.data.push({ ...gc, messages: { data: m.data ?? [] } });
    } catch {
      // one slow or inaccessible chat must not stop the rest
    }
  }

  let convCount = 0;
  let msgCount = 0;
  for (const gc of res.data ?? []) {
    const msgs = [...(gc.messages?.data ?? [])].reverse();
    const customerPart = gc.participants?.data?.find((p) => p.id && !ownIds.has(p.id));
    const senderId = customerPart?.id || msgs.find((m) => m.from?.id && !ownIds.has(m.from.id))?.from?.id;
    if (!senderId) continue;

    const profile = customerPart?.name || customerPart?.username ? { name: customerPart.name || `@${customerPart.username}` } : await senderProfile(channel, senderId);
    const preview = msgs.find((m) => m.message)?.message || `${channel === 'INSTAGRAM' ? 'Instagram' : 'Messenger'} chat`;
    const resSocial = await handleInboundSocial(channel, senderId, profile.name, preview);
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
        await prisma.message.create({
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
    await syncSocialConversations('messenger').catch((err) => logger.debug({ err }, 'background messenger poll skipped'));
  }
  if (ig?.status === 'CONNECTED') {
    await syncSocialConversations('instagram').catch((err) => logger.debug({ err }, 'background instagram poll skipped'));
  }
}
