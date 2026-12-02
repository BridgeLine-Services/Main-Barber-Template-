-- Tenant lookup indexes.
--
-- Every RLS policy on these tables compares a tenant column, and the application filters on
-- the same column. Four tables carried the column without an index, so both the policy check
-- and the application filter scanned the table. These are additive indexes: no column, row or
-- constraint changes, and nothing is dropped.

CREATE INDEX "BarberService_businessId_idx" ON "BarberService"("businessId");
CREATE INDEX "StaffSmsConsent_organizationId_idx" ON "StaffSmsConsent"("organizationId");
CREATE INDEX "BarberRewardProgram_businessId_idx" ON "BarberRewardProgram"("businessId");
CREATE INDEX "AppointmentIntakeResponse_businessId_idx" ON "AppointmentIntakeResponse"("businessId");
