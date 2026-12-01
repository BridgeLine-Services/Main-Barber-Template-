# RLS implementation status

This repository contains a staged RLS design, but it has not been verified against an isolated staging database in this task. No database connection, role, policy, or project/deployment environment setting was modified. Prisma Client generation used a temporary local placeholder URL and did not connect to a database.

## Required staging-only evidence

Before enabling policies, provision an isolated staging database and record:

- Database identity and confirmation that it is not production.
- `barber_migrator`, `barber_app`, and `barber_platform` role flags, ownership, grants, and memberships.
- Table owners and the complete Prisma model classification output.
- Application regression results while connected as `barber_app` with RLS disabled.
- Results with the existing policies enabled, then forced, including the adversarial tenant-context cases in `docs/RLS-STAGING-PLAN.md`.
- Migration success under `barber_migrator`, rollback rehearsal, and restored application behavior.

Use only the isolated staging database URL for `RLS_RECONCILIATION_DATABASE_URL`. Do not point these operations at `DATABASE_URL` unless that variable is explicitly a disposable staging database. Never enable RLS in production as part of this work.

## Agreement data

The new agreement, version, and document-metadata tables include `organizationId` so the existing organization RLS classification can include them. The agreement's composite location foreign key ensures its organization and business location match. Agreement file delivery is intentionally not implemented until a private storage provider is explicitly enabled; public media storage is not suitable for these legal documents.
