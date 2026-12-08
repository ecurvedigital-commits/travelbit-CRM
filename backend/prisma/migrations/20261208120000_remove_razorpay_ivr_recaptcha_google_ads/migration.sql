-- Razorpay, IVR / toll-free, Google reCAPTCHA and Google Ads integrations were removed.

-- Razorpay payment links
ALTER TABLE "PaymentLink" DROP CONSTRAINT "PaymentLink_bookingId_fkey";
DROP TABLE "PaymentLink";

-- Razorpay payment id (webhook de-duplication)
DROP INDEX "Payment_gatewayPaymentId_key";
ALTER TABLE "Payment" DROP COLUMN "gatewayPaymentId";

-- Stored (encrypted) credentials and webhook history of the removed providers
DELETE FROM "IntegrationCredential" WHERE "provider" IN ('razorpay', 'ivr', 'recaptcha', 'google_ads');
DELETE FROM "WebhookEvent" WHERE "provider" IN ('razorpay', 'ivr');

-- Payment-link message template and the reCAPTCHA website-form setting
DELETE FROM "MessageTemplate" WHERE "key" = 'payment_link';
DELETE FROM "Setting" WHERE "key" = 'publicForms';
