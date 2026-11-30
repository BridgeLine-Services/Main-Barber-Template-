// Staged RLS groundwork (Part 8). RLS is NOT enabled: these tests prove the piece
// of application code that must exist before it can be, behaves correctly.
//
// What is proven:
//   1. A tenant is required and validated before any transaction opens.
//   2. The tenant is set with set_config(..., is_local => true), so it is scoped to
//      the transaction (the pooled-connection leak that SET without LOCAL causes).
//   3. Nothing leaks after the transaction: current_setting is empty again.
//   4. Two sequential transactions on the same pooled client see only their own
//      tenant value.
//   5. A failure inside the transaction rolls the work back.
import { prisma } from '../src/lib/prisma'
import {
  withTenant,
  withOrganization,
  withTenantAndOrganization,
  currentTenant,
  currentOrganization,
  assertTenantId,
  TenantContextError,
} from '../src/lib/tenant-context'

let passed = 0
let failed = 0
function assert(condition: boolean, message: string) {
  if (condition) { console.log(`  PASS ${message}`); passed++ }
  else { console.error(`  FAIL ${message}`); failed++ }
}
async function expectThrow(fn: () => Promise<unknown>, pattern: RegExp, message: string) {
  try { await fn(); assert(false, message) } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    assert(pattern.test(text), `${message} (said: ${text.slice(0, 80)})`)
  }
}

async function main() {
  console.log('--- a tenant is required, and it is validated ---')
  await expectThrow(() => withTenant('', async () => 1), /must be identified/i, 'an empty tenant is refused before a transaction opens')
  await expectThrow(() => withTenant(null, async () => 1), /must be identified/i, 'a null tenant is refused')
  await expectThrow(() => withTenant("x'; select 1; --", async () => 1), /not valid/i, 'a malformed tenant is refused')
  await expectThrow(
    () => withTenantAndOrganization('ckbusiness1234', null, async () => 1),
    /organization must be identified/i,
    'a dual-scoped transaction refuses a missing organization boundary',
  )
  await expectThrow(
    () => withTenantAndOrganization(null, 'ckorganizationA1', async () => 1),
    /shop must be identified/i,
    'a dual-scoped transaction refuses a missing business boundary',
  )
  assert(assertTenantId('ckbusiness1234') === 'ckbusiness1234', 'a well-formed shop id passes through unchanged')
  const error = (() => { try { assertTenantId('') } catch (e) { return e } })()
  assert(error instanceof TenantContextError, 'the refusal is a named TenantContextError, not a generic crash')

  console.log('--- the tenant is visible inside the transaction only ---')
  const inside = await withTenant('ckbusiness1234', async (tx) => currentTenant(tx))
  assert(inside === 'ckbusiness1234', 'the transaction sees its own tenant')
  const outside = await prisma.$queryRaw<Array<{ tenant: string | null }>>`
    SELECT nullif(current_setting('app.current_business_id', true), '') AS tenant
  `
  assert(outside[0]?.tenant === null, 'nothing leaks after the transaction commits (the SET LOCAL guarantee)')

  console.log('--- two transactions cannot contaminate each other ---')
  const first = await withTenant('ckbusinessAAA1', async (tx) => currentTenant(tx))
  const second = await withTenant('ckbusinessBBB2', async (tx) => currentTenant(tx))
  const after = await prisma.$queryRaw<Array<{ tenant: string | null }>>`
    SELECT nullif(current_setting('app.current_business_id', true), '') AS tenant
  `
  assert(first === 'ckbusinessAAA1' && second === 'ckbusinessBBB2', 'each transaction sees only its own tenant')
  assert(after[0]?.tenant === null, 'the pooled connection is clean after both')

  console.log('--- business, organization, and combined scopes stay independent ---')
  const organizationOnly = await withOrganization('ckorganizationA1', async (tx) => currentOrganization(tx))
  assert(organizationOnly === 'ckorganizationA1', 'an organization-only transaction sees its authorized organization')
  const businessOnlyOrganization = await withTenant('ckbusinessDDD4', async (tx) => currentOrganization(tx))
  assert(businessOnlyOrganization === null, 'a business-only transaction has no organization authority')
  const dual = await withTenantAndOrganization('ckbusinessEEE5', 'ckorganizationB2', async (tx) => ({
    business: await currentTenant(tx),
    organization: await currentOrganization(tx),
  }))
  assert(dual.business === 'ckbusinessEEE5' && dual.organization === 'ckorganizationB2', 'a dual-scoped transaction receives both independently validated keys')
  const nested = await withTenant('ckbusinessFFF6', async (tx) =>
    withOrganization('ckorganizationC3', async (sameTx) => ({
      business: await currentTenant(sameTx),
      organization: await currentOrganization(sameTx),
    }), tx),
  )
  assert(nested.business === 'ckbusinessFFF6' && nested.organization === 'ckorganizationC3', 'nested organization calls reuse the existing transaction and preserve business scope')
  const concurrent = await Promise.all([
    withOrganization('ckorganizationD4', async (tx) => currentOrganization(tx)),
    withOrganization('ckorganizationE5', async (tx) => currentOrganization(tx)),
  ])
  assert(concurrent[0] === 'ckorganizationD4' && concurrent[1] === 'ckorganizationE5', 'concurrent transactions cannot exchange organization context')
  const clearedContexts = await prisma.$queryRaw<Array<{ business: string | null; organization: string | null }>>`
    SELECT nullif(current_setting('app.current_business_id', true), '') AS business,
           nullif(current_setting('app.current_organization_id', true), '') AS organization
  `
  assert(clearedContexts[0]?.business === null && clearedContexts[0]?.organization === null, 'both context settings are cleared after commit')

  console.log('--- a failing transaction rolls back and still clears the context ---')
  await expectThrow(
    () => withTenantAndOrganization('ckbusinessCCC3', 'ckorganizationF6', async () => {
      throw new Error('simulated failure after both scopes were set')
    }),
    /simulated failure/i,
    'the original error is propagated to the caller',
  )
  const afterFailure = await prisma.$queryRaw<Array<{ business: string | null; organization: string | null }>>`
    SELECT nullif(current_setting('app.current_business_id', true), '') AS business,
           nullif(current_setting('app.current_organization_id', true), '') AS organization
  `
  assert(afterFailure[0]?.business === null && afterFailure[0]?.organization === null, 'a failed transaction leaves neither scope behind')

  console.log('--- the staging SQL exists and is not applied ---')
  const { readFileSync, existsSync } = await import('node:fs')
  assert(existsSync('prisma/rls/stage-1-roles.sql'), 'the role-split SQL ships with the repository')
  const roles = readFileSync('prisma/rls/stage-1-roles.sql', 'utf8')
  assert(/NOBYPASSRLS/.test(roles), 'the runtime role is explicitly denied BYPASSRLS')
  assert(/NOSUPERUSER/.test(roles), 'the runtime role is explicitly denied superuser')
  assert(!/ENABLE ROW LEVEL SECURITY/i.test(roles), 'stage 1 enables no policy: it cannot lock a shop out')
  const plan = readFileSync('docs/RLS-STAGING-PLAN.md', 'utf8')
  assert(/deliberately NOT enabled|NOT enabled/i.test(plan), 'the plan states plainly that RLS is not enabled')

  console.log(`\nRLS staging tests: ${passed} passed, ${failed} failed`)
  await prisma.$disconnect()
  process.exit(failed === 0 ? 0 : 1)
}

main().catch(async (error) => { console.error(error); await prisma.$disconnect(); process.exit(1) })
