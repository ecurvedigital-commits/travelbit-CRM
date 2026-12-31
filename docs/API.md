# TravelBit CRM – API reference

Interactive documentation (OpenAPI / Swagger) is served by the API at **`/api/docs`**, and the raw spec at `/api/openapi.json`. This page is the route map.

## Conventions

- **Auth.** `POST /api/auth/login` returns `{ accessToken, user }` and sets an httpOnly refresh cookie (`tb_rt`). Send `Authorization: Bearer <accessToken>` on every request. When the token expires (15 minutes), call `POST /api/auth/refresh`.
- **Permissions.** Each route requires a permission key such as `enquiry.read`. Roles map to permissions in `backend/src/config/permissions.ts`, and `GET /api/settings/roles` returns the matrix.
- **Data scope.** Consultants see only their own enquiries, customers and bookings. Managers and admins see everything.
- **Money.** Decimals are serialised as numbers in INR.
- **Errors.** Errors return `{ error: { message, details? } }` with the matching HTTP status: 400 bad request, 422 validation (zod details), 401, 403, 404, 409 conflict/duplicate, 429.
- **Exports.** Report endpoints accept `?format=csv|xlsx|pdf`.
- **Honest delivery.** Every "send" endpoint (WhatsApp/email) returns `{ messageId, sent, status, reason?, fallbackUrl? }`.
  - `sent: false` means nothing was delivered: the integration is not connected, or the provider rejected the message.
  - `fallbackUrl` is a `wa.me` or `mailto:` link the user can send manually.
- **Realtime.** Socket.IO at `/socket.io` with `auth: { token }`. Events: `enquiry:new`, `enquiry:updated`, `inbox:message`, `notification`, `portal:share`.

## Public (no session)

| Method | Path | Notes |
|---|---|---|
| POST | /api/public/enquiries | Website lead capture (API key). See WEBSITE_INTEGRATION.md |
| GET | /api/public/quotations/:token | Customer quotation link; tracks views; returns the PDF |
| GET/POST | /api/public/reviews/:token | Post-trip feedback form |
| POST | /api/public/opt-out | Marketing opt-out |
| GET | /api/health | Liveness plus DB check |

## Webhooks (signature-verified, idempotent, logged)

`GET/POST /api/webhooks/whatsapp` · `GET/POST /api/webhooks/meta-leads`

## Auth – `/api/auth`

`POST /login` · `POST /refresh` · `POST /logout` · `GET /me` · `POST /change-password`

## Dashboard – `/api/dashboard`

`GET /` returns KPIs, trends, the source mix, the funnel, today's follow-ups, departures, outstanding amounts, the consultant leaderboard and Char Dham season status (`?from&to`).

## Enquiries – `/api/enquiries`

| Method | Path |
|---|---|
| GET | / (filters: status, source, assignedTo, destination, q, from, to, page, format) |
| GET | /pipeline |
| GET | /check-duplicate?phone= |
| POST | / (`force: true` to create despite a duplicate) |
| GET/POST/DELETE | /saved-filters, /saved-filters/:id |
| POST | /bulk-assign |
| GET/PATCH/DELETE | /:id |
| POST | /:id/status (LOST requires lostReason) · /:id/assign · /:id/notes · /:id/call-log · /:id/message |

## Customers – `/api/customers`

`GET /` · `GET/PATCH/DELETE /:id` · `POST /:id/travellers` · `PATCH/DELETE /:id/travellers/:tid` · `GET /:id/travellers/:tid/id-number` (decrypts the ID number; the reveal is audited)

## Catalogue – `/api/catalogue`

| Method | Path |
|---|---|
| GET | /lookups |
| POST/PATCH | /departure-cities, /package-types (+ /:id) · POST /categories |
| GET/POST/PATCH | /destinations, /destinations/:id |
| GET/POST | /packages · GET/PUT/DELETE /packages/:id · PATCH /packages/:id/active |
| GET/PUT | /yatra-seasons · DELETE /yatra-seasons/:id |

## Quotations – `/api/quotations`

