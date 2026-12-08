# Connecting travelbitholidays.co to the CRM

Every form on the website, and every WhatsApp-button click, can create a record in the CRM. The site keeps working exactly as it does now: Web3Forms emails, WhatsApp redirects and thank-you pages are left alone. The CRM receives its own copy in parallel.

## 1. Create a website API key

1. Sign in as Super Admin and open **Settings → Website API keys**.
2. Click **Generate** and copy the key. It starts with `tbk_` and is shown only once.

The key can only create enquiries, nothing else. It is visible in the website's JavaScript, so it is protected in other ways:

- a CORS allow-list (`PUBLIC_CORS_ORIGINS`)
- a per-IP rate limit
- honeypot fields
- optional reCAPTCHA v3

If the key leaks, revoke it and generate a new one.

## 2. Add the script to every page

Copy [`website-snippet/tb-crm.js`](website-snippet/tb-crm.js) to the site as `/js/tb-crm.js`. Then add this tag before `</body>` on every page, or in the shared footer include:

```html
<script src="/js/tb-crm.js" defer
        data-endpoint="https://crm.travelbitholidays.co/api/public/enquiries"
        data-key="tbk_PASTE_KEY_HERE"
        data-recaptcha-site-key=""></script>
```

What the script does:

| Behaviour | Detail |
|---|---|
| Attribution | Stores the first-touch `utm_*`, `gclid` and `fbclid` for 90 days and attaches them to every submission. |
| Forms | On submit of any `<form>` that has an `id` (or a `data-tb-form="key"` attribute), sends all text fields with `form_id` set to that id. |
| WhatsApp clicks | On click of any `wa.me` / `api.whatsapp.com` link, sends `form_id: "whatsappClick"` with the page and the pre-filled message. When the customer's first WhatsApp message arrives within the configured window (Settings → Sales & tax), the CRM links it to this click. |
| Opt-out | `data-tb-ignore` on a form excludes it. |
| Custom widgets | Call `window.tbCrm.send({ form_id: 'myWidget', name, phone, ... })`. |
| Reliability | Sent as `text/plain` with `keepalive`, so there is no CORS preflight and the request survives page navigation. |

## 3. Form IDs already understood

These form ids are recognised out of the box. Field names such as `name`, `fullname`, `phone`, `mobile`, `whatsapp`, `email`, `travel_date`, `adults`, `departure_city` and `message` are mapped automatically.

| form_id | Page | Becomes |
|---|---|---|
| heroLeadForm | Home – Get a quote on WhatsApp | Enquiry |
| holidifyHeroSearchForm | Home – hero search | Search intent |
| landingBookingForm | Home – Quick Tour Inquiry | Enquiry |
| bookingPageForm | /booking.html | Enquiry |
| planMyTripForm | Plan-My-Trip modal | Enquiry |
| welcomePopupForm | Welcome popup | Enquiry |
| contactPageForm | /contact.html | Enquiry |
| chardhamEnquiryForm, chardhamPopupForm | /chardham/ | Enquiry (Char Dham) |
| chardhamSearchForm | /chardham/ | Search intent |
| uttarakhandQuoteForm | /uttarakhand/ | Enquiry (Uttarakhand) |
| uttarakhandSearchForm | /uttarakhand/ | Search intent |
| kashmirQuoteForm | /kashmir/ | Enquiry (Kashmir) |
| kashmirSearchForm | /kashmir/ | Search intent |
| himachalQuoteForm, himachalEnquiryForm | /himachal/ | Enquiry (Himachal) |
| himachalSearchForm | /himachal/ | Search intent |
| keralaSearchForm | /kerala/ | Search intent |
| thailandQuickQuote | /thailand/ | Enquiry (Thailand) |
| ayodhyaQuoteForm | /ayodhya/ | Enquiry (Ayodhya) |
| toursPlanTripForm | /room.html | Enquiry |
| servicesPlanTripForm | /service.html | Enquiry |
| newsletterForm | any | Newsletter subscriber |
| whatsappClick | any | WhatsApp click (stub enquiry) |

If a form on the site has no `id`, add one, or add `data-tb-form="…"`. Then either use an id from the table or register the new id under **Settings → Website forms**.

For a new or renamed field, open the form's entry under **Settings → Website forms** and add a mapping. For example, map the website field `yatri_count` to the CRM field `travellers`.

The same Settings page shows, for each form, how many enquiries it has produced and when it last submitted. **Check that column after installing.** A form showing "No submissions yet" after real traffic is not connected.

## 4. What the CRM does with a submission

- **Spam filtering.** A filled honeypot field (`_hp`, `website_url`, or Web3Forms `botcheck`) is silently accepted and discarded. If **Require reCAPTCHA** is on, a token that is missing or scores low is rejected.
- **Phone handling and merging.** The phone number is normalised to E.164 (+91 by default). A repeat enquiry from the same phone within the merge window (default 15 days) is added to the open enquiry instead of creating a duplicate.
- **Assignment.** The enquiry is assigned by the configured rule (round robin, destination specialist or manual). The consultant gets an in-app notification, plus a WhatsApp alert if WhatsApp is connected.
- **Attribution.** UTM, gclid, page URL and form id are stored on the enquiry. They drive the source, form, landing-page, campaign and Google Ads offline-conversion reports.

## 5. Direct API (for developers)

`POST /api/public/enquiries`

The body can be sent as `application/json` or as `text/plain` containing JSON. Put the key in the `X-Api-Key` header or in the `api_key` body field.

```json
{
  "form_id": "kashmirQuoteForm",
  "name": "Rahul Sharma",
  "phone": "98765 43210",
  "email": "rahul@example.com",
  "travel_date": "2027-05-12",
  "adults": "4",
  "departure_city": "Delhi",
  "message": "Need houseboat 1 night",
  "page_url": "https://travelbitholidays.co/kashmir/",
  "utm_source": "google", "utm_campaign": "kashmir_summer", "gclid": "Cj0K..."
}
```

Responses:

| Status | Body | Meaning |
|---|---|---|
| 201 | `{"ok":true,"type":"enquiry","ref":"TB-ENQ-…","merged":false}` | New enquiry created. |
| 200 | `{"ok":true,"type":"enquiry","ref":"…","merged":true}` | Merged into an open enquiry. |
| 201 | `type` of `search_intent`, `subscriber` or `whatsapp_click` | Non-enquiry submission recorded. |
| 400 | Validation or spam-check error | Not recorded. |
| 401 | Missing or invalid key | Not recorded. |
| 429 | Rate limited | Not recorded. |

## 6. Other inbound channels (configure in Settings → Integrations)

| Channel | Webhook URL | Signature |
|---|---|---|
| WhatsApp Cloud API | `GET/POST /api/webhooks/whatsapp` | `X-Hub-Signature-256` (App Secret); verify token for subscription |
| Razorpay | `POST /api/webhooks/razorpay` | `X-Razorpay-Signature` (webhook secret) |
| IVR / toll-free (Exotel, Knowlarity, MyOperator…) | `POST /api/webhooks/ivr` | `X-TB-Signature` = hex HMAC-SHA256(shared secret, raw body) |
| Meta Lead Ads | `GET/POST /api/webhooks/meta-leads` | `X-Hub-Signature-256` |

The IVR body format is `{ "event_id", "caller", "status": "missed" | "answered", "duration", "recording_url" }`.

Every webhook is logged under **Settings → Webhook log**, with its signature result. A webhook that failed processing can be retried from there.
