import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  LayoutDashboard, Users, KanbanSquare, Package, CalendarCheck, Wallet, PhoneCall, MessageCircle, UserRound, Truck, Handshake, Star, BarChart3, Settings, Search, Bell, Plus,
  Menu, X, LogOut, ChevronsLeft, ChevronsRight, FileText, ClipboardList, Workflow, Bot,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { api } from '../services/api';
import { Avatar, Logo } from '../components/ui';
import { FacebookIcon, GmailIcon, InstagramIcon, PhoneLeadsIcon, WhatsAppIcon } from '../components/ChannelIcons';
import { QuickAddEnquiry } from '../components/QuickAddEnquiry';
import { AssistantLauncher, AssistantPanel } from '../components/AssistantPanel';
import { ago } from '../utils/format';

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  perms: string[];
  badge?: 'inbox';
}
const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Sales',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, perms: ['dashboard.read'] },
      { to: '/enquiries', label: 'Enquiries', icon: Users, perms: ['enquiry.read.all', 'enquiry.read.own'] },
      { to: '/pipeline', label: 'Pipeline', icon: KanbanSquare, perms: ['enquiry.read.all', 'enquiry.read.own'] },
      { to: '/follow-ups', label: 'Follow-ups', icon: PhoneCall, perms: ['followup.manage'] },
      { to: '/inbox', label: 'Inbox', icon: MessageCircle, perms: ['inbox.use'], badge: 'inbox' },
      { to: '/quotations', label: 'Quotations', icon: FileText, perms: ['quotation.read'] },
    ],
  },
  {
    group: 'Operations',
    items: [
      { to: '/bookings', label: 'Bookings', icon: CalendarCheck, perms: ['booking.read'] },
      { to: '/manifest', label: 'Departures', icon: ClipboardList, perms: ['booking.read'] },
      { to: '/packages', label: 'Packages', icon: Package, perms: ['package.read'] },
      { to: '/suppliers', label: 'Suppliers', icon: Truck, perms: ['supplier.read'] },
      { to: '/agents', label: 'Partner agents', icon: Handshake, perms: ['agent.manage', 'agent.share'] },
    ],
  },
  {
    group: 'Business',
    items: [
      { to: '/accounts', label: 'Accounts', icon: Wallet, perms: ['payment.read', 'refund.manage', 'payable.manage'] },
      { to: '/customers', label: 'Customers', icon: UserRound, perms: ['customer.read'] },
      { to: '/reviews', label: 'Reviews', icon: Star, perms: ['review.read'] },
      { to: '/reports', label: 'Reports', icon: BarChart3, perms: ['report.read'] },
      { to: '/automations', label: 'Automations', icon: Workflow, perms: ['automation.read', 'automation.manage'] },
      { to: '/settings', label: 'Settings', icon: Settings, perms: ['settings.read', 'settings.manage', 'user.manage', 'settings.system'] },
    ],
  },
];

