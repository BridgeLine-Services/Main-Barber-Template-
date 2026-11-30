import { createHash } from 'node:crypto'
import { classifyRepair } from './repair-policy'
import { createRecord, type MaintenanceRecord, type MaintenanceReviewDetails } from './maintenance-history'
import type { PlannedUpdate } from './update-plan'

export function buildDependencyUpdateProposal(input: {
  reportKey: string
  reportGeneratedAt: string
  update: PlannedUpdate
  requestedBy: string
  rollback: string
  requestedAt?: string
}): MaintenanceRecord {
  const repair = classifyRepair({
    key: 'dependency-upgrade',
    component: input.update.name,
    description: input.update.reason,
  })
  const digest = createHash('sha256')
    .update(`${input.reportKey}\u0000${input.update.name}`)
    .digest('hex')
    .slice(0, 24)
  const repairClass = repair.category === 'specialist' ? 'manual' : repair.category
  const reviewDetails: MaintenanceReviewDetails = {
    reportKey: input.reportKey,
    reportGeneratedAt: input.reportGeneratedAt,
    detected: `${input.update.name} ${input.update.installed} has a newer ${input.update.kind} release, ${input.update.latest}.`,
    recommendation: input.update.reason,
    filesAffected: ['package.json', 'package-lock.json'],
    productionConfiguration: false,
    databaseStructure: false,
    customerData: false,
    tests: input.update.tests,
    backupRequired: repair.requiresBackup,
    independentApprovals: repair.requiresSecondApprover ? 2 : 1,
    specialistRequired: repair.category === 'specialist',
    rollbackAvailable: true,
    rollback: input.rollback,
  }

  return createRecord({
    actionKey: `dependency-update-${digest}`,
    component: input.update.name,
    repairClass,
    previousValue: input.update.installed,
    proposedValue: input.update.latest,
    requestedBy: input.requestedBy,
    requiresSecondApproval: repair.requiresSecondApprover,
    reviewDetails,
    result: input.update.reason,
    rollbackRef: input.rollback,
    at: input.requestedAt,
  })
}
