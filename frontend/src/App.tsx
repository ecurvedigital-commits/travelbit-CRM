import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useAuth } from './contexts/AuthContext';
import AppLayout from './layouts/AppLayout';
import { Loading } from './components/ui';
import Login from './pages/Login';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Enquiries = lazy(() => import('./pages/Enquiries'));
const Pipeline = lazy(() => import('./pages/Pipeline'));
const EnquiryDetail = lazy(() => import('./pages/EnquiryDetail'));
const Quotations = lazy(() => import('./pages/Quotations'));
const QuotationBuilder = lazy(() => import('./pages/QuotationBuilder'));
const Packages = lazy(() => import('./pages/Packages'));
const PackageEditor = lazy(() => import('./pages/PackageEditor'));
const Bookings = lazy(() => import('./pages/Bookings'));
const BookingDetail = lazy(() => import('./pages/BookingDetail'));
const Manifest = lazy(() => import('./pages/Manifest'));
const Accounts = lazy(() => import('./pages/Accounts'));
const FollowUps = lazy(() => import('./pages/FollowUps'));
const Automations = lazy(() => import('./pages/Automations'));
const Inbox = lazy(() => import('./pages/Inbox'));
const Customers = lazy(() => import('./pages/Customers'));
const CustomerDetail = lazy(() => import('./pages/CustomerDetail'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const Agents = lazy(() => import('./pages/Agents'));
const Reviews = lazy(() => import('./pages/Reviews'));
const Reports = lazy(() => import('./pages/Reports'));
const SettingsPage = lazy(() => import('./pages/Settings'));
const Account = lazy(() => import('./pages/Account'));
const Portal = lazy(() => import('./pages/Portal'));
const Feedback = lazy(() => import('./pages/Feedback'));

function Guard({ perms, children }: { perms?: string[]; children: ReactNode }) {
  const { can } = useAuth();
  if (perms && !can(...perms))
    return (
      <div className="card p-10 text-center">
        <h2 className="text-lg font-bold">No access</h2>
        <p className="mt-1 text-sm text-ink-muted">Your role does not include this module. Ask an administrator if you need it.</p>
      </div>
    );
  return <>{children}</>;
}

function Home() {
  const { can } = useAuth();
  if (can('dashboard.read')) return <Dashboard />;
  return <Navigate to="/portal" replace />;
}

export default function App() {
  const { user, loading } = useAuth();
  const loc = useLocation();

  if (loc.pathname.startsWith('/feedback/'))
    return (
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/feedback/:token" element={<Feedback />} />
        </Routes>
      </Suspense>
    );

  if (loading)
    return (
      <div className="grid min-h-screen place-items-center">
        <Loading label="Starting TravelBit CRM…" />
      </div>
    );
  if (!user) return <Login />;

  if (user.role === 'PARTNER_AGENT')
    return (
      <Suspense fallback={<Loading />}>
        <Routes>
          <Route path="/portal/*" element={<Portal />} />
          <Route path="*" element={<Navigate to="/portal" replace />} />
        </Routes>
      </Suspense>
    );

  const S = (el: ReactNode, perms?: string[]) => (
    <Suspense fallback={<Loading />}>
      <Guard perms={perms}>{el}</Guard>
    </Suspense>
  );
  const ENQ = ['enquiry.read.all', 'enquiry.read.own'];
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route index element={S(<Home />)} />
        <Route path="enquiries" element={S(<Enquiries />, ENQ)} />
        <Route path="enquiries/:id" element={S(<EnquiryDetail />, ENQ)} />
        <Route path="pipeline" element={S(<Pipeline />, ENQ)} />
        <Route path="quotations" element={S(<Quotations />, ['quotation.read'])} />
        <Route path="quotations/new" element={S(<QuotationBuilder />, ['quotation.manage'])} />
        <Route path="quotations/:id" element={S(<QuotationBuilder />, ['quotation.read'])} />
        <Route path="packages" element={S(<Packages />, ['package.read'])} />
        <Route path="packages/new" element={S(<PackageEditor />, ['package.manage'])} />
        <Route path="packages/:id" element={S(<PackageEditor />, ['package.read'])} />
        <Route path="bookings" element={S(<Bookings />, ['booking.read'])} />
        <Route path="bookings/:id" element={S(<BookingDetail />, ['booking.read'])} />
        <Route path="manifest" element={S(<Manifest />, ['booking.read'])} />
        <Route path="accounts" element={S(<Accounts />, ['payment.read', 'refund.manage', 'payable.manage'])} />
        <Route path="follow-ups" element={S(<FollowUps />, ['followup.manage'])} />
        <Route path="inbox" element={S(<Inbox />, ['inbox.use'])} />
        <Route path="inbox/c/:customerId" element={S(<Inbox />, ['inbox.use'])} />
        <Route path="inbox/:id" element={S(<Inbox />, ['inbox.use'])} />
        <Route path="customers" element={S(<Customers />, ['customer.read'])} />
        <Route path="customers/:id" element={S(<CustomerDetail />, ['customer.read'])} />
        <Route path="suppliers" element={S(<Suppliers />, ['supplier.read'])} />
        <Route path="agents" element={S(<Agents />, ['agent.manage', 'agent.share'])} />
        <Route path="reviews" element={S(<Reviews />, ['review.read'])} />
        <Route path="reports" element={S(<Reports />, ['report.read'])} />
        <Route path="settings" element={S(<SettingsPage />, ['settings.read', 'settings.manage', 'user.manage', 'settings.system'])} />
        <Route path="automations" element={S(<Automations />, ['automation.read', 'automation.manage', 'payment.manage', 'invoice.manage', 'booking.operations'])} />
        <Route path="account" element={S(<Account />)} />
        <Route path="*" element={S(<div className="card p-10 text-center">Page not found.</div>)} />
      </Route>
    </Routes>
  );
}