| Method | Path |
|---|---|
| GET | / · /prefill?enquiryId&packageId · /compare?ids= |
| POST | /calculate (live pricing: GST, TCS, discount approval) |
| POST / GET / PUT / DELETE | / · /:id |
| POST | /:id/revise · /:id/approve · /:id/send · /:id/mark-sent · /:id/status |
| GET | /:id/pdf |

## Bookings – `/api/bookings`

| Method | Path |
|---|---|
| GET | / · /manifest · /:id |
| POST | /from-quotation/:quotationId |
| PATCH | /:id · POST /:id/status |
| GET/POST | /:id/cancellation-preview · /:id/cancel (slab-based charge, creates the refund) |
| PUT | /:id/travellers |
| POST/PATCH/DELETE | /:id/services, /:id/services/:sid (suppliers create payables) |
| POST | /:id/vouchers · /:id/send-documents · GET /:id/voucher.pdf |

## Accounts – `/api/accounts`

| Method | Path |
|---|---|
| GET/POST | /payments · PATCH /payments/:id · POST /payments/:id/void · GET /payments/:id/receipt.pdf |
| GET | /refunds · POST /refunds/:id/process |
| POST | /invoices · /invoices/:id/cancel · GET /invoices/:id/pdf (GST: CGST+SGST or IGST) |
| GET | /payables · POST /payables/:id/pay |

## Suppliers – `/api/suppliers`

`GET /` · `POST /` · `GET/PATCH/DELETE /:id`

## Follow-ups – `/api/follow-ups`

`GET /` (`?tab=today|overdue|upcoming|completed`) · `POST /` · `POST /:id/complete` · `/:id/reschedule` · `/:id/cancel`

## Inbox – `/api/inbox`

`GET /status` · `GET /conversations` · `GET /conversations/:id` · `POST /conversations/:id/reply` · `POST /start` · `GET /templates`

## Partner marketplace – `/api/marketplace` (staff)

`GET/POST /agents` · `PATCH /agents/:id` · `POST /enquiries/:id/share` (at most 3 agents) · `POST /enquiries/:id/share/:agentId/withdraw` · `GET /enquiries/:id/agent-quotes` · `POST /agent-quotes/:id/rate` · `POST /agent-quotes/:id/select` (adds margin and creates a quotation)

## Partner portal – `/api/portal` (PARTNER_AGENT role; anonymised data only)

`GET /enquiries` · `GET /enquiries/:id` · `POST /enquiries/:id/quote` · `POST /enquiries/:id/decline`

## Reviews – `/api/reviews`

`GET /` · `POST /request/:bookingId` · `POST /:id/resolve`

## Reports – `/api/reports` (all accept `from`, `to` and `format`)

`/enquiries-by/:dimension` (source | form | page | campaign | departure-city) · `/campaigns` · `/consultants` · `/packages` · `/collections` · `/outstanding` · `/response-sla` · `/lost-reasons` · `/char-dham-season` · `/repeat-customers`

## Automations – `/api/automations`

Built-in rules engine with a persistent queue (`ScheduledAction`, unique idempotency key), a run log (`AutomationRun`) and human approvals (`AutomationApproval`). Every send respects marketing consent and opt-out, the Meta 24-hour window, quiet hours (21:30–08:30 IST) and rate caps. A send is marked `SENT` only after the provider accepts it.

**No approval for messages.** Welcome, off-hours, auto-reply, drip, trip and supplier-request messages all go out directly. A rule's `requireApproval` holds back only rules that issue a GST invoice. AI-read payment screenshots and ID proofs still wait for a person, because they change the ledger and traveller records rather than sending a message. `OUTBOUND_MESSAGE` and `SUPPLIER_REQUEST` approvals created before this change can still be approved or rejected.

