ALTER TABLE "NotificationLog"
ADD COLUMN "recipientUserId" TEXT;

CREATE INDEX "NotificationLog_recipientUserId_idx"
ON "NotificationLog"("recipientUserId");

ALTER TABLE "NotificationLog"
ADD CONSTRAINT "NotificationLog_recipientUserId_fkey"
FOREIGN KEY ("recipientUserId") REFERENCES "User"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
