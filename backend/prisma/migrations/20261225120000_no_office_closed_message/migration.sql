-- Customers are never told that the office is closed. Replaces the saved off-hours texts that say so
-- (other edits are kept). A mapped Meta template still has the old wording and other variables, so it is unmapped.
UPDATE "MessageTemplate"
SET "body" = 'Namaste {{customerName}} 🙏 {{companyName}} se sampark karne ke liye dhanyavaad. Aapki enquiry ({{enquiryCode}}) hamein mil gayi hai. Best package aur price ke liye kripya travel date, kitne log aur departure city bata dijiye. Baat karne ke liye toll-free {{companyPhone}} par call karein.', "waTemplateName" = NULL, "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'off_hours_reply' AND ("body" ILIKE '%office band%' OR "body" ILIKE '%offline%' OR "body" ILIKE '%closed%');

UPDATE "MessageTemplate"
SET "body" = 'Namaste {{customerName}} 🙏 Thank you for contacting {{companyName}}. We have received your enquiry ({{enquiryCode}}). To share the best package and price, please tell us your travel date, number of travellers and departure city. To speak to us, call toll-free {{companyPhone}}.', "waTemplateName" = NULL, "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'off_hours_reply_en' AND ("body" ILIKE '%closed%' OR "body" ILIKE '%offline%');

-- Every message gets a reply: lift a saved cap that is still the old default.
UPDATE "Setting"
SET "value" = jsonb_set("value"::jsonb, '{autoReply,maxPerConversationPerDay}', '50')
WHERE "key" = 'automation' AND "value"::jsonb #>> '{autoReply,maxPerConversationPerDay}' = '10';
