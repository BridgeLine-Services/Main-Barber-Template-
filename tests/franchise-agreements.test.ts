import nodeAssert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  agreementStatusAt,
  agreementTransition,
  canAccessAgreementDocument,
  parseAgreementDate,
  validateAgreementInput,
} from '../src/lib/organization/franchise-agreements'
import { can, type OrgRole } from '../src/lib/organization/capabilities'
import type { OrgContext } from '../src/lib/organization/resolve'

let passed = 0
const failures: string[] = []
function ok(condition: boolean, name: string) {
  if (condition) passed += 1
  else failures.push(name)
}
function equal(actual: unknown, expected: unknown, name: string) {
  try { nodeAssert.deepEqual(actual, expected); passed += 1 } catch { failures.push(name) }
}

const context = (role: OrgRole, locationBusinessIds = ['business-0001'], organizationId = 'organization-01'): OrgContext => ({
  organizationId,
  organizationName: 'Example Organization',
  membershipId: 'membership-001',
  role,
  regions: [],
  allRegions: true,
  locationBusinessIds,
  homeBusinessId: locationBusinessIds[0] ?? null,
})

console.log('\n--- agreement date and field validation ---')
equal(parseAgreementDate('2026-12-01')?.toISOString(), '2026-12-01T00:00:00.000Z', 'parses a valid calendar date')
equal(parseAgreementDate('2026-02-30'), null, 'rejects impossible calendar dates')
equal(parseAgreementDate('2026-1-01'), null, 'rejects non-canonical dates')
const valid = validateAgreementInput({ agreementNumber: 'FA-2026-01', title: 'Northside Franchise', agreementType: 'Franchise', effectiveDate: '2026-12-01', expirationDate: '2028-12-01', renewalDate: '2028-06-01' })
ok(valid.ok, 'accepts a valid agreement period')
ok(!validateAgreementInput({ agreementNumber: 'x', title: 'A', agreementType: 'T', effectiveDate: '2026-12-01' }).ok, 'rejects too-short required fields')
ok(!validateAgreementInput({ agreementNumber: 'FA-2', title: 'A valid title', agreementType: 'Franchise', effectiveDate: '2026-12-01', expirationDate: '2026-12-01' }).ok, 'expiration must be after effective date')
ok(!validateAgreementInput({ agreementNumber: 'FA-2', title: 'A valid title', agreementType: 'Franchise', effectiveDate: '2026-12-01', expirationDate: '2027-12-01', renewalDate: '2028-01-01' }).ok, 'renewal date cannot follow expiration')

console.log('\n--- lifecycle transitions and scoped permissions ---')
equal(agreementTransition(context('ORGANIZATION_OWNER'), 'business-0001', 'DRAFT', 'submit'), { allowed: true, status: 'PENDING_APPROVAL' }, 'draft can be submitted by an authorized organization owner')
equal(agreementTransition(context('CORPORATE_ADMIN'), 'business-0001', 'PENDING_APPROVAL', 'approve'), { allowed: true, status: 'APPROVED' }, 'corporate admin can approve an assigned location agreement')
equal(agreementTransition(context('FRANCHISE_OWNER'), 'business-0001', 'PENDING_APPROVAL', 'approve').allowed, false, 'franchise owners cannot approve their own agreements')
equal(agreementTransition(context('ORGANIZATION_OWNER'), 'business-0001', 'TERMINATED', 'activate').allowed, false, 'terminated agreement cannot be activated')
equal(agreementTransition(context('ORGANIZATION_OWNER', ['business-0002']), 'business-0001', 'ACTIVE', 'terminate').allowed, false, 'a user cannot act on a location outside their assignments')
ok(can('FRANCHISE_OWNER', 'franchise.agreement.read'), 'franchise owners may read agreements in their locations')
ok(!can('FRANCHISE_OWNER', 'franchise.agreement.approve'), 'franchise owners do not receive approval authority')
ok(!can('CORPORATE_ADMIN', 'reporting.customer.read'), 'agreement access does not grant individual customer access')

console.log('\n--- document access is organization- and location-scoped ---')
ok(canAccessAgreementDocument(context('FRANCHISE_OWNER'), { organizationId: 'organization-01', businessId: 'business-0001' }), 'authorized franchise owner can request their own location document')
ok(!canAccessAgreementDocument(context('FRANCHISE_OWNER'), { organizationId: 'organization-01', businessId: 'business-0002' }), 'franchise owner cannot request another location document')
ok(!canAccessAgreementDocument(context('FRANCHISE_OWNER', ['business-0001'], 'organization-02'), { organizationId: 'organization-01', businessId: 'business-0001' }), 'membership in another organization does not grant document access')

console.log('\n--- expiry is derived without silently changing stored records ---')
equal(agreementStatusAt('ACTIVE', new Date('2027-03-01T00:00:00.000Z'), new Date('2026-12-01T00:00:00.000Z')), 'EXPIRING', 'marks a contract expiring within 90 days')
equal(agreementStatusAt('ACTIVE', new Date('2026-11-30T00:00:00.000Z'), new Date('2026-12-01T00:00:00.000Z')), 'EXPIRED', 'marks a past expiration date as expired')
equal(agreementStatusAt('TERMINATED', new Date('2028-01-01T00:00:00.000Z'), new Date('2026-12-01T00:00:00.000Z')), 'TERMINATED', 'termination is never overridden by date-derived status')

console.log('\n--- secure document metadata never exposes a public URL field ---')
const schema = readFileSync('prisma/schema.prisma', 'utf8')
const documentModel = schema.match(/model FranchiseAgreementDocument \{([\s\S]*?)\n\}/)?.[1] ?? ''
ok(/storageKey\s+String\s+@unique/.test(documentModel), 'documents store a private storage key')
ok(!/publicUrl|downloadUrl|url\s+String/i.test(documentModel), 'document metadata stores no public or permanent URL')
ok(/@@unique\(\[organizationId, agreementId, versionNumber\]\)|@@unique\(\[agreementId, versionNumber\]\)/.test(schema), 'agreement versions have a database-enforced unique number')

console.log(`\nFranchise agreements: ${passed} passed, ${failures.length} failed`)
for (const failure of failures) console.error(`FAIL ${failure}`)
if (failures.length) process.exitCode = 1
