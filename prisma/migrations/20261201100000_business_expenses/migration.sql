ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'BUSINESS_EXPENSE_CREATED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'BUSINESS_EXPENSE_UPDATED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'BUSINESS_EXPENSE_ARCHIVED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'BUSINESS_EXPENSE_SETTINGS_UPDATED';

CREATE TABLE "BusinessExpense" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "locationId" TEXT,
  "createdById" TEXT NOT NULL,
  "updatedById" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "description" VARCHAR(160) NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" CHAR(3) NOT NULL DEFAULT 'USD',
  "expenseDate" DATE NOT NULL,
  "vendor" VARCHAR(120),
  "paymentMethod" VARCHAR(40),
  "referenceNumber" VARCHAR(80),
  "notes" VARCHAR(1000),
  "archivedAt" TIMESTAMP(3),
  "version" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BusinessExpense_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BusinessExpense_amountMinor_positive" CHECK ("amountMinor" > 0),
  CONSTRAINT "BusinessExpense_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "BusinessExpense_businessId_expenseDate_idx" ON "BusinessExpense"("businessId", "expenseDate");
CREATE INDEX "BusinessExpense_businessId_locationId_expenseDate_idx" ON "BusinessExpense"("businessId", "locationId", "expenseDate");
CREATE INDEX "BusinessExpense_businessId_category_expenseDate_idx" ON "BusinessExpense"("businessId", "category", "expenseDate");
CREATE INDEX "BusinessExpense_businessId_archivedAt_expenseDate_idx" ON "BusinessExpense"("businessId", "archivedAt", "expenseDate");

CREATE TABLE "BusinessExpenseSettings" (
  "id" TEXT NOT NULL,
  "businessId" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "completeThrough" DATE,
  "updatedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BusinessExpenseSettings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BusinessExpenseSettings_businessId_key" UNIQUE ("businessId"),
  CONSTRAINT "BusinessExpenseSettings_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
