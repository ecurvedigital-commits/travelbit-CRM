-- Follow-ups that carry a message and files, and can send themselves at the due time.
ALTER TABLE "FollowUp"
  ADD COLUMN "autoSend" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "channel" "Channel",
  ADD COLUMN "message" TEXT,
  ADD COLUMN "attachments" JSONB,
  ADD COLUMN "sourceMessageId" TEXT,
  ADD COLUMN "sentAt" TIMESTAMP(3),
  ADD COLUMN "sendError" TEXT,
  ADD COLUMN "filesPending" BOOLEAN NOT NULL DEFAULT false;

CREATE UNIQUE INDEX "FollowUp_sourceMessageId_key" ON "FollowUp"("sourceMessageId");
CREATE INDEX "FollowUp_customerId_status_idx" ON "FollowUp"("customerId", "status");
