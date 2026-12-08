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

`GET/POST /api/webhooks/whatsapp` · `POST /api/webhooks/razorpay` · `POST /api/webhooks/ivr` · `GET/POST /api/webhooks/meta-leads`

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
| POST | /payment-links (Razorpay) |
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

`/enquiries-by/:dimension` (source | form | page | campaign | departure-city) · `/campaigns` · `/consultants` · `/packages` · `/collections` · `/outstanding` · `/response-sla` · `/lost-reasons` · `/char-dham-season` · `/repeat-customers` · `/google-ads-conversions.csv`

## Settings – `/api/settings`

| Method | Path | Permission |
|---|---|---|
| GET | / · PUT /:key (company, codes, tax, sales, quotation, cancellation, publicForms) | settings.read / settings.manage |
| GET | /roles · GET/POST /users · PATCH /users/:id | user.manage |
| GET/POST/PATCH | /templates, /website-forms (+ /:id) · GET /website-forms/builtin | settings.manage |
| GET/POST | /websites · POST /websites/:id/revoke | settings.system |
| GET | /integrations · PUT /integrations/:provider · POST /integrations/:provider/verify | settings.system |
| GET/POST/PATCH | /campaigns | campaign.manage |
| GET | /audit-log | audit.read |
| GET | /webhooks · POST /webhooks/:id/retry | settings.system |

## Misc – `/api`

`GET /notifications` · `POST /notifications/read` · `GET /search?q=` · `POST /documents` (multipart; ID proofs are encrypted at rest) · `GET /documents/:id/download` · `DELETE /documents/:id`
