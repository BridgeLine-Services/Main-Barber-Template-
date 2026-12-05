# Current status

Last verified: 2026-12-04, against `main` at
`641a293da643d61c00281af5b5995e728272ae64`; the latest reliability follow-up was verified at
`0c63df4e9b7fe50763c044b6e44133aa650cd5b2`.

The reproducible Phase 0 results and initial environment limitations are recorded in
[`BASELINE-2026-12-04.md`](BASELINE-2026-12-04.md), which is a historical snapshot against
`34e539682210f38f9cdf2df37a73d0eed2059a23`. PR [#132](https://github.com/BridgeLine-Services/Main-Barber-Template-/pull/132)
merged the JSON-LD security fix, and PR [#133](https://github.com/BridgeLine-Services/Main-Barber-Template-/pull/133)
merged the dependency lockfile and initial workflow hardening.

## Verified follow-up

- Both public JSON-LD script sinks use script-safe serialization. Rendered-output coverage passes
  (`tests/seo-health.test.ts`: 66); the fix is on `main` through PR #132.
- `package-lock.json` contains the available non-major `minimatch` security patch. Four high
  advisories remain in the Prisma 6 toolchain and require evaluating a Prisma 7 major upgrade;
  `npm audit --omit=dev` reports zero runtime advisories.
- Dependency-repair follow-up (`src/lib/platform-reliability/github-repair-adapter.ts`,
  `.github/workflows/repair-dependency-bump.yml`) validates the target package is already declared,
  verifies no unexpected or untracked files changed, and opens a review-required PR only after the
  isolated install, typecheck, lint, and `test:ci` workflow succeeds. The existing immutable action
  pins and token boundaries remain in place. The adapter also rejects malformed dependency shapes.
  A live GitHub workflow run remains unverified.
- On follow-up revision `0c63df4`, `npm run typecheck`, `npm run architecture:check` (852 files),
  `npm run test:architecture`, `npm run test:security-sweep` (74), the GitHub repair adapter test
  (43), `npm run test:repair-executor` (20), `npm run test:reliability-program` (104), and targeted
  ESLint pass.
- Prior verified checks remain recorded for `npm run client:independence`, `npm run test:cron-plan`
  (41), the accessibility guard (44), and the acceptance index (31).
- The tenant-operation inventory currently measures 71 filter-only operations. Production RLS
  remains disabled; the documented role, tenant-context, staging, pooling, restore, and approval
  gates are not satisfied.
- Database-backed organization, booking, backup failure-mode, full CI, and production-build
  verification remain incomplete because `DATABASE_URL` is unavailable. No claim of production
  acceptance is made.

The remaining sections preserve the older `e610dc5` snapshot and are not current acceptance
evidence.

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
