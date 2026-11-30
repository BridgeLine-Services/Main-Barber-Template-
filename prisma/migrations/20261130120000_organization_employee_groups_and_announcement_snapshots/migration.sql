CREATE TABLE "OrganizationEmployeeGroup" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "OrganizationEmployeeGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OrganizationEmployeeGroupMember" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "groupId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrganizationEmployeeGroupMember_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "OrganizationEmployeeGroup"
  ADD CONSTRAINT "OrganizationEmployeeGroup_organizationId_fkey"
  FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OrganizationEmployeeGroupMember"
  ADD CONSTRAINT "OrganizationEmployeeGroupMember_groupId_fkey"
  FOREIGN KEY ("groupId") REFERENCES "OrganizationEmployeeGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "OrganizationEmployeeGroup_organizationId_name_key"
  ON "OrganizationEmployeeGroup"("organizationId", "name");
CREATE INDEX "OrganizationEmployeeGroup_organizationId_active_idx"
  ON "OrganizationEmployeeGroup"("organizationId", "active");
CREATE UNIQUE INDEX "OrganizationEmployeeGroupMember_groupId_userId_key"
  ON "OrganizationEmployeeGroupMember"("groupId", "userId");
CREATE INDEX "OrganizationEmployeeGroupMember_organizationId_userId_idx"
  ON "OrganizationEmployeeGroupMember"("organizationId", "userId");

ALTER TABLE "OrganizationAnnouncement"
  ADD COLUMN "recipientUserIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "idempotencyKey" TEXT;
CREATE UNIQUE INDEX "OrganizationAnnouncement_idempotencyKey_key"
  ON "OrganizationAnnouncement"("idempotencyKey");
