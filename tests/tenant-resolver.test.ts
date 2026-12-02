/**
 * Public tenant resolution, wired to the RLS-safe resolver (Part 5).
 *
 * The resolver function was already verified against a database. What this checks is the
 * integration: that `src/lib/tenant.ts` identifies the shop through it when a deployment asks
 * for that mode, that it reads the rest of the row only after establishing that tenant's
 * context, and that every routing path it had before still exists.
 *
 * These are structural assertions on the source, plus the routing table as a pure decision.
 * The database half runs in tests/rls-enforcement.test.ts, where a real restricted role calls
 * the resolver with policies in force.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const source = readFileSync(join(root, 'src/lib/tenant.ts'), 'utf8')

let passed = 0
const failures: string[] = []
function ok(name: string, condition: boolean) {
  if (condition) passed += 1
  else failures.push(name)
}

console.log('--- the resolver is used, and used safely ---')
ok('function mode is opt-in through TENANT_RESOLVER', /process\.env\.TENANT_RESOLVER/.test(source))
ok('the default stays the direct read every deployment uses today', /return 'prisma'/.test(source))
ok('an unknown value resolves no tenant instead of guessing', /'invalid'/.test(source) && /if \(\(publicResolverMode\(\) as string\) === 'invalid'\) return null/.test(source))
ok('the slug is passed as a bound parameter, never interpolated', /app_public_business\(\$\{slug\}\)/.test(source))
ok('the resolver returns only an id, so no private row is exposed through it', /SELECT id FROM app_public_business/.test(source))
ok('the full row is read under the tenant context the resolver established', /withTenant\(id, \(tx\) => tx\.business\.findUnique/.test(source))
ok('a configured business id is read under its own context too', /withTenant\(businessId, \(tx\) => tx\.business\.findUnique/.test(source))
ok('the resolver never accepts a business id from the request', !/searchParams\.get\('businessId'\)/.test(source) && !/cookies\(\).*businessId/.test(source))

console.log('--- every routing path still exists ---')
ok('multi mode requires a hostname and matches its slug', /configuredMode === 'multi'[\s\S]*?if \(!hostname\) return null[\s\S]*?return bySlug\(hostname\)/.test(source))
ok('single mode binds to SINGLE_BUSINESS_ID and fails closed without it', /configuredMode === 'single'[\s\S]*?if \(!configuredBusinessId\) return null[\s\S]*?return byId\(configuredBusinessId\)/.test(source))
ok('zero-config still tries the hostname first', /if \(hostname\) \{\s*const byHost = await bySlug\(hostname\)/.test(source))
ok('zero-config still honours SINGLE_BUSINESS_ID next', /const configuredBusinessId = process\.env\.SINGLE_BUSINESS_ID\?\.trim\(\)\s*if \(configuredBusinessId\) \{\s*return byId\(configuredBusinessId\)/.test(source))
ok('the sole-business fallback is preserved for deployments without RLS', /businessCount === 1/.test(source))
ok('the sole-business fallback is refused in resolver mode, where counting every shop is the forbidden read', /if \(resolver === 'function'\) return null/.test(source))
ok('an invalid TENANT_MODE still fails closed', /configuredMode !== 'single' && configuredMode !== 'multi'\) return null/.test(source))

console.log('--- the other entry points still resolve the same way ---')
ok('the authenticated tenant comes from the session, not the URL', /getAuthenticatedBusinessId[\s\S]*?session\?\.user\.businessId/.test(source))
ok('the configured business id still throws a clear error when missing', /SINGLE_BUSINESS_ID is not configured or does not match a business/.test(source))
ok('a deactivated shop is still detected', /isPublicBusinessDeactivated[\s\S]*?deactivatedAt/.test(source))

console.log('--- organization bootstrap uses the narrow function, then its own context ---')
const resolveSource = readFileSync(join(root, 'src/lib/organization/resolve.ts'), 'utf8')
ok('the bootstrap lookup is the staged function, not a table scan', /app_organization_memberships\(\$\{userId\}\)/.test(resolveSource))
ok('the user id is bound, never interpolated', !/app_organization_memberships\('\$\{/.test(resolveSource))
ok('the full membership row is read inside its organization transaction', /withOrganization\(organizationId, \(tx\) => tx\.organizationMember\.findFirst/.test(resolveSource))
ok('the location scope is read under the organization boundary', /withOrganization\(active\.organizationId, loadScope\)/.test(resolveSource))
ok('the direct path is kept for deployments without RLS', /: await loadScope\(prisma\)/.test(resolveSource))
ok('an empty bootstrap answer is a no-membership, not a crash', /organizationIds\.length === 0[\s\S]*?'no-membership'/.test(resolveSource))
ok('a suspended membership is still distinguished', /reason: 'suspended'/.test(resolveSource))

if (failures.length > 0) {
  console.error(`\nTenant resolver: ${passed} passed, ${failures.length} failed`)
  for (const failure of failures) console.error('  FAIL ' + failure)
  process.exit(1)
}
console.log(`Tenant resolver: ${passed} passed, 0 failed`)
