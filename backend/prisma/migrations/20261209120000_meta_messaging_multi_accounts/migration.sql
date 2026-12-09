-- Facebook Messenger and Instagram direct messages in the chat workspace.
ALTER TYPE "Channel" ADD VALUE IF NOT EXISTS 'MESSENGER';
ALTER TYPE "Channel" ADD VALUE IF NOT EXISTS 'INSTAGRAM';

-- Which WhatsApp number / email account a conversation is on (two of each can be connected).
ALTER TABLE "Conversation" ADD COLUMN "account" TEXT;
CREATE INDEX "Conversation_channel_externalId_idx" ON "Conversation"("channel", "externalId");
