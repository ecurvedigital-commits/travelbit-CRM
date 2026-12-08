import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { ErrorBox, Loading, Logo } from '../components/ui';

interface Info {
  customerName: string;
  tour: string;
  bookingCode: string;
  submitted: boolean;
  rating: number | null;
}

/** Public post-trip feedback page (link sent after the trip is completed). */
export default function Feedback() {
  const { token } = useParams();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`/api/public/reviews/${token}`)
      .then(async (r) => (r.ok ? setInfo(await r.json()) : setError(new Error('This feedback link is invalid or has expired.'))))
      .catch(() => setError(new Error('Could not load the feedback form.')));
  }, [token]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/public/reviews/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rating, comment: comment || undefined }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body?.error?.message || 'Could not submit');
      setDone(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-mint/40 px-4 py-10 dark:bg-navy">
      <div className="mx-auto max-w-lg">
        <div className="mb-6 flex justify-center">
          <Logo />
        </div>
        <div className="card p-6">
          {!info && !error && <Loading />}
          <ErrorBox error={error} />
          {info && (done || info.submitted) ? (
            <div className="py-6 text-center">
              <CheckCircle2 className="mx-auto h-12 w-12 text-success" />
              <h1 className="mt-3 text-xl font-extrabold">Thank you, {info.customerName.split(' ')[0]}!</h1>
              <p className="mt-1 text-sm text-ink-muted">Your feedback helps us make every yatra better.</p>
            </div>
          ) : (
            info && (
              <>
                <div className="eyebrow-saffron">How was your trip?</div>
                <h1 className="mt-1 font-serif text-2xl font-bold">{info.tour}</h1>
                <p className="text-sm text-ink-muted">Booking {info.bookingCode}</p>
                <div className="my-6 flex justify-center gap-2">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} type="button" onClick={() => setRating(n)} aria-label={`${n} star`}>
                      <svg viewBox="0 0 20 20" className={`h-10 w-10 transition ${n <= rating ? 'fill-saffron' : 'fill-slate-200'}`}>
                        <path d="M10 1.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L10 14.9l-5.2 2.7 1-5.8L1.5 7.7l5.9-.9z" />
                      </svg>
                    </button>
                  ))}
                </div>
                <textarea className="input" rows={4} placeholder="Tell us about the hotels, driver, darshan arrangements…" value={comment} onChange={(e) => setComment(e.target.value)} />
                <button className="btn-primary mt-4 w-full" disabled={!rating || busy} onClick={submit}>
                  {busy ? 'Submitting…' : 'Submit feedback'}
                </button>
              </>
            )
          )}
        </div>
      </div>
    </div>
  );
}
