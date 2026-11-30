'use client'

import { useState } from 'react'

type PendingAction = {
  id: string
  actionKey: string
  repairClass: string
  component: string
  previousValue: string | null
  proposedValue: string | null
  requestedById: string | null
  requiresSecondApproval: boolean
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
                {decisionResult ? (
                  <p role="status" className="mt-3 text-sm font-medium text-foreground">{decisionResult.message}</p>
                ) : (
                  <div className="mt-4 flex flex-wrap gap-3">
                    <button type="button" disabled={busyId !== null} onClick={() => void decide(action, 'approve')} className="min-h-11 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60">
                      {busyId === action.id ? 'Saving…' : 'Approve'}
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
