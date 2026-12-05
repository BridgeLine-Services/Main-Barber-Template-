/**
 * Tenant context, used rather than merely available (Section 5).
 *
 * `withTenant` was defined and called by nothing, which is the gap the brief names. These
 * assertions pin the fail-closed behaviour and the call sites that now use it, so the
 * count only ever grows.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  assertOrganizationId,
  assertTenantId,
  TenantContextError,
  withOrganization,
  withTenantAndOrganization,
  withTenantScope,
} from '../src/lib/tenant-context'

const root = process.cwd()
let passed = 0
const failures: string[] = []
function ok(name: string, condition: boolean) {
  if (condition) passed += 1
  else failures.push(name)
}
function throws(name: string, fn: () => unknown) {
  try {
    fn()
    failures.push(name)
  } catch (error) {
    if (error instanceof TenantContextError) passed += 1
    else failures.push(`${name} (wrong error type)`)
  }
}

// --- fail closed ---
throws('an empty id is refused', () => assertTenantId(''))
throws('a whitespace id is refused', () => assertTenantId('   '))
throws('a missing id is refused', () => assertTenantId(undefined))
throws('a null id is refused', () => assertTenantId(null))
throws('a too short id is refused', () => assertTenantId('abc'))
throws('an id with a space is refused', () => assertTenantId('abc def ghi'))
throws('an id with a slash is refused', () => assertTenantId('abc/def/ghi'))
ok('a valid id passes through', assertTenantId('clx1234567890abcdef') === 'clx1234567890abcdef')
ok('surrounding space is trimmed', assertTenantId('  clx1234567890abcdef  ') === 'clx1234567890abcdef')
ok('the error says what is wrong, without the id', (() => {
  try {
    assertTenantId('')
    return false
  } catch (error) {
    return error instanceof TenantContextError && !/clx/.test(error.message)
  }
})())

// --- the helper sets the tenant inside the transaction ---
const helper = readFileSync(join(root, 'src/lib/tenant-context.ts'), 'utf8')
ok('withTenant binds the tenant with set_config', /set_config\('app\.current_business_id'/.test(helper))
// `true` is set_config's is_local argument, which is SET LOCAL: the value dies with the
// transaction. Pinning the argument rather than the variable name keeps this assertion
// about the guarantee instead of about a particular refactor.
ok(
  'the business binding is transaction local',
  /set_config\('app\.current_business_id', \$\{[^}]+\}, true\)/.test(helper),
)
ok(
  'the organization binding is transaction local',
  /set_config\('app\.current_organization_id', \$\{[^}]+\}, true\)/.test(helper),
)
ok(
  'a caller can hand in its own transaction instead of opening a nested one',
  /existingTx\?: Prisma\.TransactionClient/.test(helper) && /if \(existingTx\)/.test(helper),
)
// Verified against a live database as well: inside withTenant(shop), a nested
// withOrganization(org, tx) leaves the shop bound instead of clearing it, so the caller's
// next query is still scoped. Merging is what makes propagation safe.
ok(
  'a nested call merges into the existing transaction instead of clearing the other boundary',
  /bindScope\(existingTx, business, organization, true\)/.test(helper),
)
ok('the callback runs inside the same transaction', /prisma\.\$transaction\(async \(tx\) => \{[\s\S]*return fn\(tx\)/.test(helper))

// --- call sites that now use it ---
const scopedRoutes = ['src/app/api/dashboard/customers/route.ts']
for (const route of scopedRoutes) {
  const source = readFileSync(join(root, route), 'utf8')
  ok(`${route} reads inside a tenant context`, source.includes('withTenant(businessId'))
  ok(`${route} does not read customers outside it`, !/prisma\.customer\./.test(source))
}
const customersRoute = readFileSync(join(root, 'src/app/api/dashboard/customers/route.ts'), 'utf8')
ok(
  'a staff session without a shop is refused, not answered with an empty list',
  /if \(!businessId\)/.test(customersRoute) && /status: 401/.test(customersRoute),
)

// A type annotation (`typeof prisma.review.findMany`) is not a read. Only an awaited
// call on the global client counts as the thing this test is about.
function readsOnGlobalClient(source: string, model: string): boolean {
  return new RegExp(`await prisma\\.${model}\\.`).test(source)
}

// --- public pages moved onto the tenant transaction (Phase 1 sweep) ---
// A shop's own website is still a shop's data. Filtering by businessId on the global
// client reads zero rows the moment policies are enforced, so these pages now open the
// same transaction the dashboard does.
const publicPages: Array<[string, string]> = [
  ['src/app/(customer)/faq/page.tsx', 'faq'],
  ['src/app/(customer)/barbers/page.tsx', 'barber'],
  ['src/app/(customer)/page.tsx', 'websiteContent'],
  ['src/app/(customer)/layout.tsx', 'businessSEO'],
  ['src/app/(customer)/about/page.tsx', 'barber'],
]
for (const [file, model] of publicPages) {
  const source = readFileSync(join(root, file), 'utf8')
  ok(`${file} opens a tenant transaction`, source.includes('withTenant(business.id'))
  ok(`${file} reads ${model} inside it, not on the global client`, !readsOnGlobalClient(source, model))
}

// --- dashboard pages moved onto the tenant transaction (Phase 1, second slice) ---
const dashboardPages: Array<[string, string]> = [
  ['src/app/(dashboard)/dashboard/seo-health/page.tsx', 'businessSEO'],
  ['src/app/(dashboard)/dashboard/no-shows/page.tsx', 'noShowPolicy'],
  ['src/app/(dashboard)/dashboard/schedule/page.tsx', 'schedule'],
  ['src/app/(dashboard)/dashboard/reviews/page.tsx', 'review'],
  ['src/app/(dashboard)/dashboard/services/page.tsx', 'service'],
]
for (const [file, model] of dashboardPages) {
  const source = readFileSync(join(root, file), 'utf8')
  ok(`${file} opens a tenant transaction`, source.includes('withTenant('))
  ok(`${file} reads ${model} inside it, not on the global client`, !readsOnGlobalClient(source, model))
}

// --- public site, third slice: the renderer and the remaining public pages ---
const publicSiteFiles: Array<[string, string]> = [
  ['src/components/customer/home/CustomerHomepage.tsx', 'barber'],
  ['src/app/(customer)/gallery/page.tsx', 'mediaAsset'],
  ['src/app/(customer)/services/page.tsx', 'service'],
  ['src/app/(customer)/reviews/page.tsx', 'review'],
  ['src/app/(customer)/queue/[id]/page.tsx', 'waitlistEntry'],
]
for (const [file, model] of publicSiteFiles) {
  const source = readFileSync(join(root, file), 'utf8')
  ok(`${file} opens a tenant transaction`, source.includes('withTenant('))
  ok(`${file} reads ${model} inside it, not on the global client`, !readsOnGlobalClient(source, model))
}

// --- fourth slice: growth, loyalty, inventory, walk-in queue ---
const fourthSlice: Array<[string, string]> = [
  ['src/app/(dashboard)/dashboard/growth/page.tsx', 'referralAttribution'],
  ['src/app/(dashboard)/dashboard/loyalty/page.tsx', 'businessRewardProgram'],
  ['src/app/(dashboard)/dashboard/inventory/page.tsx', 'inventoryItem'],
  ['src/app/(customer)/queue/page.tsx', 'service'],
]
for (const [file, model] of fourthSlice) {
  const source = readFileSync(join(root, file), 'utf8')
  ok(`${file} opens a tenant transaction`, source.includes('withTenant('))
  ok(`${file} reads ${model} inside it, not on the global client`, !readsOnGlobalClient(source, model))
}

// --- fifth slice: getting started, before/after, recurring ---
const fifthSlice: Array<[string, string]> = [
  ['src/app/(dashboard)/dashboard/getting-started/page.tsx', 'websiteContent'],
  ['src/app/(dashboard)/dashboard/before-after/page.tsx', 'beforeAfterPair'],
  ['src/app/(dashboard)/dashboard/recurring/page.tsx', 'barber'],
]
for (const [file, model] of fifthSlice) {
  const source = readFileSync(join(root, file), 'utf8')
  ok(`${file} opens a tenant transaction`, source.includes('withTenant('))
  ok(`${file} reads ${model} inside it, not on the global client`, !readsOnGlobalClient(source, model))
}

const organizationResolver = readFileSync(join(root, 'src/lib/organization/resolve.ts'), 'utf8')
// The home business is the shop the authenticated account belongs to, read from the user row
// rather than from the request, and carried into the context the caller receives. The read moved
// inside the organization scope loader when the resolver was wired to the bootstrap function, so
// this pins the guarantee (read from the user row, returned with the scope, used in the context)
// instead of the statement's position in the file.
ok(
  'the organization resolver reads the authenticated home business from the user row',
  /user\.findUnique\(\{ where: \{ id: userId \}, select: \{ businessId: true \} \}\)/.test(organizationResolver)
    && /const homeBusinessId: string \| null = user\?\.businessId \?\? null/.test(organizationResolver),
)
ok(
  'the home business is returned with the scope and carried into the context',
  /return \{ visible, homeBusinessId \}/.test(organizationResolver)
    && /homeBusinessId,/.test(organizationResolver),
)

const organizationReportQuery = readFileSync(join(root, 'src/lib/organization/report-query.ts'), 'utf8')
ok(
  'organization report figures use both the resolved shop and organization context',
  organizationReportQuery.includes('withTenantAndOrganization(businessId, organizationId, read)')
    && organizationReportQuery.includes('assertTenantId(location.businessId)')
    && organizationReportQuery.includes('assertOrganizationId(location.organizationId)')
    && !/prisma\.[A-Za-z]+\./.test(organizationReportQuery),
)
ok(
  'organization location references are read within organization context',
  organizationReportQuery.includes('withOrganization(organizationScope')
    && organizationReportQuery.includes('where: { organizationId: organizationScope, businessId: { in: businessIds } }'),
)
const scheduledOrganizationReport = readFileSync(join(root, 'src/lib/organization/scheduled-report.ts'), 'utf8')
ok(
  'scheduled report work is organization-scoped after global due-item discovery',
  scheduledOrganizationReport.includes('const due = await prisma.organizationReportingConfiguration.findMany')
    && scheduledOrganizationReport.includes('withOrganization(config.organizationId')
    && scheduledOrganizationReport.includes('loadLocationRefs(config.organizationId'),
)
const utilisationSummary = readFileSync(join(root, 'src/components/analytics/UtilisationSummary.tsx'), 'utf8')
ok(
  'owner utilization reads use the validated shop transaction context',
  utilisationSummary.includes('assertTenantId(businessId)')
    && (utilisationSummary.match(/withTenant\(businessScope/g) ?? []).length === 3
    && !/prisma\.[A-Za-z]+\./.test(utilisationSummary),
)
const ecommercePage = readFileSync(join(root, 'src/app/(dashboard)/dashboard/ecommerce/page.tsx'), 'utf8')
ok(
  'the ecommerce product catalog read uses the authenticated shop context',
  ecommercePage.includes('withTenant(user.businessId')
    && !/prisma\.product\./.test(ecommercePage),
)
const marketingPage = readFileSync(join(root, 'src/app/(dashboard)/dashboard/marketing/page.tsx'), 'utf8')
ok(
  'marketing campaign, barber and service reads use the validated shop context',
  marketingPage.includes('assertTenantId(user.businessId)')
    && (marketingPage.match(/withTenant\(businessId/g) ?? []).length === 3
    && !/prisma\.[A-Za-z]+\./.test(marketingPage),
)

// --- the two boundaries, and what each one refuses ------------------------
// These run before any query, so they need no database: the point is that an
// unusable scope is refused in the application rather than becoming an empty result
// set from a policy that compared against NULL.

async function refuses(name: string, run: () => Promise<unknown>) {
  try {
    await run()
    failures.push(name)
  } catch (error) {
    if (error instanceof TenantContextError) passed++
    else failures.push(`${name} (threw ${(error as Error)?.name})`)
  }
}

async function scopeChecks() {
  await refuses('a scope with neither a shop nor an organization is refused', () =>
    withTenantScope({}, async () => 'unreachable'))
  await refuses('a scope with blank ids is refused', () =>
    withTenantScope({ businessId: '   ', organizationId: '  ' }, async () => 'unreachable'))
  await refuses('a malformed organization id is refused', () =>
    withOrganization('abc', async () => 'unreachable'))
  await refuses('a missing organization id is refused', () =>
    withOrganization(undefined, async () => 'unreachable'))
  await refuses('a dual scope with one malformed id is refused', () =>
    withTenantAndOrganization('cuid_shop_0001', 'bad', async () => 'unreachable'))

  ok('a valid organization id is accepted', assertOrganizationId('  cuid_org_0001  ') === 'cuid_org_0001')
}

scopeChecks().then(() => {
  if (failures.length > 0) {
    console.error(`\nTenant context: ${passed} passed, ${failures.length} failed`)
    for (const f of failures) console.error('  FAIL ' + f)
    process.exit(1)
  }
  console.log(`Tenant context: ${passed} passed, 0 failed`)
})
