/**
 * Meta Embedded Signup for "WhatsApp Business app coexistence": the number keeps working in the
 * WhatsApp Business app on the phone and is connected to the CRM as well.
 *
 * We open Meta's dialog ourselves instead of using FB.login: the JavaScript SDK ties the code to an
 * internal redirect_uri the server cannot know, so the code exchange fails (100 / 36008). With our
 * own redirect_uri (the CRM's root URL, listed under "Valid OAuth Redirect URIs") both sides match.
 * Meta sends the popup back to the CRM, which hands the code to the Settings tab.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
const CHANNEL = 'tb-wa-signup';
const STATE_PREFIX = 'wa_';

export interface SignupResult {
  code: string;
  redirectUri: string;
  /** Missing when Meta's message did not arrive; the server then reads it from the token. */
  wabaId?: string;
  phoneNumberId?: string;
}

/** Runs before the app renders: in the popup that Meta sent back, pass the code on and close. */
export function handleSignupReturn(): boolean {
  const q = new URLSearchParams(window.location.search);
  const state = q.get('state');
  if (!state?.startsWith(STATE_PREFIX)) return false;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage({ state, code: q.get('code'), error: q.get('error_description') ?? q.get('error_message') });
  channel.close();
  window.history.replaceState(null, '', window.location.pathname);
  document.body.textContent = 'You can close this window.';
  window.close();
  return true;
}

const fromFacebook = (origin: string) => {
  try {
    const host = new URL(origin).hostname;
    return host === 'facebook.com' || host.endsWith('.facebook.com');
  } catch {
    return false;
  }
};

export function runEmbeddedSignup(appId: string, configId: string): Promise<SignupResult> {
  const state = STATE_PREFIX + crypto.randomUUID();
  const redirectUri = `${window.location.origin}/`;
  const params = new URLSearchParams({
    client_id: appId,
    config_id: configId,
    redirect_uri: redirectUri,
    state,
    response_type: 'code',
    override_default_response_type: 'true',
    display: 'popup',
    extras: JSON.stringify({ setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' }),
  });

  return new Promise<SignupResult>((resolve, reject) => {
    let session: { wabaId?: string; phoneNumberId?: string } = {};
    const channel = new BroadcastChannel(CHANNEL);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      channel.close();
      if (timer) clearTimeout(timer);
    };
    const fail = (msg: string) => {
      cleanup();
      reject(new Error(msg));
    };

    function onMessage(event: MessageEvent) {
      if (!fromFacebook(event.origin)) return;
      let data: any;
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (data.event === 'CANCEL') return fail(`Setup was cancelled${data.data?.current_step ? ` (at ${data.data.current_step})` : ''}.`);
      if (data.event === 'ERROR') return fail(data.data?.error_message || 'Meta reported an error during setup.');
      if (String(data.event).startsWith('FINISH') || data.data?.waba_id) {
        session = { wabaId: data.data?.waba_id ?? data.data?.waba_ids?.[0], phoneNumberId: data.data?.phone_number_id };
      }
    }
    window.addEventListener('message', onMessage);

    channel.onmessage = (event) => {
      const data = event.data as { state?: string; code?: string | null; error?: string | null };
      if (data.state !== state) return;
      if (!data.code) return fail(data.error || 'The Facebook window was closed before setup finished.');
      cleanup();
      resolve({ code: data.code, redirectUri, ...session });
    };

    const popup = window.open(`https://www.facebook.com/v24.0/dialog/oauth?${params}`, 'wa-signup', 'width=600,height=750');
    if (!popup) return fail('The browser blocked the Facebook window. Allow popups for this site and try again.');
    // popup.closed is unreliable across origins, so give up only after a long wait.
    timer = setTimeout(() => fail('Facebook setup timed out. Try again.'), 15 * 60_000);
  });
}
