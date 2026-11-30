'use client'

import { useState } from 'react'
import type { MaintenanceReviewDetails } from '@/lib/platform-reliability/maintenance-history'

type PendingAction = {
  id: string
  actionKey: string
  repairClass: string
  component: string
  previousValue: string | null
  proposedValue: string | null
  requestedById: string | null
  requiresSecondApproval: boolean
  reviewDetails: MaintenanceReviewDetails | null
  createdAt: string
}

type DecisionResult = { message: string; state: string }

export function MaintenanceApprovals({ actions }: { actions: PendingAction[] | null }) {
  const [decisions, setDecisions] = useState<Record<string, DecisionResult>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function decide(action: PendingAction, decision: 'approve' | 'reject') {
    setBusyId(action.id)
    setError(null)
    try {
      const response = await fetch(`/api/dashboard/reliability/approvals/${encodeURIComponent(action.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      })
      const body = await response.json().catch(() => null) as { error?: string; message?: string; state?: string } | null
      if (!response.ok || !body?.message || !body.state) {
        setError(body?.error ?? 'Your decision could not be saved. Nothing was changed.')
        return
      }
      setDecisions((current) => ({ ...current, [action.id]: { message: body.message!, state: body.state! } }))
    } catch {
      setError('Your decision could not be saved. Check your connection and try again.')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section aria-labelledby="maintenance-approvals" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
      <h2 id="maintenance-approvals" className="text-lg font-semibold text-foreground">Review proposed changes</h2>
      <p className="mt-1 text-sm text-muted-foreground">Approving records a decision only. It never runs a command, changes production, applies a database migration, or deploys anything.</p>
      {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
      {actions === null ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">Proposed changes could not be loaded.</p>
      ) : actions.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">There are no proposed changes waiting for a decision.</p>
      ) : (
        <ul className="mt-4 flex flex-col gap-4">
          {actions.map((action) => {
            const decisionResult = decisions[action.id]
            return (
              <li key={action.id} className="rounded-lg border border-border p-4">
                <h3 className="font-semibold text-foreground">{action.component}: {action.actionKey.replaceAll('-', ' ')}</h3>
                <p className="mt-1 text-sm text-muted-foreground">Requested {new Date(action.createdAt).toLocaleString()} · {action.repairClass.replaceAll('-', ' ')}</p>
                <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                  <div><dt className="font-medium text-foreground">Current setting or version</dt><dd className="mt-1 break-words text-muted-foreground">{action.previousValue ?? 'Not recorded'}</dd></div>
                  <div><dt className="font-medium text-foreground">Proposed change</dt><dd className="mt-1 break-words text-muted-foreground">{action.proposedValue ?? 'Not recorded'}</dd></div>
                  <div className="sm:col-span-2"><dt className="font-medium text-foreground">Approval needed</dt><dd className="mt-1 text-muted-foreground">{action.requiresSecondApproval ? 'Two different owners must approve.' : 'One owner must approve.'} The person who requested it cannot approve it.</dd></div>
                </dl>
                {action.reviewDetails ? (
                  <dl className="mt-4 grid gap-2 rounded-md border border-border p-3 text-sm sm:grid-cols-2">
                    <div className="sm:col-span-2"><dt className="font-medium text-foreground">What was detected</dt><dd className="mt-1 text-muted-foreground">{action.reviewDetails.detected}</dd></div>
                    <div className="sm:col-span-2"><dt className="font-medium text-foreground">Why it is recommended</dt><dd className="mt-1 text-muted-foreground">{action.reviewDetails.recommendation}</dd></div>
                    <div className="sm:col-span-2"><dt className="font-medium text-foreground">Files or settings affected</dt><dd className="mt-1 break-words text-muted-foreground">{action.reviewDetails.filesAffected.join(', ') || 'Not recorded'}</dd></div>
                    <div><dt className="font-medium text-foreground">Production configuration</dt><dd className="mt-1 text-muted-foreground">{action.reviewDetails.productionConfiguration ? 'Affected' : 'Not affected'}</dd></div>
                    <div><dt className="font-medium text-foreground">Database structure</dt><dd className="mt-1 text-muted-foreground">{action.reviewDetails.databaseStructure ? 'Affected' : 'Not affected'}</dd></div>
                    <div><dt className="font-medium text-foreground">Customer data</dt><dd className="mt-1 text-muted-foreground">{action.reviewDetails.customerData ? 'Affected' : 'Not affected'}</dd></div>
                    <div><dt className="font-medium text-foreground">Verified backup required</dt><dd className="mt-1 text-muted-foreground">{action.reviewDetails.backupRequired ? 'Yes' : 'No'}</dd></div>
                    <div><dt className="font-medium text-foreground">Independent approvals</dt><dd className="mt-1 text-muted-foreground">{action.reviewDetails.independentApprovals}</dd></div>
                    <div className="sm:col-span-2"><dt className="font-medium text-foreground">Tests required</dt><dd className="mt-1 break-words text-muted-foreground">{action.reviewDetails.tests.join(', ') || 'None recorded'}</dd></div>
                    <div><dt className="font-medium text-foreground">Specialist required</dt><dd className="mt-1 text-muted-foreground">{action.reviewDetails.specialistRequired ? 'Yes' : 'No'}</dd></div>
                    <div><dt className="font-medium text-foreground">Rollback available</dt><dd className="mt-1 text-muted-foreground">{action.reviewDetails.rollbackAvailable ? 'Yes' : 'No'}</dd></div>
                    <div className="sm:col-span-2"><dt className="font-medium text-foreground">Rollback plan</dt><dd className="mt-1 break-words text-muted-foreground">{action.reviewDetails.rollback}</dd></div>
                    <div className="sm:col-span-2"><dt className="font-medium text-foreground">Source report</dt><dd className="mt-1 text-muted-foreground">{new Date(action.reviewDetails.reportGeneratedAt).toLocaleString()}</dd></div>
                  </dl>
                ) : (
                  <p role="note" className="mt-3 text-sm text-amber-700">The review details are missing. This action cannot be approved until they are available; rejection is still allowed.</p>
                )}
                {decisionResult ? (
                  <p role="status" className="mt-3 text-sm font-medium text-foreground">{decisionResult.message}</p>
                ) : (
                  <div className="mt-4 flex flex-wrap gap-3">
                    <button type="button" disabled={busyId !== null || !action.reviewDetails || action.repairClass === 'manual'} onClick={() => void decide(action, 'approve')} className="min-h-11 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60">
                      {busyId === action.id ? 'Saving…' : action.repairClass === 'manual' ? 'Specialist required' : !action.reviewDetails ? 'Details required' : 'Approve'}
                    </button>
                    <button type="button" disabled={busyId !== null} onClick={() => void decide(action, 'reject')} className="min-h-11 rounded-md border border-border px-4 py-2 text-sm font-semibold text-foreground disabled:cursor-not-allowed disabled:opacity-60">
                      Reject
                    </button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
