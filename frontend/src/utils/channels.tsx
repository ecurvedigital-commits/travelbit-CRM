import type { ReactNode } from 'react';
import { MessagesSquare } from 'lucide-react';
import { FacebookIcon, GmailIcon, InstagramIcon, PhoneLeadsIcon, WhatsAppIcon } from '../components/ChannelIcons';

/** How a message is sent from the chat composer. CALL and NOTE are logged, not sent. */
export type ReplyVia = 'WHATSAPP' | 'EMAIL' | 'MESSENGER' | 'INSTAGRAM' | 'CALL' | 'NOTE';
export type TabKey = 'all' | 'whatsapp' | 'instagram' | 'facebook' | 'gmail' | 'phone';
/** Keys of GET /inbox/status. */
export type StatusKey = 'whatsapp' | 'email' | 'meta_leads' | 'messenger' | 'instagram';

export interface ChannelTab {
  key: TabKey;
  label: string;
  /** Sidebar label */
  navLabel: string;
  icon: (cls?: string) => ReactNode;
  /** Composer default for this tab */
  reply: ReplyVia;
  status?: StatusKey;
  subtitle: string;
}

/** Mirrors TABS in backend/src/routes/inbox.routes.ts. */
export const CHANNEL_TABS: ChannelTab[] = [
  { key: 'all', label: 'All chats', navLabel: 'All chats', icon: (c = 'h-4 w-4') => <MessagesSquare className={c} />, reply: 'WHATSAPP', subtitle: 'Every customer conversation across all channels.' },
  { key: 'whatsapp', label: 'WhatsApp', navLabel: 'WhatsApp', icon: (c) => <WhatsAppIcon className={c} />, reply: 'WHATSAPP', status: 'whatsapp', subtitle: 'WhatsApp chats and WhatsApp-click leads.' },
  { key: 'instagram', label: 'Instagram', navLabel: 'Instagram', icon: (c) => <InstagramIcon className={c} />, reply: 'INSTAGRAM', status: 'instagram', subtitle: 'Instagram DMs and Instagram lead-ad leads.' },
  { key: 'facebook', label: 'Facebook', navLabel: 'Meta / Facebook', icon: (c) => <FacebookIcon className={c} />, reply: 'MESSENGER', status: 'messenger', subtitle: 'Facebook Messenger chats and Facebook lead-ad leads.' },
  { key: 'gmail', label: 'Gmail', navLabel: 'Gmail', icon: (c) => <GmailIcon className={c} />, reply: 'EMAIL', status: 'email', subtitle: 'Email conversations and email enquiries.' },
  { key: 'phone', label: 'Phone', navLabel: 'Phone Leads', icon: (c) => <PhoneLeadsIcon className={c} />, reply: 'CALL', subtitle: 'Calls and missed calls. Call the customer and log the outcome.' },
];

export const tabByKey = (k?: string | null): ChannelTab => CHANNEL_TABS.find((t) => t.key === k) ?? CHANNEL_TABS[0];

/** The chat tab a lead belongs to, from its enquiry source. */
export function sourceToTab(source?: string | null): TabKey {
  switch (source) {
    case 'WHATSAPP':
    case 'WHATSAPP_CLICK':
      return 'whatsapp';
    case 'INSTAGRAM':
      return 'instagram';
    case 'FACEBOOK':
    case 'META_LEAD_AD':
      return 'facebook';
    case 'EMAIL':
      return 'gmail';
    case 'CALL':
    case 'MISSED_CALL':
      return 'phone';
    default:
      return 'all';
  }
}

/** Conversation channel (from a notification link) → tab. */
export const conversationChannelToTab = (ch?: string): TabKey =>
  ch === 'WHATSAPP' ? 'whatsapp' : ch === 'EMAIL' ? 'gmail' : ch === 'CALL' ? 'phone' : ch === 'MESSENGER' ? 'facebook' : ch === 'INSTAGRAM' ? 'instagram' : 'all';

export const chatLink = (customerId: string, tab: TabKey = 'all') => `/inbox/c/${customerId}?tab=${tab}`;
