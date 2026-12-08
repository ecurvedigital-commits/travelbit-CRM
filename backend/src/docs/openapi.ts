/** OpenAPI 3 description served at /api/docs. Grouped by module; request bodies mirror the Zod schemas. */
const bearer = [{ bearerAuth: [] }];
const ok = { '200': { description: 'OK' } };
const created = { '201': { description: 'Created' } };
const json = (props: Record<string, unknown>, required: string[] = []) => ({ content: { 'application/json': { schema: { type: 'object', properties: props, required } } } });
const s = { type: 'string' };
const n = { type: 'number' };
const b = { type: 'boolean' };
const arr = (items: unknown) => ({ type: 'array', items });
const idParam = [{ name: 'id', in: 'path', required: true, schema: s }];

function op(tag: string, summary: string, extra: Record<string, unknown> = {}) {
  return { tags: [tag], summary, security: bearer, responses: ok, ...extra };
}

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'TravelBit Holidays CRM API',
    version: '1.0.0',
    description:
      'REST API for the TravelBit Holidays CRM. Authenticate with POST /api/auth/login, then send `Authorization: Bearer <accessToken>`. The refresh token is an httpOnly cookie rotated by POST /api/auth/refresh. Public website endpoints use the `X-Api-Key` header.',
  },
  servers: [{ url: '/' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      apiKey: { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
    },
  },
  paths: {
    '/api/health': { get: { tags: ['System'], summary: 'Health check (DB ping)', responses: ok } },
    '/api/auth/login': { post: { tags: ['Auth'], summary: 'Sign in', requestBody: json({ email: s, password: s }, ['email', 'password']), responses: ok } },
    '/api/auth/refresh': { post: { tags: ['Auth'], summary: 'Rotate refresh cookie, get new access token', responses: ok } },
    '/api/auth/logout': { post: { tags: ['Auth'], summary: 'Revoke session', responses: ok } },
    '/api/auth/me': { get: op('Auth', 'Current user + permissions') },
    '/api/auth/change-password': { post: op('Auth', 'Change own password', { requestBody: json({ currentPassword: s, newPassword: s }) }) },

    '/api/public/enquiries': {
      post: {
        tags: ['Public (website)'],
        summary: 'Website form submission → Enquiry / search intent / subscriber / WhatsApp-click stub',
        security: [{ apiKey: [] }],
        requestBody: json(
          {
            form_id: { ...s, example: 'landingBookingForm' },
            page_url: s,
            referrer: s,
            utm_source: s,
            utm_medium: s,
            utm_campaign: s,
            utm_term: s,
            utm_content: s,
            gclid: s,
            fbclid: s,
            consent: b,
            recaptcha_token: s,
            name: s,
            phone: s,
            email: s,
            package: s,
            travel_date: s,
            adults: s,
            message: s,
            _hp: { ...s, description: 'Honeypot – leave empty' },
          },
          ['form_id'],
        ),
        responses: { '201': { description: 'Created' }, '200': { description: 'Merged into an open enquiry' }, '401': { description: 'Bad API key' }, '422': { description: 'Validation failed' } },
      },
    },
    '/api/public/quotations/{token}': { get: { tags: ['Public (website)'], summary: 'Customer opens a quotation (tracks views, returns PDF)', parameters: [{ name: 'token', in: 'path', required: true, schema: s }], responses: ok } },
    '/api/public/reviews/{token}': {
      get: { tags: ['Public (website)'], summary: 'Feedback form data', parameters: [{ name: 'token', in: 'path', required: true, schema: s }], responses: ok },
      post: { tags: ['Public (website)'], summary: 'Submit rating', parameters: [{ name: 'token', in: 'path', required: true, schema: s }], requestBody: json({ rating: n, comment: s }), responses: ok },
    },
    '/api/public/opt-out': { post: { tags: ['Public (website)'], summary: 'Marketing opt-out (DPDP)', requestBody: json({ phone: s, email: s }), responses: ok } },

    '/api/dashboard': { get: op('Dashboard', 'KPIs, charts, season panel, live feed', { parameters: [{ name: 'from', in: 'query', schema: s }, { name: 'to', in: 'query', schema: s }] }) },

    '/api/enquiries': {
      get: op('Enquiries', 'List with filters, sorting, pagination; ?format=csv|xlsx to export', {
        parameters: ['q', 'status', 'source', 'formId', 'destinationId', 'packageId', 'assignedToId', 'travelMonth', 'departureCity', 'groupSize', 'budgetMin', 'budgetMax', 'utmCampaign', 'from', 'to', 'followUp', 'sort', 'dir', 'page', 'pageSize', 'format'].map((name) => ({ name, in: 'query', schema: s })),
      }),
      post: op('Enquiries', 'Quick add (409 if the phone already has an open enquiry unless force=true)', {
        requestBody: json({ name: s, phone: s, email: s, source: s, destinationId: s, packageId: s, travelDateText: s, groupSize: s, paxCount: n, departureCity: s, hotelCategory: s, specialRequirements: s, force: b }, ['name']),
        responses: created,
      }),
    },
    '/api/enquiries/pipeline': { get: op('Enquiries', 'Kanban columns') },
    '/api/enquiries/check-duplicate': { get: op('Enquiries', 'Duplicate check by phone', { parameters: [{ name: 'phone', in: 'query', schema: s }] }) },
    '/api/enquiries/bulk-assign': { post: op('Enquiries', 'Bulk assign', { requestBody: json({ ids: arr(s), assignedToId: s }) }) },
    '/api/enquiries/{id}': {
      get: op('Enquiries', '360° detail', { parameters: idParam }),
      patch: op('Enquiries', 'Update requirement', { parameters: idParam }),
      delete: op('Enquiries', 'Soft delete (audited)', { parameters: idParam }),
    },
    '/api/enquiries/{id}/status': { post: op('Enquiries', 'Change status (LOST needs lostReason)', { parameters: idParam, requestBody: json({ status: s, lostReason: s, lostNote: s }) }) },
    '/api/enquiries/{id}/assign': { post: op('Enquiries', 'Assign', { parameters: idParam, requestBody: json({ assignedToId: s }) }) },
    '/api/enquiries/{id}/notes': { post: op('Enquiries', 'Add internal note', { parameters: idParam, requestBody: json({ body: s }) }) },
    '/api/enquiries/{id}/call-log': { post: op('Enquiries', 'Log a call', { parameters: idParam, requestBody: json({ outcome: s, durationSec: n, notes: s }) }) },
    '/api/enquiries/{id}/message': { post: op('Enquiries', 'Send WhatsApp/email (template or text). Returns sent=false + fallbackUrl when not connected', { parameters: idParam, requestBody: json({ channel: s, templateKey: s, text: s }) }) },

    '/api/customers': { get: op('Customers', 'List / export') },
    '/api/customers/{id}': { get: op('Customers', 'Profile', { parameters: idParam }), patch: op('Customers', 'Update', { parameters: idParam }), delete: op('Customers', 'Soft delete', { parameters: idParam }) },
    '/api/customers/{id}/travellers': { post: op('Customers', 'Add saved traveller (ID number encrypted)', { parameters: idParam }) },

    '/api/catalogue/lookups': { get: op('Catalogue', 'Destinations, categories, departure cities, package types, users') },
    '/api/catalogue/destinations': { get: op('Catalogue', 'Destinations'), post: op('Catalogue', 'Create destination') },
    '/api/catalogue/packages': { get: op('Catalogue', 'Packages'), post: op('Catalogue', 'Create package with itinerary and prices') },
    '/api/catalogue/packages/{id}': { get: op('Catalogue', 'Package detail', { parameters: idParam }), put: op('Catalogue', 'Replace package', { parameters: idParam }), delete: op('Catalogue', 'Soft delete', { parameters: idParam }) },
    '/api/catalogue/yatra-seasons': { get: op('Catalogue', 'Char Dham seasons'), put: op('Catalogue', 'Upsert season') },

    '/api/quotations': { get: op('Quotations', 'List'), post: op('Quotations', 'Create new version', { responses: created }) },
    '/api/quotations/prefill': { get: op('Quotations', 'Builder prefill from package') },
    '/api/quotations/calculate': { post: op('Quotations', 'Live totals (GST/TCS/discount/markup)') },
    '/api/quotations/compare': { get: op('Quotations', 'Compare versions', { parameters: [{ name: 'ids', in: 'query', schema: s }] }) },
    '/api/quotations/{id}': { get: op('Quotations', 'Detail', { parameters: idParam }), put: op('Quotations', 'Edit draft', { parameters: idParam }) },
    '/api/quotations/{id}/revise': { post: op('Quotations', 'Copy to new version', { parameters: idParam }) },
    '/api/quotations/{id}/approve': { post: op('Quotations', 'Approve/reject discount', { parameters: idParam }) },
    '/api/quotations/{id}/pdf': { get: op('Quotations', 'Branded PDF', { parameters: idParam }) },
    '/api/quotations/{id}/send': { post: op('Quotations', 'Send via WhatsApp/email', { parameters: idParam, requestBody: json({ channels: arr(s), message: s }) }) },
    '/api/quotations/{id}/mark-sent': { post: op('Quotations', 'Confirm a manual share', { parameters: idParam }) },
    '/api/quotations/{id}/status': { post: op('Quotations', 'Accepted / rejected', { parameters: idParam }) },

    '/api/bookings': { get: op('Bookings', 'List / export') },
    '/api/bookings/manifest': { get: op('Bookings', 'Departure manifest (?date, ?format=pdf)') },
    '/api/bookings/from-quotation/{id}': { post: op('Bookings', 'Convert quotation to booking', { parameters: idParam, responses: created }) },
    '/api/bookings/{id}': { get: op('Bookings', 'Detail', { parameters: idParam }), patch: op('Bookings', 'Update', { parameters: idParam }) },
    '/api/bookings/{id}/status': { post: op('Bookings', 'Ops status flow', { parameters: idParam }) },
    '/api/bookings/{id}/cancel': { post: op('Bookings', 'Cancel with policy charges', { parameters: idParam }) },
    '/api/bookings/{id}/services': { post: op('Bookings', 'Add service', { parameters: idParam }) },
    '/api/bookings/{id}/vouchers': { post: op('Bookings', 'Issue vouchers', { parameters: idParam }) },
    '/api/bookings/{id}/voucher.pdf': { get: op('Bookings', 'Voucher PDF', { parameters: idParam }) },
    '/api/bookings/{id}/send-documents': { post: op('Bookings', 'Send voucher/itinerary', { parameters: idParam }) },

    '/api/accounts/payments': { get: op('Accounts', 'Payments / collections'), post: op('Accounts', 'Record payment', { responses: created }) },
    '/api/accounts/payments/{id}/void': { post: op('Accounts', 'Void payment (audited)', { parameters: idParam }) },
    '/api/accounts/payments/{id}/receipt.pdf': { get: op('Accounts', 'Receipt PDF', { parameters: idParam }) },
    '/api/accounts/payment-links': { post: op('Accounts', 'Razorpay payment link') },
    '/api/accounts/refunds': { get: op('Accounts', 'Refunds') },
    '/api/accounts/refunds/{id}/process': { post: op('Accounts', 'Process refund', { parameters: idParam }) },
    '/api/accounts/invoices': { post: op('Accounts', 'Issue GST invoice') },
    '/api/accounts/invoices/{id}/pdf': { get: op('Accounts', 'Invoice PDF', { parameters: idParam }) },
    '/api/accounts/payables': { get: op('Accounts', 'Supplier payables') },

    '/api/suppliers': { get: op('Suppliers', 'List'), post: op('Suppliers', 'Create') },
    '/api/follow-ups': { get: op('Follow-ups', 'Tabs: today/upcoming/overdue/completed'), post: op('Follow-ups', 'Schedule') },
    '/api/follow-ups/{id}/complete': { post: op('Follow-ups', 'Complete + schedule next', { parameters: idParam }) },
    '/api/follow-ups/{id}/reschedule': { post: op('Follow-ups', 'Reschedule with history', { parameters: idParam }) },
    '/api/inbox/conversations': { get: op('Inbox', 'Unified conversations') },
    '/api/inbox/conversations/{id}/reply': { post: op('Inbox', 'Reply', { parameters: idParam }) },
    '/api/inbox/status': { get: op('Inbox', 'Channel connection status') },
    '/api/marketplace/agents': { get: op('Partner agents', 'Agents with win-rate'), post: op('Partner agents', 'Create agent (+ portal login)') },
    '/api/marketplace/enquiries/{id}/share': { post: op('Partner agents', 'Share with up to 3 agents (no contact details)', { parameters: idParam }) },
    '/api/marketplace/enquiries/{id}/agent-quotes': { get: op('Partner agents', 'Compare agent quotes', { parameters: idParam }) },
    '/api/marketplace/agent-quotes/{id}/select': { post: op('Partner agents', 'Convert to TravelBit quotation with margin', { parameters: idParam }) },
    '/api/portal/enquiries': { get: op('Agent portal', 'Requirements shared with my agency (anonymised)') },
    '/api/portal/enquiries/{id}/quote': { post: op('Agent portal', 'Submit / update quote', { parameters: idParam }) },
    '/api/reviews': { get: op('Reviews', 'Reviews + averages') },
    '/api/reports/enquiries-by/{dimension}': { get: op('Reports', 'source | form | page | campaign | departure-city (?format=csv|xlsx|pdf)', { parameters: [{ name: 'dimension', in: 'path', required: true, schema: s }] }) },
    '/api/reports/campaigns': { get: op('Reports', 'Cost per lead / booking') },
    '/api/reports/consultants': { get: op('Reports', 'Conversion by consultant') },
    '/api/reports/packages': { get: op('Reports', 'Revenue & margin by package (?by=destination)') },
    '/api/reports/collections': { get: op('Reports', 'Daily collections vs outstanding') },
    '/api/reports/outstanding': { get: op('Reports', 'Outstanding balances') },
    '/api/reports/response-sla': { get: op('Reports', 'First-response SLA') },
    '/api/reports/lost-reasons': { get: op('Reports', 'Lost-reason analysis') },
    '/api/reports/char-dham-season': { get: op('Reports', 'Char Dham season report') },
    '/api/reports/repeat-customers': { get: op('Reports', 'Repeat-customer rate') },
    '/api/reports/google-ads-conversions.csv': { get: op('Reports', 'Google Ads offline conversion upload file (gclid)') },
    '/api/settings': { get: op('Settings', 'All business settings') },
    '/api/settings/{key}': { put: op('Settings', 'Update company | codes | tax | sales | quotation | cancellation | publicForms', { parameters: [{ name: 'key', in: 'path', required: true, schema: s }] }) },
    '/api/settings/users': { get: op('Settings', 'Users'), post: op('Settings', 'Create user') },
    '/api/settings/websites': { get: op('Settings', 'Website API keys'), post: op('Settings', 'Create API key (shown once)') },
    '/api/settings/integrations': { get: op('Settings', 'Integration status (secrets masked)') },
    '/api/settings/integrations/{provider}/verify': { post: op('Settings', 'Verify credentials against the provider API', { parameters: [{ name: 'provider', in: 'path', required: true, schema: s }] }) },
    '/api/settings/audit-log': { get: op('Settings', 'Audit log') },
    '/api/webhooks/whatsapp': { get: { tags: ['Webhooks'], summary: 'Meta verification', responses: ok }, post: { tags: ['Webhooks'], summary: 'WhatsApp messages & statuses (X-Hub-Signature-256)', responses: ok } },
    '/api/webhooks/razorpay': { post: { tags: ['Webhooks'], summary: 'Razorpay events (X-Razorpay-Signature)', responses: ok } },
    '/api/webhooks/ivr': { post: { tags: ['Webhooks'], summary: 'IVR / missed call (X-TB-Signature HMAC)', responses: ok } },
    '/api/webhooks/meta-leads': { post: { tags: ['Webhooks'], summary: 'Meta Lead Ads', responses: ok } },
  },
};
