-- Additive only: one new value on the audit action enum, so an executed repair is a distinct,
-- visible fact in the audit trail rather than being recorded as an approval.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'MAINTENANCE_ACTION_EXECUTED';