**Auto-reply (`sales.auto_reply`, MESSAGE_RECEIVED, 1-minute delay).** Every inbound WhatsApp, email, Instagram or Messenger message gets one reply on the same channel. The reply is written by Gemini; without AI, a short acknowledgement is sent (`autoReply.fallbackText`; empty = asks for the missing trip details). It is skipped when anyone already replied (a consultant or the welcome message), when a newer customer message is waiting (a burst gets one reply), for leads marked INVALID, for no-reply email senders, and above `autoReply.maxPerConversationPerDay` (default 50, a guard against reply loops). The per-customer daily cap does not apply to these replies. No message tells the customer that the office is closed. Settings: `automation.autoReply {enabled, useAi, maxPerConversationPerDay, fallbackText}`.

| Method | Path | Permission |
|---|---|---|
| GET | /overview · /settings · /catalog · /rules · /rules/:id · /runs · /scheduled | automation.read |
| PUT | /controls `{enabled, dryRun}` · /settings (partial, validated) | automation.manage |
| POST/PATCH/DELETE | /rules · /rules/:id (built-in rules keep their trigger and cannot be deleted) | automation.manage |
| POST | /rules/:id/test `{enquiryId?, bookingId?, customerId?, quotationId?, facts?}` (no side effects) | automation.read |
| POST | /runs/:id/retry · /scheduled/:id/cancel · /scheduled/:id/run-now | automation.manage |
| GET | /approvals `?status=&kind=&entityId=` | automation.read, or the domain permission below |
| POST | /approvals/:id/approve · /approvals/:id/reject `{note?, edits?}` | automation.manage, or the domain permission: PAYMENT_SUGGESTION → payment.manage · INVOICE_ISSUE → invoice.manage / payment.manage · TRAVELLER_ID_SUGGESTION, SUPPLIER_REQUEST → booking.operations · OUTBOUND_MESSAGE → enquiry.assign |
| POST | /digest/send-now `{kind: morning\|evening, preview}` | automation.manage |
| POST | /lead-report/send-now `{preview}` | automation.manage. Owner lead report: today's leads, a count by source and by status, and one row per lead. It is emailed directly, with no approval, to `automation.leadReport.emails`, or to every admin when that list is empty. It also runs daily at `leadReport.time` (default 21:00 IST), even while automations are paused. The response gives the delivery result for each recipient. |
| POST | /broadcast `{filter: {bookingIds?, destinationId?, packageId?, startFrom?, startTo?, onTripOnly?}, message, channels, urgent, preview=true}` | automation.manage or booking.operations |
| GET | /ai/status → `{available, reason, model, features}` | any signed-in user |

Related endpoints on other modules:

| Method | Path | Notes |
|---|---|---|
| POST | /api/enquiries/:id/ai-analyze `{extract, score, apply}` | Extracts requirements with AI and scores the lead HOT/WARM/COLD. Without Gemini, scoring uses rules only. Needs enquiry.update. |
| GET | /api/enquiries/:id/automations | Pending drips and reminders, plus recent runs |
| POST | /api/quotations/ai-draft `{enquiryId, tiers=true, packageId?, instructions?, save=true}` | 1 or 3 DRAFT versions, priced by the CRM engine. Falls back to catalogue prices without AI. Never sent automatically. |
| GET | /api/bookings/:id/automations | Trip messages, runs and approvals for a booking |
| POST | /api/bookings/:id/services/:sid/request-supplier `{note?}` | Sends the supplier request now and sets `supplierRequestedAt` |
| POST | /api/inbox/customers/:customerId/ai-replies · /api/inbox/conversations/:id/ai-replies | Up to 3 reply drafts, which the consultant edits and sends |
| DELETE | /api/inbox/messages/:id | Deletes one message, usually one that was not sent. The Inbox and enquiry page show Delete only on unsent messages. |
| DELETE | /api/inbox/customers/:id/unsent | Deletes every unsent outbound message with the customer, on all channels: NOT_SENT, FAILED, and QUEUED for more than 15 minutes. Returns `{deleted}`. Sent messages are kept. |
| POST | /api/inbox/messages/:id/ai-parse | Reads an inbound image, PDF or voice note. Payment screenshots and ID proofs become approvals; only the last 4 digits of an ID are stored. |

