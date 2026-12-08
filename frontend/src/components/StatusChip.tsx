import clsx from 'clsx';
import { statusMeta, BOOKING_STATUS_COLORS, PAYMENT_STATUS_COLORS } from '../utils/labels';
import { humanize } from '../utils/format';

export const EnquiryStatus = ({ status }: { status: string }) => {
  const m = statusMeta(status);
  return <span className={clsx('chip', m.color)}>{m.label}</span>;
};
export const BookingStatus = ({ status }: { status: string }) => <span className={clsx('chip', BOOKING_STATUS_COLORS[status] ?? 'bg-slate-100 text-slate-600')}>{humanize(status)}</span>;
export const PaymentStatus = ({ status }: { status: string }) => <span className={clsx('chip', PAYMENT_STATUS_COLORS[status] ?? 'bg-slate-100 text-slate-600')}>{humanize(status)}</span>;

const GENERIC: Record<string, string> = {
  DRAFT: 'bg-slate-100 text-slate-600',
  SENT: 'bg-sky-50 text-sky-700',
  VIEWED: 'bg-violet-50 text-violet-700',
  ACCEPTED: 'bg-emerald-50 text-emerald-700',
  REJECTED: 'bg-red-50 text-red-700',
  EXPIRED: 'bg-slate-100 text-slate-500',
  PENDING: 'bg-amber-50 text-amber-700',
  APPROVED: 'bg-emerald-50 text-emerald-700',
  REQUESTED: 'bg-sky-50 text-sky-700',
  CONFIRMED: 'bg-emerald-50 text-emerald-700',
  CANCELLED: 'bg-red-50 text-red-700',
  PROCESSED: 'bg-emerald-50 text-emerald-700',
  OPEN: 'bg-amber-50 text-amber-700',
  PAID: 'bg-emerald-50 text-emerald-700',
  PARTIALLY_PAID: 'bg-amber-50 text-amber-700',
  CONNECTED: 'bg-emerald-50 text-emerald-700',
  NOT_CONNECTED: 'bg-slate-100 text-slate-600',
  ERROR: 'bg-red-50 text-red-700',
  NOT_SENT: 'bg-amber-50 text-amber-700',
  DELIVERED: 'bg-emerald-50 text-emerald-700',
  READ: 'bg-emerald-50 text-emerald-700',
  FAILED: 'bg-red-50 text-red-700',
  RECEIVED: 'bg-sky-50 text-sky-700',
  LOGGED: 'bg-slate-100 text-slate-600',
  SHARED: 'bg-sky-50 text-sky-700',
  QUOTED: 'bg-violet-50 text-violet-700',
  DECLINED: 'bg-slate-100 text-slate-500',
  WITHDRAWN: 'bg-slate-100 text-slate-500',
  SUBMITTED: 'bg-sky-50 text-sky-700',
  SELECTED: 'bg-emerald-50 text-emerald-700',
  COMPLETED: 'bg-emerald-50 text-emerald-700',
  OVERDUE: 'bg-red-50 text-red-700',
  HIGH: 'bg-orange-50 text-orange-700',
  URGENT: 'bg-red-50 text-red-700',
  LOW: 'bg-slate-100 text-slate-500',
};
export const StatusPill = ({ status }: { status?: string | null }) => (status ? <span className={clsx('chip', GENERIC[status] ?? 'bg-slate-100 text-slate-600')}>{humanize(status)}</span> : null);
