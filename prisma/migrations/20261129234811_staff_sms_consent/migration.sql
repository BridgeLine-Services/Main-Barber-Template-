-- CreateEnum
CREATE TYPE "StaffSmsConsentCategory" AS ENUM ('ORGANIZATION_ANNOUNCEMENT');

-- CreateTable
CREATE TABLE "StaffSmsConsent" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "organizationId" TEXT,
    "staffUserId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "category" "StaffSmsConsentCategory" NOT NULL,
    "action" "SmsConsentAction" NOT NULL,
    "disclosure" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "ipAddress" TEXT,
    "providerEventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffSmsConsent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StaffSmsConsent_businessId_staffUserId_category_createdAt_idx" ON "StaffSmsConsent"("businessId", "staffUserId", "category", "createdAt");

-- CreateIndex
CREATE INDEX "StaffSmsConsent_staffUserId_category_createdAt_idx" ON "StaffSmsConsent"("staffUserId", "category", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StaffSmsConsent_businessId_providerEventId_key" ON "StaffSmsConsent"("businessId", "providerEventId");

-- AddForeignKey
ALTER TABLE "StaffSmsConsent" ADD CONSTRAINT "StaffSmsConsent_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffSmsConsent" ADD CONSTRAINT "StaffSmsConsent_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffSmsConsent" ADD CONSTRAINT "StaffSmsConsent_staffUserId_fkey" FOREIGN KEY ("staffUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "OrganizationServicePriceRequest_templateId_businessId_status_id" RENAME TO "OrganizationServicePriceRequest_templateId_businessId_statu_idx";
