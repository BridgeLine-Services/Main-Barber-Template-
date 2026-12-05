# Current status

Latest verified base: `main` at `320f49dbe6a9bc897b25d098582792af6c2a313b` (PR #135 merged).
The tenant-context follow-up in this phase is validated at source revision
`a81b94d9692f398007b027555a30e2cb87f736ee`; it is not production-verified.

## Current phase: Parts 9, 15, 5/18, 11, 14 and 16

- **Part 9 — reliability:** PR #135 added owner-visible repair execution, check state, timestamps
  and a validated review link. It uses the existing result field, adds no migration, and cannot
  merge or deploy. The reliability dashboard test passes (71) and the program test passes (104).
  A live GitHub repair run remains unverified.
- **Part 15 — security:** PR #135 fixed the medium-risk dependency-workflow trust-boundary finding
  by requiring the default branch and verifying the exact executor-created base commit before
  repository commands run. The follow-up source review found no additional vulnerabilities in the
  reviewed areas. Deployed RLS, secret scopes, private-storage permissions, and live webhook/action
  configuration could not be verified.
- **Parts 5/18 — tenant isolation:** PR #135 scoped organization reporting and scheduled work.
  This phase adds transaction-local tenant context to owner utilization, ecommerce catalog, and
  marketing dashboard reads. The generated adoption inventory is down from 71 to 66 filter-only
  files; tenant-context and inventory checks pass. Production RLS remains disabled by design;
  broader adoption and its staging, pooling, role-split and approval prerequisites remain.
- **Part 11 — cron:** the Hobby-compatible schedule test passes (41). A live Vercel deployment
  and execution history were not inspected.
- **Part 14 — accessibility:** the static accessibility guard passes (44). Playwright/keyboard/
  screen-reader verification remains incomplete because the production build cannot collect page
  data without `DATABASE_URL`.
- **Part 16 — client independence:** `npm run client:independence` passes. PR #134's GitHub CI
  matrix passed solo, multi-barber and multi-location configurations, plus the client-copy build.
  Full branding, pricing, hours, policy and content variation is not proven here; local matrix
  tests require `CLIENT_CONFIGURATION` and a disposable `DATABASE_URL`.

## Verification and remaining gates

- Passed on the current source: `npm run typecheck`, `npm run lint`, `npm run architecture:check`
  (852 source files), `npm run tenant:operations:check` (137 files, 869 operations, 66 filter-only
  files), tenant context (33), cron plan (41), accessibility guard (44), security sweep (76),
  repair adapter (44), reliability dashboard (71), client independence, and targeted ESLint.
- `npm run test:ci` and the organization dashboard data test stop because `DATABASE_URL` is
  missing. The production build compiles and typechecks, then cannot collect page data for the
  same missing configuration. These are not passing database or complete-build checks.
- No live GitHub Actions repair run, Vercel cron execution, production deployment, disposable
  database run, or production RLS activation was performed. PRs #132–#135 are merged.

The remaining sections preserve an older `e610dc5` snapshot and are historical context, not
current acceptance evidence.

> **Historical snapshot:** The following status was recorded against `e610dc5`
> and is superseded by the follow-up above. Its counts and feature claims
> must not be used as current without re-verification.

## Repository baseline

- `main` at `e610dc5`, all five workflows green on that commit (Template CI, Client CI,
  Independent Client Configuration Matrix, Architecture Constitution, Push on main).
- Runtime: Node 24. Framework: Next 16.4.6, React 19.3, Prisma 6.19.3, TypeScript 5.5.
- Database: PostgreSQL 15/16 in CI; production RLS **deliberately not enabled**.

## Gates that were actually run

| Gate | Result |
| --- | --- |
| `npm run typecheck` | PASS |
| `npm run typecheck:strict` | PASS, over the staged file list in `tsconfig.strict.json` (now including `src/lib/platform-reliability`, `src/lib/storage`, `src/app/api/cron` and `src/components/organization`) |
| `npm run lint` | PASS, 0 errors |
| `npm run build` | PASS locally with `DATABASE_URL` and `NEXTAUTH_SECRET` set |
| `npm run architecture:check` | PASS, 851 files scanned |
| `npm run env:drift` | PASS, 118 declared variables |
| `npm run client:independence` | PASS, no client-specific hardcoding |
| `npm run tenant:operations -- --check` | PASS, 0 unreviewed tenant-scoped operations |
| Cron plan (`tests/cron-plan.test.ts`) | PASS, 41 |

Not executed here: GitHub Actions on a staging deployment, CodeQL, and any run against real
Stripe, Twilio, Upstash or SMTP credentials. Those remain unverified from this environment.

## Transaction-level tenant isolation

Counts come from `npm run tenant:operations -- --json`:

| Measure | Value |
| --- | --- |
| Files holding database access | 137 |
| Operations found | 869 |
| Inside a tenant context | 110 |
| Receiving a client from a caller | 2 |
| Intentionally global, reviewed | 25 |
| **Filtered on a tenant column but not in a context** | **84** |
| Unreviewed | 0 |

The 84 is the honest number: those files pass a `businessId` filter to the global client. They are
not a leak today, because the filter is the boundary, but they are not ready for RLS either. The
backlog has fallen from 102 to 84 and the ratchet in `--check` fails if it grows.

## Reliability Program

- Policy, proposal, approval and history layers are implemented and tested.
- Repair execution is implemented: `github-repair-adapter.ts` prepares an allow-listed change on an
  isolated branch, opens a pull request, and reads the pull request's own CI run as the test
  evidence. It cannot merge or deploy, and a specialist incident is refused before a branch exists.
- `repair-execution-runner.ts` connects the final approval to execution, records state on the same
  maintenance row, and is idempotent.
- Not yet built: the dashboard does not show execution status separately from approval status, and
  the isolated GitHub Actions workflow that applies a dependency bump is not written. Without it a
  dependency proposal reaches the adapter but cannot be turned into a tested change.

## Franchise agreements

- Records, status transitions, approval workflow and audit entries are implemented.
- Private document storage is implemented behind configuration: provider-neutral S3-compatible
  storage, SigV4 presigning signed in-process, PDF/DOCX byte validation, SHA-256 checksums,
  server-derived storage keys, versioned rows, and short-lived download links.
- Feature-gated: with no bucket configured, the routes answer 503 and the screen says so plainly.
  It has not been exercised against a real bucket from this environment.

## Growth model

- Six stages, matching the master requirements: independent barber, established independent barber,
  small barbershop, growing barbershop, multi-location business, franchise organization.
- Existing stage identifiers are preserved; the added stage is new rather than a rename, so a saved
  `intendedStage` still resolves to the stage it meant.
- Capabilities are marked `available` only when a page in this application does it, `partial` when
  the engine exists without a complete screen, and `planned` when it does not exist.

## Organization and locations

- Organizations, members, invitations, locations, assignments, employee groups, brand settings,
  service templates and franchise agreements are implemented with organization-scoped
  transactions.
- Multi-location operation from a single login remains partial: the organization layer exists, the
  per-location experience is not finished.

## TypeScript strictness

`tsconfig.strict.json` is a staged gate: files are added to it as they become clean under `strict`
and `noUncheckedIndexedAccess`, and the list only grows. It currently covers the organization,
payments, pay, marketing, growth referral, platform-reliability and private-storage libraries, the
cron routes, and the organization components. Making those groups clean required narrowing six
reliability modules and three UI call sites, all without changing behaviour.

Not yet covered: the dashboard route handlers (`src/app/api/dashboard/**`) and the dashboard pages,
which still carry about fifty strict errors between them. They are the next group, not an abandoned
one.

## Deliberately not done

- Production RLS activation: staged plan unchanged, awaiting a non-production database and approval.
- Composite-index tuning beyond the four indexes already added: needs real volume to justify.
- Repair execution for application source: the allow-list refuses it on purpose.
