import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff, Lock, Mail, ShieldCheck, Headphones, Mountain } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { ErrorBox, Logo } from '../components/ui';

const schema = z.object({ email: z.string().email('Enter your work email'), password: z.string().min(1, 'Enter your password') });
type Form = z.infer<typeof schema>;

export default function Login() {
  const { login } = useAuth();
  const [show, setShow] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { register, handleSubmit, formState } = useForm<Form>({ resolver: zodResolver(schema) });

  const submit = handleSubmit(async (v) => {
    setError(null);
    try {
      await login(v.email, v.password);
    } catch (e) {
      setError(e);
    }
  });

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.1fr_1fr]">
      {/* brand panel */}
      <div className="relative hidden overflow-hidden bg-forest lg:block">
        <svg className="absolute inset-x-0 bottom-0 w-full text-forest-600" viewBox="0 0 1200 400" preserveAspectRatio="none" aria-hidden>
          <path fill="currentColor" d="M0 400 L0 260 L160 140 L260 210 L420 60 L560 200 L680 120 L820 240 L960 90 L1100 210 L1200 150 L1200 400 Z" />
          <path fill="#0B3F35" d="M0 400 L0 320 L200 230 L340 290 L520 180 L700 300 L880 210 L1040 300 L1200 240 L1200 400 Z" />
          <path fill="#DCECE5" opacity=".9" d="M420 60 L455 95 L440 92 L420 112 L400 92 L385 95 Z M960 90 L990 120 L975 118 L960 135 L945 118 L930 120 Z" />
        </svg>
        <div className="absolute right-24 top-24 h-28 w-28 rounded-full bg-saffron/90 blur-[1px]" />
        <div className="relative z-10 flex h-full flex-col justify-between p-12 text-white">
          <Logo light />
          <div className="max-w-lg pb-24">
            <div className="eyebrow-saffron mb-3">Since 2012 · Pilgrimage &amp; holidays</div>
            <h1 className="font-serif text-4xl font-bold leading-tight !text-white">Every yatra, every holiday — one calm workspace.</h1>
            <p className="mt-4 text-mint/80">Enquiries from the website, WhatsApp and calls land here instantly. Quote, book, collect and travel — without losing a lead.</p>
            <div className="mt-8 grid grid-cols-3 gap-3 text-sm">
              {[
                [Mountain, 'Char Dham ready'],
                [Headphones, '15-min response SLA'],
                [ShieldCheck, 'Role-based access'],
              ].map(([Icon, t]) => {
                const I = Icon as typeof Mountain;
                return (
                  <div key={t as string} className="rounded-2xl bg-white/5 p-3 ring-1 ring-white/10">
                    <I className="mb-2 h-5 w-5 text-saffron" />
                    {t as string}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* form */}
      <div className="flex items-center justify-center bg-page px-5 py-10 dark:bg-navy">
        <form onSubmit={submit} className="w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <Logo />
          </div>
          <div className="eyebrow mb-2">TravelBit CRM</div>
          <h2 className="text-2xl font-extrabold">Sign in to your workspace</h2>
          <p className="mt-1 text-sm text-ink-muted">Use the email your administrator created for you.</p>
          <div className="mt-6 space-y-4">
            <label className="block">
              <span className="label">Work email</span>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
                <input {...register('email')} type="email" autoComplete="username" className="input !pl-9" placeholder="you@travelbitholidays.co.in" autoFocus />
              </div>
              {formState.errors.email && <span className="mt-1 block text-xs text-danger">{formState.errors.email.message}</span>}
            </label>
            <label className="block">
              <span className="label">Password</span>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
                <input {...register('password')} type={show ? 'text' : 'password'} autoComplete="current-password" className="input !px-9" />
                <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-ink-faint" onClick={() => setShow((s) => !s)} aria-label="Show password">
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {formState.errors.password && <span className="mt-1 block text-xs text-danger">{formState.errors.password.message}</span>}
            </label>
            <ErrorBox error={error} />
            <button className="btn-primary w-full py-2.5" disabled={formState.isSubmitting}>
              {formState.isSubmitting ? 'Signing in…' : 'Sign in'}
            </button>
          </div>
          <p className="mt-8 text-center text-xs text-ink-faint">Forgot your password? Ask your administrator to reset it from Settings → Users.</p>
        </form>
      </div>
    </div>
  );
}