The customer thread (`GET /api/inbox/customers/:id/thread`) also returns `serviceWindow: { WHATSAPP|INSTAGRAM|MESSENGER: { open, expiresAt, lastInboundAt } }`. `PUT /api/settings/automation` accepts the same validated body as `PUT /api/automations/settings`.

## CRM assistant (Claude) – `/api/assistant` (permission `assistant.use`: every staff role except partner agents)

Chats are private to their owner. The assistant reads and prepares changes through this same API, signed in as the user, so it has the same permissions and record scope. Customer messages (`send_customer_message`, `send_quotation`) are sent at once, with no confirmation, and Claude is told whether delivery really worked. Every other change runs only when the user confirms its card.

| Method | Path | Notes |
|---|---|---|
| GET | /status | `{available, model, reason}`. The Claude key comes from Settings → Integrations → Claude, or `ANTHROPIC_API_KEY` on the server |
| GET/POST | /chats | List or start chats |
| GET/DELETE | /chats/:id | `{items: [{role, text, tools?}], actions, usage}` |
| POST | /chats/:id/messages `{text}` | One assistant turn → `{reply, actions}`. A failed turn saves nothing. With `background: true` it returns 202 at once; follow it through `/live`. |
| GET | /chats/:id/live | Progress of the current turn → `{running, text, reply, tools, error}`. When `running` turns false, reload the chat. `error` says why the last turn failed. |
| POST | /actions/:id/confirm · /actions/:id/reject | Runs or cancels one proposed change, at most once. Messages that were already sent return 400. The outcome is reported to the model on the next turn. |

**Read tools:** search, enquiries, customers, conversation, bookings, follow-ups, quotations, packages, lookups, dashboard, reports.

**Write tools that run at once:** message customer, send quotation. **Write tools that need confirmation:** create/update enquiry, update customer (asks which person first when multiple names match), change status, assign, note, log call, schedule/complete/reschedule follow-up, draft quotations. The assistant has no tools for money: payments, refunds, invoices and vouchers stay manual.

## Settings – `/api/settings`

| Method | Path | Permission |
|---|---|---|
| GET | / · PUT /:key (company, codes, tax, sales, quotation, cancellation) | settings.read / settings.manage |
| GET | /roles · GET/POST /users · PATCH /users/:id | user.manage |
| GET/POST/PATCH | /templates, /website-forms (+ /:id) · GET /website-forms/builtin | settings.manage |
| GET/POST | /websites · POST /websites/:id/revoke | settings.system |
| GET | /integrations · PUT /integrations/:provider · POST /integrations/:provider/verify | settings.system |
| GET/POST/PATCH | /campaigns | campaign.manage |
| GET | /audit-log | audit.read |
| GET | /webhooks · POST /webhooks/:id/retry | settings.system |

## Misc – `/api`

`GET /notifications` · `POST /notifications/read` · `GET /search?q=` · `POST /documents` (multipart; ID proofs are encrypted at rest) · `GET /documents/:id/download` · `PATCH /documents/:id` (name, kind) · `DELETE /documents/:id`

## Files – `/api/files`

One viewer API for every file in the CRM. A file is named by a reference: `doc:<id>` (document), `msg:<messageId>:<n>` (chat or email attachment), `followup:<id>:<n>` or `quote:<id>`. Access follows the record the file belongs to.

| Method | Path | Purpose |
|---|---|---|
| GET | /limits | Largest upload |
| POST | /open `{ref}` | Type, size and signed links for one file; logs `FILE_PREVIEW` |
| POST | /links `{refs}` | Thumbnail and player links for up to 100 files |
| POST | /convert `{ref}` | Word/PowerPoint → PDF, audio/video → MP4. `202` = still working, ask again |
| POST | /archive `{ref}` | Contents of a ZIP, RAR, 7z, TAR or GZ |
| POST | /archive/entry `{ref, path}` | Link to download one file of an archive |
| GET | /c/:token | The content. The link is signed, works for one hour, and only while its user still has access. Supports ranges |

`GET /api/public/chat-media/:file` needs the `e` and `s` signature that the CRM adds when it hands a file to Meta.
