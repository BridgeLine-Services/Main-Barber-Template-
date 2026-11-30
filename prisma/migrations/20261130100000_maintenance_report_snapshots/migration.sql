CREATE TABLE "MaintenanceReportSnapshot" (
    "id" TEXT NOT NULL,
    "reportKey" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL,
    "overall" TEXT NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MaintenanceReportSnapshot_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MaintenanceReportSnapshot_reportKey_key" ON "MaintenanceReportSnapshot"("reportKey");
CREATE INDEX "MaintenanceReportSnapshot_generatedAt_idx" ON "MaintenanceReportSnapshot"("generatedAt");
CREATE INDEX "MaintenanceReportSnapshot_overall_generatedAt_idx" ON "MaintenanceReportSnapshot"("overall", "generatedAt");
