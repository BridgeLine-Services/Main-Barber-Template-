import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { buildDependencyUpdateProposal } from '../src/lib/platform-reliability/dependency-proposals'
import { sanitiseReviewDetails } from '../src/lib/platform-reliability/maintenance-history'

const proposalRoute = readFileSync('src/app/api/dashboard/reliability/proposals/route.ts', 'utf8')
const approvalRoute = readFileSync('src/app/api/dashboard/reliability/approvals/[id]/route.ts', 'utf8')
const approvalUi = readFileSync('src/app/(dashboard)/dashboard/reliability/maintenance-approvals.tsx', 'utf8')

test('dependency proposal details are complete, tied to a saved report, and never executable', () => {
  const proposal = buildDependencyUpdateProposal({
    reportKey: '2026-11-30T12:30',
    reportGeneratedAt: '2026-11-30T12:30:00.000Z',
    requestedBy: 'user-owner-1',
    rollback: 'Revert the branch and restore the lockfile.',
    requestedAt: '2026-11-30T12:31:00.000Z',
    update: {
      name: 'next',
      installed: '16.4.0',
      latest: '16.4.1',
      kind: 'patch',
      breaking: false,
      runtime: true,
      reason: 'A newer release in the same major version is available.',
      tests: ['npm run typecheck', 'npm run test:ci'],
    },
  })

  assert.equal(proposal.repairClass, 'approval')
  assert.equal(proposal.approvalState, 'proposed')
  assert.equal(proposal.executionState, 'not-started')
  assert.equal(proposal.requestedBy, 'user-owner-1')
  assert.equal(proposal.previousValue, '16.4.0')
  assert.equal(proposal.proposedValue, '16.4.1')
  assert.match(proposal.actionKey, /^dependency-update-/)
  assert.equal(proposal.reviewDetails?.reportKey, '2026-11-30T12:30')
  assert.deepEqual(proposal.reviewDetails?.filesAffected, ['package.json', 'package-lock.json'])
  assert.deepEqual(proposal.reviewDetails?.tests, ['npm run typecheck', 'npm run test:ci'])
  assert.equal(proposal.reviewDetails?.productionConfiguration, false)
  assert.equal(proposal.reviewDetails?.databaseStructure, false)
  assert.equal(proposal.reviewDetails?.customerData, false)
  assert.equal(proposal.reviewDetails?.rollbackAvailable, true)
})

test('free-text review details are redacted before persistence', () => {
  const details = sanitiseReviewDetails({
    reportKey: 'report-1',
    reportGeneratedAt: '2026-11-30T12:30:00.000Z',
    detected: 'A dependency was checked.',
    recommendation: 'Use example-secret-shape-0123456789abcdef for deployment.',
    filesAffected: ['package.json'],
    productionConfiguration: false,
    databaseStructure: false,
    customerData: false,
    tests: ['npm run typecheck'],
    backupRequired: false,
    independentApprovals: 1,
    specialistRequired: false,
    rollbackAvailable: true,
    rollback: 'Revert the lockfile.',
  })
  assert.equal(details.recommendation, '[removed]')
})

test('proposal requests are derived from authorized saved reports, not browser-provided update details', () => {
  assert.match(proposalRoute, /requireOwner\(\)/)
  assert.match(proposalRoute, /auth\.user\.businessId/)
  assert.match(proposalRoute, /maintenanceReportSnapshot\.findUnique/)
  assert.match(proposalRoute, /candidate\.name === parsed\.data\.packageName/)
  assert.match(proposalRoute, /saveMaintenanceRecord\(businessId, record, tx\)/)
  assert.match(proposalRoute, /isolationLevel: 'Serializable'/)
  assert.doesNotMatch(proposalRoute, /exec\(|spawn\(|shell/i)
})

test('approval refuses incomplete or specialist-only proposals and the UI shows every safety dimension', () => {
  assert.match(approvalRoute, /!action\.reviewDetails/)
  assert.match(approvalRoute, /repairClass === 'manual'/)
  for (const field of ['detected', 'recommendation', 'filesAffected', 'productionConfiguration', 'databaseStructure', 'customerData', 'tests', 'backupRequired', 'independentApprovals', 'specialistRequired', 'rollbackAvailable', 'rollback']) {
    assert.ok(approvalUi.includes(`reviewDetails.${field}`), `approval UI shows ${field}`)
  }
})
