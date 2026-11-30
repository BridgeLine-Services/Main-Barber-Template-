import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { can } from '../src/lib/organization/capabilities'
import { franchisePeriodVerdict, parseFranchiseTransferDate } from '../src/lib/organization/franchise-ownership'

const service = readFileSync('src/lib/organization/franchise-ownership.ts', 'utf8')
const transferRoute = readFileSync('src/app/api/dashboard/organization/franchises/[businessId]/transfer/route.ts', 'utf8')
const assignmentManager = readFileSync('src/components/organization/AssignmentsManager.tsx', 'utf8')
const invitationService = readFileSync('src/lib/organization/invitations.ts', 'utf8')

test('franchise ownership is limited to the organization owner and corporate admin capabilities', () => {
  assert.equal(can('ORGANIZATION_OWNER', 'franchise.manage'), true)
  assert.equal(can('CORPORATE_ADMIN', 'franchise.manage'), true)
  assert.equal(can('REGIONAL_MANAGER', 'franchise.manage'), false)
  assert.equal(can('FRANCHISE_OWNER', 'franchise.manage'), false)
})

test('franchise assignment dates reject invalid and reversed periods', () => {
  assert.equal(franchisePeriodVerdict('not-a-date').ok, false)
  assert.equal(franchisePeriodVerdict('2026-12-10T00:00:00.000Z', '2026-12-09T00:00:00.000Z').ok, false)
  assert.equal(franchisePeriodVerdict('2026-12-10T00:00:00.000Z', '2026-12-11T00:00:00.000Z').ok, true)
})

test('transfer dates accept today and future dates but reject past or impossible dates', () => {
  const now = new Date('2026-11-30T15:00:00.000Z')
  assert.equal(parseFranchiseTransferDate('2026-11-30', now)?.toISOString(), '2026-11-30T00:00:00.000Z')
  assert.equal(parseFranchiseTransferDate('2026-12-01', now)?.toISOString(), '2026-12-01T00:00:00.000Z')
  assert.equal(parseFranchiseTransferDate('2026-11-29', now), null)
  assert.equal(parseFranchiseTransferDate('2026-02-30', now), null)
  assert.equal(parseFranchiseTransferDate('2026-11-30T00:00:00.000Z', now), null)
})

test('ownership transfer is confirmed, scoped, serializable, and preserves the prior assignment', () => {
  assert.match(transferRoute, /confirmed:\s*z\.literal\(true\)/)
  assert.match(service, /context\.locationBusinessIds\.includes\(businessId\)/)
  assert.match(service, /isolationLevel:\s*'Serializable'/)
  assert.match(service, /effectiveTo:\s*transferAt/)
  assert.match(service, /previousAssignmentId:\s*current\.id/)
  assert.match(service, /organizationId:\s*context\.organizationId/)
  assert.match(assignmentManager, /effectiveFrom: transferDate/)
  assert.match(assignmentManager, /min=\{new Date\(\)\.toISOString\(\)\.slice\(0, 10\)\}/)
})

test('only active franchise owners may be assigned and overlapping ownership is refused', () => {
  assert.match(service, /role:\s*'FRANCHISE_OWNER',\s*status:\s*'ACTIVE'/)
  assert.match(service, /FRANCHISE_OWNER_OVERLAP/)
  assert.match(service, /Another franchise owner is assigned to this location during those dates/)
})

test('corporate admins can invite franchise owners but not change general membership roles', () => {
  assert.match(invitationService, /input\.role === 'FRANCHISE_OWNER'[\s\S]*can\(context\.role, 'franchise\.manage'\)/)
  assert.match(invitationService, /canManageMembers\(context\)/)
})
