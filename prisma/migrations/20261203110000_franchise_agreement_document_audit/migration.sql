-- Additive only: one new audit action so an uploaded agreement document is recorded as its own
-- event rather than reusing an unrelated one.
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'FRANCHISE_AGREEMENT_DOCUMENT_UPLOADED';
