/**
 * Meta Embedded Signup for "WhatsApp Business app coexistence": the number keeps working in the
 * WhatsApp Business app on the phone and is connected to the CRM as well.
 * Opens Meta's popup, waits for both the auth code (FB.login callback) and the WhatsApp account
 * id (postMessage from facebook.com), then hands them to the backend.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    FB?: any;
    fbAsyncInit?: () => void;
  }
}

let sdk: Promise<any> | null = null;

function loadFacebookSdk(appId: string): Promise<any> {
  if (window.FB) {
    window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: 'v24.0' });
    return Promise.resolve(window.FB);
  }
  if (sdk) return sdk;
  sdk = new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version: 'v24.0' });
      resolve(window.FB);
    };
    const s = document.createElement('script');
    s.src = 'https://connect.facebook.net/en_US/sdk.js';
    s.async = true;
    s.defer = true;
    s.crossOrigin = 'anonymous';
    s.onerror = () => {
      sdk = null;
      reject(new Error('Could not load Facebook. Turn off ad blockers for this site and try again.'));
    };
    document.body.appendChild(s);
  });
  return sdk;
}

const fromFacebook = (origin: string) => {
  try {
    const host = new URL(origin).hostname;
    return host === 'facebook.com' || host.endsWith('.facebook.com');
  } catch {
    return false;
  }
};

export interface SignupResult {
  code: string;
  /** Missing when Meta's message did not arrive; the server then reads it from the token. */
  wabaId?: string;
  phoneNumberId?: string;
}

export async function runEmbeddedSignup(appId: string, configId: string): Promise<SignupResult> {
  const FB = await loadFacebookSdk(appId);
  return new Promise<SignupResult>((resolve, reject) => {
    let code: string | null = null;
    let session: { wabaId?: string; phoneNumberId?: string } = {};
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      if (timer) clearTimeout(timer);
    };
    const fail = (msg: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };
    const tryFinish = () => {
      if (settled || !code || !session.wabaId) return;
      settled = true;
      cleanup();
      resolve({ code, wabaId: session.wabaId, phoneNumberId: session.phoneNumberId });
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
        tryFinish();
      }
    }
    window.addEventListener('message', onMessage);

    // FB.login does not accept an async callback.
    FB.login(
      (response: any) => {
        code = response?.authResponse?.code ?? null;
        if (!code) return fail('The Facebook window was closed before setup finished.');
        tryFinish();
        // the account message can arrive just after the callback; without it the server reads the account from the token
        timer = setTimeout(() => {
          if (settled || !code) return;
          settled = true;
          cleanup();
          resolve({ code });
        }, 4_000);
      },
      {
        config_id: configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' },
      },
    );
  });
}
