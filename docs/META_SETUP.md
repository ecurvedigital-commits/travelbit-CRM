# One Meta app for WhatsApp, Messenger, Instagram and Lead Ads

The CRM uses a single Meta app for everything. Enter it in **Settings → Integrations**.

**Webhook URL (one for all):**
`https://<crm-domain>/api/webhooks/meta`

The CRM still accepts the older `/api/webhooks/whatsapp` and `/api/webhooks/meta-leads` URLs.

## 1. Create the app

On developers.facebook.com, go to **Create app**.

- Use case: **Other**, then app type **Business**.
- Business portfolio: the client's portfolio (travelbitholidays).

Add these products:

- **WhatsApp**
- **Messenger**
- **Instagram** (API setup with Facebook login)
- **Webhooks**

Lead Ads use the Page webhook, so they need no extra product.

## 2. Settings → Integrations → Meta app

| Field | Where to find it |
|---|---|
| App ID, App secret | App settings → Basic |
| Webhook verify token | Any text you choose; use the same text in every webhook below |
| System user access token | Business settings → Users → System users → *Admin* user |

Before generating the System user token, assign these assets to the system user:

- the app
- both WhatsApp accounts
- the Facebook Page
- the Instagram account

Generate the token with expiry **Never** and these permissions:

- `whatsapp_business_messaging`
- `whatsapp_business_management`
- `pages_show_list`
- `pages_messaging`
- `pages_manage_metadata`
- `pages_read_engagement`
- `leads_retrieval`
- `instagram_basic`
- `instagram_manage_messages`
- `business_management`

## 3. WhatsApp number 1 and number 2

Open **WhatsApp → API Setup** and copy the **Phone number ID** and **WhatsApp Business Account ID** for each number.

Leave the token, secret and verify-token fields blank. The CRM then uses the Meta app's values.

Incoming chats are filed under the number they came in on. Replies go out from that same number. Staff can switch numbers with the **From** selector in the chat.

### 3a. Keep the number in the WhatsApp Business app too (coexistence)

Use this when the number must keep working on the phone (WhatsApp Business app, WhatsApp Web) and in the CRM.
Do **not** run `request_code` / `register` for such a number, because registering logs the phone out.

Requirements: the app is a **Tech Provider** (App Dashboard → Use cases → WhatsApp → Customize → *Tech Provider onboarding*:
business verification + App Review for `whatsapp_business_messaging` and `whatsapp_business_management`), and the
number is on the **WhatsApp Business app 2.24.17+** (not regular WhatsApp).

1. App Dashboard → Add product **Facebook Login for Business** → Configurations → **Create configuration** →
   login variation **WhatsApp Embedded Signup** → choose the WhatsApp permissions → copy the **Configuration ID**.
2. Facebook Login for Business → Settings: add the CRM domain to *Allowed domains for the JavaScript SDK* and
   App settings → Basic → *App domains* (HTTPS only).
3. WhatsApp → Configuration → Webhook fields: subscribe **messages, smb_message_echoes, history, smb_app_state_sync, account_update**.
4. CRM → Settings → Integrations → Meta app: Disconnect, paste the Configuration ID, Save, Verify.
5. WhatsApp number 1 (or 2) → **Connect WhatsApp Business app** → log in with Facebook, pick the business, choose
   "Connect your existing WhatsApp Business app", scan the QR code with the phone and choose whether to share chat history.
6. The CRM swaps the code for a token, subscribes the app to the WABA, saves and verifies the line, and requests the
   contacts and history sync (Meta allows this only once, within 24 hours of connecting).

What you get: messages typed on the phone appear in the CRM chat (no lead is opened), CRM replies appear on the phone,
shared history (up to 6 months, no group chats) fills old chats. Meta switches off broadcast lists, disappearing and
view-once messages on the phone, unlinks existing linked devices once, and does not support WhatsApp for Windows as a linked device.
If the phone app is unused for ~14 days Meta disconnects the CRM; the line then shows an error and must be reconnected.

## 4. Facebook Page and Instagram

- **Facebook Page:** enter the Page ID. The Page token is fetched automatically with the System user token.
- **Instagram:** enter the Instagram professional account ID. The account must be linked to the Page.

## 5. Webhooks (all use the URL and verify token above)

| Object | Fields to subscribe |
|---|---|
| WhatsApp Business Account | `messages` |
| Page | `messages`, `messaging_postbacks`, `message_echoes`, `leadgen` |
| Instagram | `messages`, `messaging_postbacks` |

Then run these Graph API calls:

- `POST /<WABA_ID>/subscribed_apps`, once for each WhatsApp Business Account
- `POST /<PAGE_ID>/subscribed_apps?subscribed_fields=messages,messaging_postbacks,message_echoes,leadgen`, using the Page token

## 6. Go live

1. Add a privacy policy URL.
2. Complete Business verification.
3. Request **Advanced access** in App Review for:
   - `pages_messaging`
   - `instagram_manage_messages`
   - `leads_retrieval`
   - `pages_manage_metadata`
4. Switch the app to **Live**.

Until App Review is approved, only people with a role on the app can test Messenger and Instagram.

## Limits Meta imposes

- **Replies within 24 hours:** Messenger and Instagram replies are allowed only within 24 hours of the customer's last message. After that, follow up on WhatsApp, email or phone.
- **Templates after 24 hours:** WhatsApp also needs an approved template after 24 hours.
- **No cold messages:** the CRM cannot start a Messenger or Instagram chat with someone who has never written to the Page.

## Email accounts 1 and 2

**Settings → Integrations → Email** holds two sending accounts:

- **Email account 1:** for example the Hostinger mailbox (`smtp.hostinger.com`, port 465, TLS `true`)
- **Email account 2:** for example Gmail with an App Password (`smtp.gmail.com`, port 465, TLS `true`)

Account 1 is the default. Staff can pick the other account in the chat's **From** selector. If one account is down, the other is used automatically.
