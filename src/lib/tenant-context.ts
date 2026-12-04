/**
 * Transaction-local tenant context (RLS layer 2, application side).
 *
 * Sixty-five call sites across thirty-five files use these helpers today, and the number is
 * produced by `npm run tenant:operations` rather than maintained by hand (see
 * docs/TENANT-CONTEXT-ADOPTION.md for the current counts). RLS itself is still
 * not enabled in production, and docs/RLS-STAGING-PLAN.md explains why enabling
 * policies before the role split would give a false guarantee, so for now the helper
 * is the only boundary: every protected query runs inside a transaction that has
 * already set the tenant, so the day policies are switched on nothing has to move.
 *
 * Two contexts exist because two boundaries exist. A shop's data is scoped by
 * `app.current_business_id`; corporate rows are scoped by `app.current_organization_id`.
 * A row that belongs to a shop inside an organization answers to both, so a
 * dual-scoped transaction sets both settings rather than letting one stand in for the
 * other. Organization-level permission never widens a shop-level boundary: the policy
 * for a shop table reads only the business setting.
 *
 * The tenant is set with `set_config(..., is_local => true)`, which is the
 * function form of SET LOCAL: it is scoped to this transaction and is released
 * when the transaction ends, so a pooled connection can never hand one shop's
 * context to the next request.
 *
 * An absent or malformed tenant is refused here rather than passed to the
 * database, because `current_tenant()` returning NULL makes every policy
 * comparison false. Refusing loudly in the application produces a clear error
 * instead of a mysteriously empty result set.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

export class TenantContextError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TenantContextError'
  }
}

/** Business and organization ids are cuids in this schema; anything else is a bug. */
const TENANT_ID = /^[A-Za-z0-9_-]{8,64}$/

function assertId(value: string | null | undefined, what: string): string {
  const trimmed = (value ?? '').trim()
  if (!trimmed) {
    const article = what === 'organization' ? 'An' : 'A'
    throw new TenantContextError(`${article} ${what} must be identified before tenant-scoped data can be read or written.`)
  }
  if (!TENANT_ID.test(trimmed)) {
    throw new TenantContextError(`That ${what} identifier is not valid.`)
  }
  return trimmed
}

export function assertTenantId(businessId: string | null | undefined): string {
  return assertId(businessId, 'shop')
}

export function assertOrganizationId(organizationId: string | null | undefined): string {
  return assertId(organizationId, 'organization')
}

/**
 * Which boundaries a transaction is bound to. At least one is required: a scope with
 * neither would leave every policy comparing against NULL, which is the silent empty
 * result this module exists to prevent.
 */
export interface TenantScope {
  businessId?: string | null
  organizationId?: string | null
}

function assertScope(scope: TenantScope): { business: string | null; organization: string | null } {
  const business = scope.businessId ? assertTenantId(scope.businessId) : null
  const organization = scope.organizationId ? assertOrganizationId(scope.organizationId) : null
  if (!business && !organization) {
    throw new TenantContextError(
      'A shop or organization must be identified before tenant-scoped data can be read or written.',
    )
  }
  return { business, organization }
}

async function bindScope(
  tx: Prisma.TransactionClient,
  business: string | null,
  organization: string | null,
  merge = false,
): Promise<void> {
  // `is_local => true` is SET LOCAL: the value dies with the transaction, so a pooled
  // connection cannot carry one tenant's context into the next request. Settings that
  // this transaction does not use are set to the empty string, which the policies read
  // as absent, rather than being left to whatever the connection held before.
  //
  // `merge` is for a nested call inside an already-bound transaction: it sets only the
  // boundary it was asked for and leaves the other alone. Clearing it instead would
  // silently strip the context its caller established and break that caller's next query.
  if (!merge || business !== null) {
    await tx.$executeRaw`SELECT set_config('app.current_business_id', ${business ?? ''}, true)`
  }
  if (!merge || organization !== null) {
    await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${organization ?? ''}, true)`
  }
}

/**
 * Run `fn` inside a transaction bound to the given scope(s).
 *
 * `existingTx` is how nesting is handled: Prisma interactive transactions cannot be
 * opened inside one another, so a service that is already inside a transaction passes
 * its client in and the settings are applied to that same transaction instead of a
 * second one. Without this, a nested call would either throw or silently run outside
 * the context its caller established.
 */
export async function withTenantScope<T>(
  scope: TenantScope,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  existingTx?: Prisma.TransactionClient,
): Promise<T> {
  const { business, organization } = assertScope(scope)
  if (existingTx) {
    await bindScope(existingTx, business, organization, true)
    return fn(existingTx)
  }
  return prisma.$transaction(async (tx) => {
    await bindScope(tx, business, organization)
    return fn(tx)
  })
}

/**
 * Run `fn` inside a transaction whose shop is fixed to `businessId`.
 *
 * Use this for any query that will be protected by RLS once policies are enabled.
 * Reads that must span tenants (platform administration) stay outside it and must be
 * explicitly authorised and audited.
 */
export async function withTenant<T>(
  businessId: string | null | undefined,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  existingTx?: Prisma.TransactionClient,
): Promise<T> {
  return withTenantScope({ businessId }, fn, existingTx)
}

/**
 * Run `fn` inside a transaction whose organization is fixed to `organizationId`.
 *
 * This is corporate scope only. It does not grant access to any shop's rows: a shop
 * table's policy reads the business setting, which this transaction leaves empty.
 */
export async function withOrganization<T>(
  organizationId: string | null | undefined,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  existingTx?: Prisma.TransactionClient,
): Promise<T> {
  return withTenantScope({ organizationId }, fn, existingTx)
}

/**
 * Run `fn` inside a transaction bound to both a shop and its organization, for rows
 * that carry both identifiers. Both settings are set, so a dual-scoped policy is
 * satisfied by the pair and neither half can stand in for the other.
 */
export async function withTenantAndOrganization<T>(
  businessId: string | null | undefined,
  organizationId: string | null | undefined,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  existingTx?: Prisma.TransactionClient,
): Promise<T> {
  const business = assertTenantId(businessId)
  const organization = assertOrganizationId(organizationId)
  return withTenantScope({ businessId: business, organizationId: organization }, fn, existingTx)
}

/** Read the tenant currently bound to this transaction, or null. Diagnostic only. */
export async function currentTenant(tx: Prisma.TransactionClient): Promise<string | null> {
  const rows = await tx.$queryRaw<Array<{ tenant: string | null }>>`
    SELECT nullif(current_setting('app.current_business_id', true), '') AS tenant
  `
  return rows[0]?.tenant ?? null
}

/** Read the organization currently bound to this transaction, or null. Diagnostic only. */
export async function currentOrganization(tx: Prisma.TransactionClient): Promise<string | null> {
  const rows = await tx.$queryRaw<Array<{ organization: string | null }>>`
    SELECT nullif(current_setting('app.current_organization_id', true), '') AS organization
  `
  return rows[0]?.organization ?? null
}
