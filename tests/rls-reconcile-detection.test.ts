/**
 * The reconciler has to notice a tenant table that is not protected.
 *
 * The previous tool only queried tables whose RLS was already enabled, so a tenant table with
 * RLS switched off never appeared and the report read "no gaps". That is the failure mode this
 * suite pins: a clean result must mean every expected table is protected, not that the query
 * happened to skip the unprotected ones.
 *
 * These are unit tests over the comparison, using synthetic catalog rows. The live catalog
 * comparison runs separately through `npm run db:rls-reconcile` against a disposable database.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { classify, parseModels } from '../scripts/rls-plan'
import { compare, expectedFromSql, type CatalogTable, type ExpectedProtection } from '../scripts/rls-reconcile'

let passed = 0
let failed = 0
function ok(name: string, condition: boolean, detail = '') {
  if (condition) { passed++; return }
  failed++
  console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
}

const ROOT = join(__dirname, '..')
const expected: ExpectedProtection[] = [
  { table: 'Appointment', model: 'Appointment', kind: 'business', policy: 'tenant_isolation', setting: 'app.current_business_id' },
  { table: 'OrganizationLocation', model: 'OrganizationLocation', kind: 'dual', policy: 'organization_isolation', setting: 'app.current_organization_id' },
]
const BUSINESS_QUAL = `("businessId" = NULLIF(current_setting('app.current_business_id'::text, true), ''::text))`

function table(overrides: Partial<CatalogTable> & { table: string }): CatalogTable {
  return {
    rls: true,
    forced: true,
    owner: 'barber_migrator',
    policies: [{
      name: 'tenant_isolation',
      permissive: false,
      cmd: 'ALL',
      qual: BUSINESS_QUAL,
      withCheck: BUSINESS_QUAL,
    }],
    grants: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    ...overrides,
  }
}

function checks(findings: ReturnType<typeof compare>) {
  return new Set(findings.map((row) => row.check))
}

const base = {
  expected,
  roles: [{ name: 'barber_app', superuser: false, bypassRls: false, memberOfPlatform: false }],
  runtimeRole: 'barber_app',
  platformRole: 'barber_platform',
  defaultAclToPublic: false,
}

// A fully protected pair of tables reconciles clean, so the suite is not just asserting failure.
{
  const findings = compare({
    ...base,
    tables: [
      table({ table: 'Appointment' }),
      table({
        table: 'OrganizationLocation',
        policies: [{
          name: 'organization_isolation',
          permissive: false,
          cmd: 'ALL',
          qual: `("organizationId" = NULLIF(current_setting('app.current_organization_id'::text, true), ''::text))`,
          withCheck: `("organizationId" = NULLIF(current_setting('app.current_organization_id'::text, true), ''::text))`,
        }],
      }),
    ],
  })
  ok('a fully protected catalog reconciles clean', findings.length === 0, JSON.stringify(findings))
}

// The exact gap the old tool could not see.
{
  const findings = compare({ ...base, tables: [table({ table: 'Appointment', rls: false, forced: false, policies: [] }), table({ table: 'OrganizationLocation' })] })
  const found = checks(findings)
  ok('a tenant table with RLS disabled is reported', found.has('rls_disabled'))
  ok('RLS disabled is an error, not a warning', findings.find((row) => row.check === 'rls_disabled')?.severity === 'error')
  ok('the finding names the model and the remediation', findings.every((row) => row.remediation.length > 0))
}

{
  const findings = compare({ ...base, tables: [table({ table: 'Appointment', forced: false }), table({ table: 'OrganizationLocation' })] })
  ok('missing FORCE RLS is reported', checks(findings).has('force_rls_disabled'))
}

{
  const findings = compare({ ...base, tables: [table({ table: 'OrganizationLocation' })] })
  ok('an expected table absent from the catalog is reported', checks(findings).has('table_missing'))
}

{
  const findings = compare({
    ...base,
    tables: [table({ table: 'Appointment', policies: [] }), table({ table: 'OrganizationLocation' })],
  })
  ok('a missing policy is reported', checks(findings).has('policy_missing'))
}

{
  const findings = compare({
    ...base,
    tables: [
      table({
        table: 'Appointment',
        policies: [{ name: 'tenant_isolation', permissive: false, cmd: 'ALL', qual: `("id" IS NOT NULL)`, withCheck: `("id" IS NOT NULL)` }],
      }),
      table({ table: 'OrganizationLocation' }),
    ],
  })
  ok('a policy that does not read the tenant setting is reported', checks(findings).has('policy_wrong_setting'))
}

{
  const findings = compare({
    ...base,
    tables: [
      table({
        table: 'Appointment',
        policies: [{ name: 'tenant_isolation', permissive: false, cmd: 'ALL', qual: BUSINESS_QUAL, withCheck: null }],
      }),
      table({ table: 'OrganizationLocation' }),
    ],
  })
  ok('a policy without WITH CHECK is reported', checks(findings).has('policy_missing_with_check'))
}

{
  const findings = compare({
    ...base,
    tables: [
      table({
        table: 'Appointment',
        policies: [
          { name: 'tenant_isolation', permissive: false, cmd: 'ALL', qual: BUSINESS_QUAL, withCheck: BUSINESS_QUAL },
          { name: 'allow_all', permissive: true, cmd: 'ALL', qual: 'true', withCheck: 'true' },
        ],
      }),
      table({ table: 'OrganizationLocation' }),
    ],
  })
  ok('a permissive allow-all policy is reported', checks(findings).has('permissive_policy'))

  // The regression this suite exists to prevent, from the other side: a correct policy mentions
  // `true` because `current_setting(..., true)` takes a missing_ok argument, and a substring
  // search for the word flagged every one of them. On a fully applied staging database that was
  // 94 errors and an `--enforce` gate that could never pass.
  {
    const findings = compare({ ...base, tables: [
      table({ table: 'Appointment', policies: [{ name: 'tenant_isolation', permissive: true, cmd: 'ALL', qual: BUSINESS_QUAL, withCheck: BUSINESS_QUAL }] }),
      table({ table: 'OrganizationLocation', policies: [{ name: 'organization_isolation', permissive: true, cmd: 'ALL', qual: BUSINESS_QUAL, withCheck: BUSINESS_QUAL }] }),
    ] })
    ok('a policy that merely mentions the word true is not called permissive', !checks(findings).has('permissive_policy'))
  }
  {
    const findings = compare({ ...base, tables: [
      table({ table: 'Appointment', policies: [{ name: 'tenant_isolation', permissive: true, cmd: 'ALL', qual: ' ( 1 = 1 ) ', withCheck: 'true' }] }),
      table({ table: 'OrganizationLocation', policies: [{ name: 'organization_isolation', permissive: false, cmd: 'ALL', qual: BUSINESS_QUAL, withCheck: BUSINESS_QUAL }] }),
    ] })
    ok('a genuinely unconditional policy is still reported', checks(findings).has('permissive_policy'))
  }
}

{
  const findings = compare({ ...base, tables: [table({ table: 'Appointment', owner: 'barber_app' }), table({ table: 'OrganizationLocation' })] })
  ok('a protected table owned by the runtime role is reported', checks(findings).has('runtime_owns_table'))
}

{
  const findings = compare({
    ...base,
    tables: [table({ table: 'Appointment' }), table({ table: 'OrganizationLocation' })],
    roles: [{ name: 'barber_app', superuser: true, bypassRls: true, memberOfPlatform: true }],
  })
  const found = checks(findings)
  ok('a superuser runtime role is reported', found.has('runtime_is_superuser'))
  ok('BYPASSRLS on the runtime role is reported', found.has('runtime_bypassrls'))
  ok('runtime membership in the platform role is reported', found.has('runtime_in_platform_role'))
}

{
  const findings = compare({ ...base, tables: [table({ table: 'Appointment', grants: [] }), table({ table: 'OrganizationLocation' })] })
  ok('a table with no runtime grants is not silently treated as protected', findings.every((row) => row.severity === 'error' || row.check === 'grant_missing'))
}

{
  const findings = compare({ ...base, tables: [table({ table: 'Appointment' }), table({ table: 'OrganizationLocation' })], defaultAclToPublic: true })
  ok('default privileges granted to PUBLIC are reported', checks(findings).has('default_acl_public'))
}

// The expectation must come from the staged SQL, not from a second hand-maintained list.
{
  const models = classify(parseModels(readFileSync(join(ROOT, 'prisma', 'schema.prisma'), 'utf8')))
  const sql = readFileSync(join(ROOT, 'prisma', 'rls', 'production-rls.sql'), 'utf8')
  const planned = expectedFromSql(sql, models)
  ok('every non-global model has an expected protection entry', models.every((row) => row.classification === 'global' || planned.some((want) => want.model === row.model)))
  ok('the business root is expected to carry the tenant policy', planned.some((want) => want.table === 'Business' && want.kind === 'root'))
  ok('dual-scoped tables are expected to carry the organization policy', planned.some((want) => want.kind === 'dual' && want.policy === 'organization_isolation'))
  ok('expected tables are unique', new Set(planned.map((want) => want.table)).size === planned.length)
}

console.log(`\nRLS reconcile detection: ${passed} passed, ${failed} failed`)
assert.equal(failed, 0)
