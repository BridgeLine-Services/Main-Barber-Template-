CREATE TYPE "FranchiseAgreementStatus" AS ENUM (
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'ACTIVE',
  'EXPIRING',
  'EXPIRED',
  'RENEWAL_PENDING',
  'TERMINATED',
  'ARCHIVED'
);

CREATE TYPE "FranchiseAgreementVersionStatus" AS ENUM (
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED'
);

CREATE UNIQUE INDEX "OrganizationLocation_organizationId_businessId_key"
  ON "OrganizationLocation"("organizationId", "businessId");

CREATE TABLE "FranchiseAgreement" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "agreementNumber" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "agreementType" TEXT NOT NULL,
  "status" "FranchiseAgreementStatus" NOT NULL DEFAULT 'DRAFT',
  "effectiveDate" DATE NOT NULL,
  "expirationDate" DATE,
  "renewalDate" DATE,
  "signedAt" TIMESTAMP(3),
  "terminatedAt" TIMESTAMP(3),
  "terminationReason" TEXT,
  "createdById" TEXT NOT NULL,
  "updatedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "FranchiseAgreement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FranchiseAgreement_organizationId_id_key" UNIQUE ("organizationId", "id"),
  CONSTRAINT "FranchiseAgreement_location_fkey"
    FOREIGN KEY ("organizationId", "businessId")
    REFERENCES "OrganizationLocation"("organizationId", "businessId")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "FranchiseAgreementDocument" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "agreementId" TEXT NOT NULL,
  "storageKey" TEXT NOT NULL,
  "checksum" TEXT NOT NULL,
  "contentType" TEXT NOT NULL,
  "byteSize" INTEGER NOT NULL,
  "originalName" TEXT NOT NULL,
  "uploadedById" TEXT NOT NULL,
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deletedAt" TIMESTAMP(3),
  CONSTRAINT "FranchiseAgreementDocument_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FranchiseAgreementDocument_organizationId_id_key" UNIQUE ("organizationId", "id"),
  CONSTRAINT "FranchiseAgreementDocument_agreement_fkey"
    FOREIGN KEY ("organizationId", "agreementId") REFERENCES "FranchiseAgreement"("organizationId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FranchiseAgreementDocument_size_check" CHECK ("byteSize" > 0)
);

CREATE TABLE "FranchiseAgreementVersion" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "agreementId" TEXT NOT NULL,
  "documentId" TEXT,
  "versionNumber" INTEGER NOT NULL,
  "checksum" TEXT NOT NULL,
  "uploadedById" TEXT NOT NULL,
  "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvalStatus" "FranchiseAgreementVersionStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
  "approvedById" TEXT,
  "approvedAt" TIMESTAMP(3),
  "effectiveDate" DATE,
  "changeDescription" TEXT,
  CONSTRAINT "FranchiseAgreementVersion_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "FranchiseAgreementVersion_organizationId_id_key" UNIQUE ("organizationId", "id"),
  CONSTRAINT "FranchiseAgreementVersion_agreement_fkey"
    FOREIGN KEY ("organizationId", "agreementId") REFERENCES "FranchiseAgreement"("organizationId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "FranchiseAgreementVersion_document_fkey"
    FOREIGN KEY ("organizationId", "documentId") REFERENCES "FranchiseAgreementDocument"("organizationId", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "FranchiseAgreementVersion_number_check" CHECK ("versionNumber" > 0)
);

CREATE UNIQUE INDEX "FranchiseAgreement_organizationId_agreementNumber_key"
  ON "FranchiseAgreement"("organizationId", "agreementNumber");
CREATE INDEX "FranchiseAgreement_organizationId_status_expirationDate_idx"
  ON "FranchiseAgreement"("organizationId", "status", "expirationDate");
CREATE INDEX "FranchiseAgreement_businessId_status_idx"
  ON "FranchiseAgreement"("businessId", "status");
CREATE UNIQUE INDEX "FranchiseAgreementDocument_storageKey_key"
  ON "FranchiseAgreementDocument"("storageKey");
CREATE INDEX "FranchiseAgreementDocument_organizationId_agreementId_uploadedAt_idx"
  ON "FranchiseAgreementDocument"("organizationId", "agreementId", "uploadedAt");
CREATE UNIQUE INDEX "FranchiseAgreementVersion_agreementId_versionNumber_key"
  ON "FranchiseAgreementVersion"("agreementId", "versionNumber");
CREATE UNIQUE INDEX "FranchiseAgreementVersion_organizationId_id_key"
  ON "FranchiseAgreementVersion"("organizationId", "id");
CREATE INDEX "FranchiseAgreementVersion_organizationId_agreementId_uploadedAt_idx"
  ON "FranchiseAgreementVersion"("organizationId", "agreementId", "uploadedAt");

-- Tenant enforcement for these new tables is covered by the existing organization_id policy family.
