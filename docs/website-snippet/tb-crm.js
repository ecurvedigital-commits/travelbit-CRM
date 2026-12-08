/*!
 * TravelBit CRM lead capture for travelbitholidays.co
 * Sends every website form submission and WhatsApp-button click to the CRM.
 * It never blocks or replaces the site's existing behaviour (Web3Forms, WhatsApp
 * redirects, thank-you pages keep working); the CRM copy is sent in parallel.
 *
 * <script src="/js/tb-crm.js" defer
 *         data-endpoint="https://crm.travelbitholidays.co/api/public/enquiries"
 *         data-key="tbk_xxxxxxxx"
 *         data-recaptcha-site-key=""></script>
 */
(function () {
  'use strict';
  var me = document.currentScript || document.querySelector('script[data-key][data-endpoint]');
  if (!me) return;
  var ENDPOINT = me.getAttribute('data-endpoint');
  var KEY = me.getAttribute('data-key');
  var SITE_KEY = me.getAttribute('data-recaptcha-site-key') || '';
  if (!ENDPOINT || !KEY) return;

  // ── first-touch attribution (kept 90 days) ──
  var ATTR = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'fbclid'];
  var STORE = 'tb_attr';
  function readAttr() {
    try {
      var saved = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (saved && saved.exp > Date.now()) return saved.v;
    } catch (e) {}
    return {};
  }
  (function captureAttr() {
    var q = new URLSearchParams(location.search);
    var found = {};
    ATTR.forEach(function (k) {
      if (q.get(k)) found[k] = q.get(k).slice(0, 300);
    });
    if (Object.keys(found).length) {
      found.landing_page = location.pathname;
      try {
        localStorage.setItem(STORE, JSON.stringify({ v: found, exp: Date.now() + 90 * 864e5 }));
      } catch (e) {}
    }
  })();

  function getToken() {
    if (!SITE_KEY || !window.grecaptcha || !window.grecaptcha.execute) return Promise.resolve(undefined);
    return new Promise(function (resolve) {
      window.grecaptcha.ready(function () {
        window.grecaptcha.execute(SITE_KEY, { action: 'enquiry' }).then(resolve, function () { resolve(undefined); });
      });
    });
  }

  function send(data) {
    var a = readAttr();
    var body = Object.assign({}, a, data, {
      api_key: KEY,
      page_url: location.href.split('#')[0],
      referrer: document.referrer || undefined,
    });
    return getToken().then(function (t) {
      if (t) body.recaptcha_token = t;
      var json = JSON.stringify(body);
      // text/plain avoids a CORS preflight; keepalive lets it finish during page navigation
      try {
        return fetch(ENDPOINT, { method: 'POST', body: json, keepalive: true, mode: 'cors', headers: { 'Content-Type': 'text/plain' } });
      } catch (e) {
        if (navigator.sendBeacon) navigator.sendBeacon(ENDPOINT, new Blob([json], { type: 'text/plain' }));
      }
    });
  }

  // ── forms: every <form> with an id, or data-tb-form="formKey" ──
  var SKIP = /^(password|access_key|apikey|api_key|redirect|subject_line|g-recaptcha-response)$/i;
  document.addEventListener(
    'submit',
    function (ev) {
      var form = ev.target;
      if (!(form instanceof HTMLFormElement) || form.hasAttribute('data-tb-ignore')) return;
      var key = form.getAttribute('data-tb-form') || form.id;
      if (!key) return;
      var data = { form_id: key };
      new FormData(form).forEach(function (v, k) {
        if (typeof v !== 'string' || SKIP.test(k)) return;
        data[k] = data[k] ? data[k] + ', ' + v : v; // checkboxes with one name
      });
      // honeypot passthrough: Web3Forms "botcheck" stays as the site set it
      send(data);
    },
    true,
  );

  // ── WhatsApp button clicks ──
  document.addEventListener(
    'click',
    function (ev) {
      var a = ev.target && ev.target.closest && ev.target.closest('a[href*="wa.me"],a[href*="api.whatsapp.com"],a[href*="whatsapp://"]');
      if (!a) return;
      var text = '';
      try {
        text = new URL(a.href, location.href).searchParams.get('text') || '';
      } catch (e) {}
      send({
        form_id: 'whatsappClick',
        package: a.getAttribute('data-package') || document.title,
        message: text.slice(0, 500),
        button: (a.textContent || '').trim().slice(0, 80),
      });
    },
    true,
  );

  // manual hook for custom widgets: window.tbCrm.send({ form_id, name, phone, ... })
  window.tbCrm = { send: send };
})();
