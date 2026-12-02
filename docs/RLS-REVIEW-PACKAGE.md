# RLS review package

Production RLS remains **off**. This review does not enable it, alter deployed database roles,
or connect to a production database. The policy template and disposable-database harness are
updated here; local execution was unavailable because this workspace has no PostgreSQL client
or database. The pull-request matrix makes the disposable PostgreSQL run mandatory.

## Current code changes

- The planner now treats `User` as shop-scoped because the model has `businessId`, and
  statically checks every classified model against its policy class.
- The staged policy includes indirect scopes for `Schedule`, `OrderItem`, and
  `TwoFactorRecoveryCode`; organization invitations; and one combined policy for dual-key
  models. Each dual-key row requires both its session-derived business and organization
  contexts; PostgreSQL permissive-policy OR semantics cannot let either boundary alone grant access.
- `withTenantScope()` supports business-only, organization-only, dual-boundary, nested
  transaction-client propagation, and transaction-local cleanup. The staging test covers
  context behavior; application-wide adoption remains a separate rollout gate.
- Platform RLS access is role-based (`barber_platform` membership), not a custom session
  variable. Stage 1 no longer grants that group to `barber_app`.
- The status and reconciliation tools require explicit database URLs and do not fall back
  to `DATABASE_URL`. The status report checks `FORCE ROW LEVEL SECURITY` as well as policy
  presence.
- Gift-card detail reads now use `withTenant()` and filter ledger rows by both the card
  and business identifiers, with an adversarial regression fixture.

## Evidence available

| Claim | Evidence / state |
|---|---|
| Model classification | `scripts/rls-plan.ts --check`; static comparison in `tests/rls-reconciliation.test.ts` |
| Catalog protection | `scripts/rls-reconcile.ts` compares every expected table against the catalog, including RLS-disabled tables the earlier version skipped; `tests/rls-reconcile-detection.test.ts` pins each detection |
| Dual-key policy shape | Static reconciliation asserts both settings in `USING` and `WITH CHECK`; disposable harness tests both matching and mismatched boundaries |
| Transaction-local context | `tests/rls-staging.test.ts` covers business, organization, combined, nested, concurrent, commit, and rollback context behavior |
| PostgreSQL policy execution | Harness is required in the PR matrix; local execution skipped because `psql`/PostgreSQL are unavailable |
| Application runtime with RLS enabled | Not proven; no staging run of the full application as `barber_app` |
| Organization query adoption | Helper exists, but organization query call sites have not all been moved into scoped transaction clients |
| Route audit | Payment endpoints with missing business context were reviewed and fail closed; the inventory's remaining static flags still need individual review |
| Support authorization and audit from app route | Not proven by the RLS harness; platform routes still need route-level review |
| Production RLS / production role configuration | Not inspected or changed |

## Remaining rollout gates

Before any staging or production enforcement, prove the role attributes and table ownership,
complete business and organization transaction-context adoption, run the full suite as the
non-owner runtime role, test concurrent pooled requests, verify support operations are
explicitly authorized and audited, and rehearse rollback on an isolated staging database.
See `docs/RLS-STAGING-PLAN.md`. Never claim production enforcement from a static policy file
or a disposable harness run.
