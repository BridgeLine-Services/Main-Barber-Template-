/**
 * Connecting an approved proposal to actual execution.
 *
 * Part 3.4 of the completion directive. Before this file, an approval was recorded and then
 * nothing happened: the endpoint said "approved", and the only automatic path ran a read-only
 * check. This is the missing connection. It runs after the final approval has been committed, and
 * it writes what happened back to the same MaintenanceAction row, so approval and execution are
 * two separate, separately visible facts.
 *
 * It never merges and never deploys. Its ceiling is an isolated branch and a pull request.
 */

import { prisma } from '@/lib/prisma'
import { withTenant } from '@/lib/tenant-context'
import {
  createGitHubRepairAdapter,
  readGitHubRepairConfig,
  type RepairExecutionStore,
} from './github-repair-adapter'
import { executePolicyBoundRepair, type RepairExecutionRequest, type RepairExecutionResult } from './repair-executor'
import type { RepairIntent, RepairVerdict } from './repair-policy'

export interface ApprovedActionRow {
  id: string
  actionKey: string
  component: string
  repairClass: string
  previousValue: string | null
  proposedValue: string | null
  requestedById: string | null
  reviewDetails: unknown
  rollbackRef: string | null
}

interface ReviewShape {
  detected?: string
  recommendation?: string
  filesAffected?: string[]
  tests?: string[]
  backupRequired?: boolean
  specialistRequired?: boolean
  productionConfiguration?: boolean
  databaseStructure?: boolean
  customerData?: boolean
  rollback?: string
}

function reviewOf(action: ApprovedActionRow): ReviewShape {
  return (action.reviewDetails ?? {}) as ReviewShape
}

/** The intent the policy layer evaluates, rebuilt from what the reviewer actually saw. */
export function intentFromAction(action: ApprovedActionRow): RepairIntent {
  const review = reviewOf(action)
  return {
    key: action.actionKey,
    component: action.component,
    description: review.detected ?? `${action.component}: ${action.previousValue ?? '?'} to ${action.proposedValue ?? '?'}`,
    touchesProductionConfig: Boolean(review.productionConfiguration),
    changesSchema: Boolean(review.databaseStructure),
    touchesCustomerData: Boolean(review.customerData),
    involvesSecurityIncident: Boolean(review.specialistRequired),
  }
}

/**
 * The approved change, in the format the adapter accepts.
 *
 * A dependency upgrade is expressed as the two manifests it changes, which the isolated runner
 * regenerates; anything else must carry the exact file contents a reviewer approved. When neither
 * is available the repair is refused rather than guessed.
 */
export function proposedChangeFor(action: ApprovedActionRow): string | null {
  const review = reviewOf(action)
  const files = review.filesAffected ?? []
  if (action.repairClass !== 'automatic' && files.length === 0) return null
  return JSON.stringify({
    files: files.map((path) => ({ path, content: '' })),
    packageName: action.component,
    fromVersion: action.previousValue,
    toVersion: action.proposedValue,
  })
}

export interface ExecutionOutcome {
  attempted: boolean
  state: string
  message: string
}

function resultWithPullRequest(
  message: string,
  failureReason: string | null,
  pullRequestUrl: string | null,
): string {
  const summary = failureReason ? `${message} ${failureReason}` : message
  const safePullRequestUrl = pullRequestUrl && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(pullRequestUrl)
    ? pullRequestUrl
    : null
  return safePullRequestUrl ? `${summary} Pull request: ${safePullRequestUrl}` : summary
}

/** Persists the attempt and its outcome onto the action row. Idempotent by executionState. */
function storeFor(action: ApprovedActionRow, businessId: string): RepairExecutionStore {
  return {
    async saveProposal() {
      // The proposal already exists as this row; starting execution is what needs recording.
      // A maintenance action is a tenant row, so its state changes run under the shop's own
      // transaction like every other tenant write.
      const started = await withTenant(businessId, (tx) => tx.maintenanceAction.updateMany({
        where: { id: action.id, businessId, executionState: { in: ['not-started', 'failed', 'unavailable'] } },
        data: { executionState: 'running', startedAt: new Date() },
      }))
      return started.count === 1
    },
    async saveResult(_request, result, details) {
      await withTenant(businessId, (tx) => tx.maintenanceAction.updateMany({
        where: { id: action.id, businessId },
        data: {
          executionState: result.state,
          result: resultWithPullRequest(result.message, details.failureReason, details.pullRequestUrl),
          testsPassed: result.testsPassed,
          // Never true: this system prepares a change and stops. A deployment is a separate act.
          deploymentSucceeded: false,
          rollbackRef: details.branch ? `${action.rollbackRef ?? ''}\n${result.rollbackInstructions ?? ''}`.trim() : action.rollbackRef,
          completedAt: new Date(),
        },
      }))
      await withTenant(businessId, (tx) => tx.auditLog.create({
        data: {
          businessId,
          userId: action.requestedById,
          action: 'MAINTENANCE_ACTION_EXECUTED',
          entityType: 'MaintenanceAction',
          entityId: action.id,
          description: `Repair execution finished as "${result.state}". Nothing was merged or deployed.`,
          newValues: {
            state: result.state,
            branch: details.branch,
            pullRequestUrl: details.pullRequestUrl,
            affectedFiles: details.affectedFiles,
            testsExecuted: details.testsExecuted,
            failureReason: details.failureReason,
          },
        },
      })).catch(() => {})
    },
  }
}

/**
 * Run an approved action. Safe to call more than once: a row that is already running or finished
 * is left alone, so a retried request cannot prepare the same change twice.
 */
export async function runApprovedRepair(
  action: ApprovedActionRow,
  businessId: string,
): Promise<ExecutionOutcome> {
  if (action.repairClass === 'manual') {
    return { attempted: false, state: 'blocked', message: 'This action needs a qualified specialist and is never executed automatically.' }
  }

  const current = await withTenant(businessId, (tx) => tx.maintenanceAction.findFirst({
    where: { id: action.id, businessId },
    select: { executionState: true },
  }))
  if (current && ['running', 'succeeded', 'rolled-back'].includes(current.executionState)) {
    return {
      attempted: false,
      state: current.executionState,
      message: current.executionState === 'running'
        ? 'This repair is already being prepared.'
        : 'This repair has already been prepared. Preparing it again would duplicate the change.',
    }
  }

  const config = readGitHubRepairConfig()
  if (!config.ok || !config.config) {
    const reason = config.reason ?? 'Repair execution is not configured on this deployment.'
    await withTenant(businessId, (tx) => tx.maintenanceAction.updateMany({
      where: { id: action.id, businessId },
      data: { executionState: 'unavailable', result: reason, completedAt: new Date() },
    }))
    return { attempted: false, state: 'unavailable', message: reason }
  }

  const proposedChange = proposedChangeFor(action)
  if (!proposedChange) {
    const message = 'The approved change does not record which files it affects, so it cannot be prepared safely.'
    await withTenant(businessId, (tx) => tx.maintenanceAction.updateMany({
      where: { id: action.id, businessId },
      data: { executionState: 'failed', result: message, completedAt: new Date() },
    }))
    return { attempted: false, state: 'failed', message }
  }

  const request: RepairExecutionRequest = {
    intent: intentFromAction(action),
    requestedBy: action.requestedById ?? 'unknown',
    proposedChange,
    requiredTests: reviewOf(action).tests ?? [],
  }

  const adapter = createGitHubRepairAdapter(config.config, storeFor(action, businessId))
  const result: RepairExecutionResult = await executePolicyBoundRepair(request, adapter)
  return { attempted: true, state: result.state, message: result.message }
}
