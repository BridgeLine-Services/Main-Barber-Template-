ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'MAINTENANCE_ACTION_APPROVED';
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'MAINTENANCE_ACTION_REJECTED';

ALTER TABLE "MaintenanceAction"
  ADD COLUMN "requiresSecondApproval" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "MaintenanceActionApproval" (
  "id" TEXT NOT NULL,
  "maintenanceActionId" TEXT NOT NULL,
  "approverId" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MaintenanceActionApproval_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MaintenanceActionApproval_maintenanceActionId_fkey"
    FOREIGN KEY ("maintenanceActionId") REFERENCES "MaintenanceAction"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "MaintenanceActionApproval_maintenanceActionId_approverId_key"
  ON "MaintenanceActionApproval"("maintenanceActionId", "approverId");
CREATE INDEX "MaintenanceActionApproval_maintenanceActionId_decision_createdAt_idx"
  ON "MaintenanceActionApproval"("maintenanceActionId", "decision", "createdAt");
