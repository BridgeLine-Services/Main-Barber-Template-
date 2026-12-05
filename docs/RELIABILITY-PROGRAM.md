# The Reliability Program

Written for shop owners first, engineers second. The source code and schedules below are not proof that a deployment is configured or that a job ran. The current deployment's secrets, workflow enablement, and delivery history have not been verified here; unobserved evidence is marked as unknown, not healthy.

## What it is

A maintenance centre that answers five questions in plain language:

1. Is my website working?
2. Can customers book?
3. Are my customer records safe?
4. Are my backups working?
5. Is anything waiting on me?

## Where to find it

- **Is everything working?** `/dashboard/reliability` (owner). One screen, three
  sections: right now, software and updates, what to do next.
- **Launch checklist** `/dashboard/factory-status`. Per-item detail, technical
  codes kept behind plain summaries.
- **Search readiness** `/dashboard/seo-health`. What search engines cannot read.
- **Health endpoint** `/api/health` and `/api/readiness` for uptime monitors.

## What is checked, and by whom

| Area | Source | Notes |
| --- | --- | --- |
| Database reachable | `src/lib/health.ts` `checkDatabase` | A failed check is never drawn as healthy |
| Booking readiness | `buildReadinessReport` | Business, services, barbers, hours |
| Backup freshness | `checkBackupFreshness` + `evaluateBackupFreshness` | Only a *verified* backup counts, not an existing file |
| Backup encryption | `checkBackupEncryption` | Key present and 32 bytes |
| Media storage | `checkMediaStorage` | Unconfigured reads as not configured |
| Alert delivery | `checkAlerting` | Optional; absent is not a fault |
| Optional integrations | `checkOptionalIntegrations` | Existing feature ≠ working integration |
| Software support | `src/lib/platform-reliability/dependency-monitor.ts` | Vendor support needs live data; without it the answer is "could not check" |

## The four states you will see

- **Healthy** everything that was checked passed.
- **Needs attention** working now, will not stay that way without a small action.
- **Action required** something is broken or unsafe right now.
- **Not configured / could not check** the check did not run. This is never
  reported as healthy, because not knowing is not the same as being fine.

## Repairs: three classes

Classification lives in `dependency-monitor.ts` as a type, not a comment, so a
caller cannot accidentally treat an upgrade as routine.

**Automatic** (safe, additive, reversible): regenerate the Prisma client, re-run
diagnostics, reconcile generated files, run a backup verification, produce a
report. Only a same-line patch may ever qualify.

**Approval required** (a person decides): any minor or major dependency or
runtime upgrade, database migrations, authentication, payments, permissions,
production configuration.

**Manual specialist review**: suspected data corruption, a failed production
restore, a credential compromise, unexplained cross-tenant access, a failed
security-critical database operation.

### Dependency repairs

An approved dependency repair runs on its isolated branch. The workflow accepts only a package
already declared in `package.json`, installs the exact approved version, runs typecheck, lint, and
`test:ci` with the separately configured disposable `REPAIR_TEST_DATABASE_URL`, then rejects
unexpected or untracked file changes before committing. If those checks pass, the application
adapter opens a pull request and records its URL and test evidence. The PR still requires human
review; the workflow cannot merge or deploy. A live workflow run has not been verified from this
environment.

The program never deletes customer records, changes ownership, disables
authentication, alters permissions, bypasses tenant isolation, changes payment
behaviour, or touches a production schema on its own.

## How backups are verified

A backup object existing proves nothing. Verification means the archive was read
back, its manifest matched, and the database dump was restored into a disposable
database and queried. `scripts/backup-freshness.ts` and the archive workflow do
the read-back; the off-site rehearsal in CI restores into a scratch database.
Restores are never run against production.

## What to do when an alert appears

1. Read the sentence, not the code. It names what happened and what it means.
2. If it says action required, deal with that one first.
3. If it says could not check, nothing is broken; look again later.
4. If it mentions backups, check `/dashboard/factory-status` before assuming data
   is at risk.
5. Anything about permissions, payments or tenant access: stop and get a
   specialist. The program deliberately cannot fix those itself.

## Operational evidence status

This repository inspection is not a live deployment acceptance run. Do not interpret a workflow definition as proof that GitHub Actions is enabled, credentials exist, or a backup completed.

| Item | Implemented | Schedule in source | Actual execution / verification |
| --- | --- | --- | --- |
| Database off-site copy | Dump, encrypt, upload, read-back and scratch-restore workflow | Daily at 03:17 UTC in `.github/workflows/backup-offsite.yml` | Not verified in this pass; provider secrets and run history were not inspected |
| Media copy | Indexed photo copy and recovery-check workflow | Daily at 03:43 UTC in `.github/workflows/media-backup.yml` | Not verified in this pass; storage credentials and run history were not inspected |
| Restore rehearsal | Scratch-database rehearsal and evidence writer | Quarterly at 04:17 UTC in `.github/workflows/restore-rehearsal.yml` | No current staging run or persisted evidence was inspected |
| Retention archive | Separate archive job and retention code | Monthly at 04:17 UTC in `.github/workflows/backup-archive.yml` | Retention execution is not verified here |
| Maintenance report | Read-only report endpoint with `CRON_SECRET` authentication | Daily at 10:00 UTC in `vercel.json` | Deployment execution and persisted report history are not verified here |
| Alert delivery | Webhook delivery, bounded retry for critical events, duplicate suppression and delivery status | No standalone delivery schedule | A test can make a real HTTP request; it was not run to a live recipient. No recipient resolution or delivery receipt is established here |

The owner dashboard states what a warning means for the website and bookings, gives a next action, and identifies when specialist review is appropriate. Security scan availability is currently passed as unknown to the page, so it must never be read as a clean scan. CI tests that mock `fetch` are contract tests only; they do not prove a person received an alert.

## Rollback

Schema and production-role changes are never made automatically. The scheduled maintenance-report endpoint persists an immutable report snapshot; the restore rehearsal writes evidence only to the explicitly configured staging evidence database. `docs/ROLLBACK.md` covers reverting a release; `docs/DISASTER-RECOVERY.md` covers restoring data.
