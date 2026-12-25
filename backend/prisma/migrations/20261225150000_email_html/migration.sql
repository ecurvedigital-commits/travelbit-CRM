-- The formatted (HTML) version of an incoming email, kept apart so chat lists stay light.
CREATE TABLE "MessageHtml" (
    "messageId" TEXT NOT NULL,
    "html" TEXT NOT NULL,

    CONSTRAINT "MessageHtml_pkey" PRIMARY KEY ("messageId")
);

ALTER TABLE "MessageHtml" ADD CONSTRAINT "MessageHtml_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;