export default function AppLayout() {
  const { user, can, logout } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('tb-sidebar') === 'collapsed');
  const [quickAdd, setQuickAdd] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const closeAssistant = useCallback(() => setAssistantOpen(false), []);
  useEffect(() => {
    // Ctrl/⌘ + J opens the CRM assistant from any page
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setAssistantOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const loc = useLocation();
  const isInbox = loc.pathname.startsWith('/inbox');

  useEffect(() => {
    setMobileOpen(false);
  }, [loc.pathname]);
  useEffect(() => {
    localStorage.setItem('tb-sidebar', collapsed ? 'collapsed' : 'open');
  }, [collapsed]);

  const inbox = useQuery({
    queryKey: ['inbox', 'unread'],
    queryFn: () => api.get<{ unreadTotal: number }>('/inbox/conversations?unread=true'),
    enabled: can('inbox.use'),
    refetchInterval: 60_000,
  });

  const sidebar = (
    <nav className="flex h-full flex-col bg-forest text-white">
      <div className={clsx('flex h-16 items-center border-b border-white/10', collapsed ? 'justify-center px-2' : 'justify-between px-5')}>
        <Link to="/">
          <Logo light compact={collapsed} />
        </Link>
        <button className="rounded-lg p-1.5 text-mint/70 hover:bg-white/10 lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Close menu">
          <X className="h-5 w-5" />
        </button>
      </div>
      <div className="scroll-thin flex-1 overflow-y-auto px-3 py-4">
        {NAV.map((g) => {
          const items = g.items.filter((i) => can(...i.perms));
          if (!items.length) return null;
          return (
            <div key={g.group} className="mb-5">
              {!collapsed && <div className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-mint/50">{g.group}</div>}
              <div className="space-y-0.5">
                {items.map((i) => (
                  <NavLink key={i.to} to={i.to} end={i.to === '/'} title={collapsed ? i.label : undefined} className={({ isActive }) => clsx('nav-link', isActive && 'active', collapsed && 'justify-center')}>
                    <i.icon className="h-[18px] w-[18px] shrink-0" />
                    {!collapsed && <span className="flex-1">{i.label}</span>}
                    {i.badge === 'inbox' && !!inbox.data?.unreadTotal && (
                      <span className={clsx('rounded-full bg-wa px-1.5 text-[10px] font-bold text-white', collapsed && 'absolute right-1 top-1')}>{inbox.data.unreadTotal}</span>
                    )}
                  </NavLink>
                ))}
              </div>
            </div>
          );
        })}
        <ConnectedChannels collapsed={collapsed} />
      </div>
      <div className="hidden border-t border-white/10 p-3 lg:block">
        <button className="nav-link w-full justify-center" onClick={() => setCollapsed((c) => !c)} aria-label="Toggle sidebar">
          {collapsed ? <ChevronsRight className="h-4 w-4" /> : <><ChevronsLeft className="h-4 w-4" /> <span className="flex-1 text-left">Collapse</span></>}
        </button>
      </div>
    </nav>
  );

  return (
    <div className="min-h-screen">
      {/* desktop sidebar */}
      <aside className={clsx('fixed inset-y-0 left-0 z-30 hidden transition-[width] lg:block', collapsed ? 'w-[76px]' : 'w-64')}>{sidebar}</aside>
      {/* mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-navy/60" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72">{sidebar}</aside>
        </div>
      )}

      <div className={clsx('transition-[padding]', collapsed ? 'lg:pl-[76px]' : 'lg:pl-64')}>
        <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-ink-line bg-white/90 px-3 backdrop-blur sm:px-5">
          <button className="btn-ghost !px-2 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <GlobalSearch />
          <div className="ml-auto flex items-center gap-1.5">
            {can('enquiry.create') && (
              <button className="btn-primary hidden sm:inline-flex" onClick={() => setQuickAdd(true)}>
                <Plus className="h-4 w-4" /> New Enquiry
              </button>
            )}
            {can('assistant.use') && (
              <button className="btn-ghost !px-2 text-forest" onClick={() => setAssistantOpen((v) => !v)} aria-label="CRM assistant" title="CRM assistant (Ctrl + J)">
                <Bot className="h-5 w-5" />
              </button>
            )}
            {can('inbox.use') && (
              <Link to="/inbox" className="btn-ghost relative !px-2" aria-label="WhatsApp inbox">
                <MessageCircle className="h-5 w-5 text-wa-from" />
                {!!inbox.data?.unreadTotal && <span className="absolute -right-0.5 -top-0.5 rounded-full bg-wa px-1 text-[10px] font-bold text-white">{inbox.data.unreadTotal}</span>}
              </Link>
            )}
            <Notifications />
            <UserMenu name={user?.name} role={user?.roleLabel} onLogout={logout} />
          </div>
        </header>

        <main className={isInbox ? 'flex h-[calc(100dvh-4rem)] w-full flex-col overflow-hidden' : 'mx-auto w-full max-w-[1500px] px-3 py-5 pb-24 sm:px-5 lg:px-7'}>
          <Outlet />
        </main>
      </div>

      {/* floating quick action on mobile */}
      {can('enquiry.create') && !isInbox && (
        <button className="fixed bottom-5 right-5 z-30 grid h-14 w-14 place-items-center rounded-full bg-saffron text-navy shadow-lift sm:hidden" onClick={() => setQuickAdd(true)} aria-label="New enquiry">
          <Plus className="h-6 w-6" />
        </button>
      )}
      <QuickAddEnquiry open={quickAdd} onClose={() => setQuickAdd(false)} />
      {can('assistant.use') && !assistantOpen && <AssistantLauncher onOpen={() => setAssistantOpen(true)} aboveQuickAdd={can('enquiry.create')} inInbox={isInbox} />}
      {can('assistant.use') && <AssistantPanel open={assistantOpen} onClose={closeAssistant} />}
    </div>
  );
}

interface SearchResult {
  enquiries: { id: string; code: string; status: string; packageInterest: string | null; customer: { name: string; phone: string | null } | null }[];
  bookings: { id: string; code: string; title: string; customer: { name: string } }[];
  customers: { id: string; name: string; phone: string | null; city: string | null }[];
}

function GlobalSearch() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [debounced, setDebounced] = useState('');
  const nav = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const h = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const { data, isFetching } = useQuery({ queryKey: ['search', debounced], queryFn: () => api.get<SearchResult>(`/search?q=${encodeURIComponent(debounced)}`), enabled: debounced.length >= 2 });
  const go = (to: string) => {
    setOpen(false);
    setQ('');
    nav(to);
  };
  const empty = data && !data.enquiries.length && !data.bookings.length && !data.customers.length;
  return (
    <div ref={box} className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
      <input
        className="input rounded-full !pl-9"
        placeholder="Search enquiry ID, booking, phone or name…"
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
      />
      {open && debounced.length >= 2 && (
        <div className="animate-pop-in absolute left-0 right-0 top-12 z-40 max-h-[70vh] overflow-y-auto rounded-2xl border border-ink-line bg-white p-2 shadow-lift">
          {isFetching && !data && <div className="p-3 text-sm text-ink-muted">Searching…</div>}
          {empty && <div className="p-3 text-sm text-ink-muted">No matches for “{debounced}”.</div>}
          {!!data?.enquiries.length && <div className="px-2 pt-1 text-[10px] font-bold uppercase tracking-wider text-ink-faint">Enquiries</div>}
          {data?.enquiries.map((e) => (
            <button key={e.id} className="flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-mint-soft" onClick={() => go(`/enquiries/${e.id}`)}>
              <span>
                <b className="text-forest dark:text-mint">{e.code}</b> · {e.customer?.name} <span className="text-ink-faint">{e.customer?.phone}</span>
              </span>
              <span className="truncate text-xs text-ink-muted">{e.packageInterest}</span>
            </button>
          ))}
          {!!data?.bookings.length && <div className="px-2 pt-2 text-[10px] font-bold uppercase tracking-wider text-ink-faint">Bookings</div>}
          {data?.bookings.map((b) => (
            <button key={b.id} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-mint-soft" onClick={() => go(`/bookings/${b.id}`)}>
              <b className="text-forest dark:text-mint">{b.code}</b> · {b.customer.name} <span className="truncate text-xs text-ink-muted">{b.title}</span>
            </button>
          ))}
          {!!data?.customers.length && <div className="px-2 pt-2 text-[10px] font-bold uppercase tracking-wider text-ink-faint">Customers</div>}
          {data?.customers.map((c) => (
            <button key={c.id} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm hover:bg-mint-soft" onClick={() => go(`/customers/${c.id}`)}>
              {c.name} <span className="text-xs text-ink-faint">{c.phone}</span> <span className="text-xs text-ink-muted">{c.city}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface Notif {
  id: string;
  title: string;
  body: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const nav = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  const { data } = useQuery({ queryKey: ['notifications'], queryFn: () => api.get<{ items: Notif[]; unread: number }>('/notifications'), refetchInterval: 120_000 });
  const read = useMutation({ mutationFn: (ids?: string[]) => api.post('/notifications/read', ids ? { ids } : {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }) });
  useEffect(() => {
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  return (
    <div ref={ref} className="relative">
      <button className="btn-ghost relative !px-2" onClick={() => setOpen((o) => !o)} aria-label="Notifications">
        <Bell className={clsx('h-5 w-5 transition-transform', !!data?.unread && 'animate-bell-ring text-forest')} />
        {!!data?.unread && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-danger opacity-60" />
            <span className="relative rounded-full bg-danger px-1 text-[10px] font-bold text-white">{data.unread > 99 ? '99+' : data.unread}</span>
          </span>
        )}
      </button>
      {open && (
        <div className="animate-pop-in absolute right-0 top-12 z-40 w-[min(92vw,380px)] rounded-2xl border border-ink-line bg-white shadow-lift">
          <div className="flex items-center justify-between border-b border-ink-line px-4 py-2.5">
            <div className="flex items-center gap-2">
              <b className="text-sm">Notifications</b>
              {!!data?.unread && <span className="rounded-full bg-saffron-100 px-2 py-0.5 text-[10px] font-bold text-saffron-700">{data.unread} new</span>}
            </div>
            {!!data?.unread && (
              <button className="text-xs font-semibold text-forest hover:underline" onClick={() => read.mutate(undefined)}>
                Mark all read
              </button>
            )}
          </div>
          <div className="max-h-[60vh] overflow-y-auto">
            {!data?.items.length && <div className="p-6 text-center text-sm text-ink-muted">You are all caught up.</div>}
            {data?.items.map((n, idx) => (
              <button
                key={n.id}
                style={{ animationDelay: `${Math.min(idx * 35, 240)}ms` }}
                className={clsx(
                  'animate-pop-in relative block w-full border-b border-ink-line/60 px-4 py-2.5 text-left text-sm transition-colors hover:bg-mint-soft',
                  !n.readAt && 'bg-saffron-50/70',
                )}
                onClick={() => {
                  if (!n.readAt) read.mutate([n.id]);
                  setOpen(false);
                  if (n.link) nav(n.link);
                }}
              >
                <div className="flex items-start gap-2">
                  {!n.readAt && <span className="mt-1.5 h-2 w-2 shrink-0 animate-pulse rounded-full bg-saffron-dark" />}
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-ink">{n.title}</div>
                    {n.body && <div className="text-xs text-ink-muted">{n.body}</div>}
                    <div className="mt-0.5 text-[11px] text-ink-faint">{ago(n.createdAt)}</div>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ConnectedChannels({ collapsed }: { collapsed: boolean }) {
  const { can } = useAuth();
  const nav = useNavigate();
  const canIntegrations = can('settings.manage', 'settings.system');
  const { data: integrations } = useQuery({
    queryKey: ['settings', 'integrations'],
    queryFn: () => api.get<{ provider: string; status: string }[]>('/settings/integrations'),
    enabled: canIntegrations,
    staleTime: 60_000,
  });
  const { data: inboxStatus } = useQuery({
    queryKey: ['inbox', 'status'],
    queryFn: () => api.get<{ whatsapp?: { status: string }; email?: { status: string }; meta_leads?: { status: string }; instagram?: { status: string } }>('/inbox/status'),
    enabled: can('inbox.use'),
    staleTime: 60_000,
  });

  const isConnected = (provider: 'whatsapp' | 'meta_leads' | 'smtp' | 'instagram') => {
    if (integrations) {
      const on = (p: string) => integrations.some((i) => i.provider === p && i.status === 'CONNECTED');
      if (provider === 'smtp') return on('smtp') || on('gmail');
      if (provider === 'whatsapp') return on('whatsapp') || on('whatsapp2');
      if (provider === 'instagram') return on('instagram') && on('meta_leads');
      return on(provider);
    }
    if (!inboxStatus) return false;
    if (provider === 'smtp') return inboxStatus.email?.status === 'CONNECTED';
    return inboxStatus[provider]?.status === 'CONNECTED';
  };

  // Each channel opens its chat tab in the Inbox; users without inbox access see its leads instead.
  const canChat = can('inbox.use');
  const loc = useLocation();
  const currentTab = loc.pathname.startsWith('/inbox') ? new URLSearchParams(loc.search).get('tab') : null;
  const channels = [
    { key: 'whatsapp', label: 'WhatsApp', source: 'WHATSAPP', connected: isConnected('whatsapp'), icon: <WhatsAppIcon /> },
    { key: 'instagram', label: 'Instagram', source: 'INSTAGRAM', connected: isConnected('instagram'), icon: <InstagramIcon /> },
    { key: 'facebook', label: 'Meta / Facebook', source: 'FACEBOOK', connected: isConnected('meta_leads'), icon: <FacebookIcon /> },
    { key: 'gmail', label: 'Gmail', source: 'EMAIL', connected: isConnected('smtp'), icon: <GmailIcon /> },
    { key: 'phone', label: 'Phone Leads', source: 'CALL', connected: null, icon: <PhoneLeadsIcon /> }, // manual calls: no integration, no status dot
  ].map((ch) => ({ ...ch, active: ch.connected as boolean | null, selected: canChat && currentTab === ch.key }));

  return (
    <div className="mt-4 border-t border-white/10 pt-4">
      {!collapsed && <div className="mb-2 px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-mint/50">Connected Channels</div>}
      <div className="space-y-1">
        {channels.map((ch) => (
          <button
            key={ch.key}
            type="button"
            title={`${canChat ? `Chat on ${ch.label}` : `View ${ch.label} leads`}${ch.active === null ? '' : ch.active ? ' (Connected)' : ' (Not connected)'}`}
            aria-current={ch.selected ? 'page' : undefined}
            onClick={() => nav(canChat ? `/inbox?tab=${ch.key}` : `/enquiries?source=${ch.source}`)}
            className={clsx(
              'group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left text-[13px] font-medium transition hover:bg-white/10 hover:text-white',
              ch.selected ? 'bg-white/15 text-white' : 'text-mint/85',
              collapsed && 'justify-center px-1',
            )}
          >
            <span className="relative grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-white shadow-sm transition-transform duration-200 group-hover:scale-105">
              {ch.icon}
              {collapsed && ch.active !== null && (
                <span
                  className={clsx(
                    'absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full ring-2 ring-forest',
                    ch.active ? 'bg-emerald-400' : 'bg-slate-400',
                  )}
                />
              )}
            </span>
            {!collapsed && (
              <>
                <span className="flex-1 truncate">{ch.label}</span>
                {ch.active !== null && (
                <span
                  className={clsx(
                    'h-2 w-2 shrink-0 rounded-full transition-all',
                    ch.active ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]' : 'bg-white/25',
                  )}
                />
                )}
              </>
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

function UserMenu({ name, role, onLogout }: { name?: string; role?: string; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  return (
    <div ref={ref} className="relative">
      <button className="flex items-center gap-2 rounded-full p-1 hover:bg-mint-soft" onClick={() => setOpen((o) => !o)}>
        <Avatar name={name} />
        <span className="hidden text-left leading-tight md:block">
          <span className="block text-sm font-semibold text-ink">{name}</span>
          <span className="block text-[11px] text-ink-muted">{role}</span>
        </span>
      </button>
      {open && (
        <div className="animate-pop-in absolute right-0 top-12 z-40 w-56 rounded-2xl border border-ink-line bg-white p-1.5 shadow-lift">
          <Link to="/account" className="block rounded-xl px-3 py-2 text-sm hover:bg-mint-soft" onClick={() => setOpen(false)}>
            My account & password
          </Link>
          <button className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm text-danger hover:bg-red-50" onClick={onLogout}>
            <LogOut className="h-4 w-4" /> Sign out
          </button>
        </div>
      )}
    </div>
  );
}
