-- Messages no longer wait for approval: switch the built-in supplier request rule to auto-send
-- and update its description. Approval stays only for rules that issue GST invoices.
UPDATE "AutomationRule"
SET "requireApproval" = false,
    "description" = 'Sends the booking request to the service supplier by email / WhatsApp as soon as the service is added – no approval needed.'
WHERE "key" = 'ops.supplier_request';
