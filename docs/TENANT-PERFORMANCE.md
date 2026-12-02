# Tenant security, and what it costs

A security model that makes the product slow gets turned off. This file records what the tenant
work costs at runtime, what was changed to keep that cost down, and what was measured rather than
assumed.

## 1. Transactions are opened per logical unit of work, not per query

`withTenant` opens one interactive transaction and binds `app.current_business_id` inside it with
`set_config(..., is_local => true)`. That is the only mechanism in PostgreSQL that both scopes the
value to the transaction and guarantees it cannot survive into the next request on a pooled
connection.

The consequence is a rule: **one transaction per logical unit**, not one per query and not one per
service call. Wrapping each query separately would pay a round trip for `BEGIN`, the binding, the
query and `COMMIT` every time, which is the pattern that turns a 3-query page into 12 round trips.

`src/lib/tenant-context.ts` therefore takes an optional `existingTx`. A nested call joins the
transaction it was given instead of opening another one, and `bindScope(existingTx, ...)` merges
the boundaries rather than clearing the one the caller had already set. Prisma does not support
nested interactive transactions, so a helper that opened its own would fail at runtime the first
time it was called from inside another one.

## 2. A report reads in one transaction, not four

`buildCommissionReport` reads settings, entries, barbers and rules. It previously issued four
independent queries on the global client. It now runs all four inside a single `withTenant`
transaction through a `tx`-taking internal function. That is one transaction instead of four
contexts, and it is also the only version that is correct under RLS: four separate transactions
could in principle be authorized under different contexts than the one the caller resolved.

The same shape applies to every service that is converted: a `*In(tx, ...)` internal function does
the work, and the exported function opens or joins the transaction.

## 3. Index coverage on tenant columns

An RLS policy evaluates a predicate against a tenant column on every row it considers. If that
column has no index, the policy check and the application's own filter both scan.

An audit of `prisma/schema.prisma` found four tables carrying a tenant column with no index that
covers it:

| Table | Column | Why it mattered |
| --- | --- | --- |
| `BarberService` | `businessId` | policy predicate on a join table read per barber |
| `StaffSmsConsent` | `organizationId` | organization policy predicate; the table was only indexed by `businessId` |
| `BarberRewardProgram` | `businessId` | policy predicate; only `[barberId, isActive]` existed |
| `AppointmentIntakeResponse` | `businessId` | policy predicate; only `appointmentId` existed |

Migration `20261202100000_tenant_lookup_indexes` adds them. It creates indexes only: no column, row,
constraint or policy changes, and nothing is dropped. The migration was applied to a database built
from an empty schema and the four indexes were confirmed present in `pg_indexes`.

## 4. Membership resolution

`resolveOrganizationContext` is the most-called security function in the organization surface: every
organization route and page resolves through it. It is deliberately not cached across requests,
because a cached membership is a cached authorization and a revoked member would keep their access
until the cache expired. It resolves once per request and the resulting context is passed down, so a
page that renders five organization panels performs one resolution, not five.

## 5. Policy expressions

Every policy compares against `current_setting('app.current_business_id', true)` rather than a
session variable, so the value is read once per statement by the planner and cannot be inherited.
Policies are written per command (`FOR ALL USING ... WITH CHECK ...`) rather than as several
permissive policies that PostgreSQL would OR together, which keeps the predicate count down and
avoids the permissive-policy trap where one loose policy widens another.

## 6. What was measured, and what was not

Measured on this machine against a database built from the migration history:

- The commission suite (74 assertions) passes with the report running in a single tenant
  transaction.
- The RLS enforcement suite (87 assertions) runs against a scratch database with policies applied
  and the restricted `barber_app` role, and is dropped afterwards.
- The four new indexes exist after `prisma migrate deploy` on an empty database.

Not measured: query plans and timings at production data volume. This repository has no production
data, and a plan taken on an empty table says nothing useful. That measurement belongs to the
staging step in `docs/RLS-STAGING-PLAN.md`, together with `EXPLAIN (ANALYZE, BUFFERS)` on the
heaviest organization report.

## 7. Caching

There is no tenant-keyed cache in the application. Where a cache exists (build-time and static
assets), it holds no tenant data. If one is added, its key must include both `businessId` and
`organizationId`; a cache keyed by path alone would serve one shop's page to another, which is the
failure mode this whole document exists to prevent.
