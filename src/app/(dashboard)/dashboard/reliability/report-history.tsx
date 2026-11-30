'use client'

import { useState } from 'react'

type ReportHistoryEntry = {
  id: string
  generatedAt: Date
  overall: string
  templateVersion: string
  snapshot: unknown
}

type SnapshotSection = {
  title: string
  state: string
  verified: boolean
  headline: string
  detail: string
  action: string | null
  facts: Array<{ label: string; value: string }>
}

type PlannedUpdate = {
  name: string
  installed: string
  latest: string
  kind: string
  reason: string
}

type SnapshotUpdatePlan = { items: PlannedUpdate[]; rollback: string }

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function sectionsFrom(value: unknown): SnapshotSection[] {
  const root = record(value)
  if (!root || !Array.isArray(root.sections)) return []
  return root.sections.flatMap((entry) => {
    const section = record(entry)
    if (!section || typeof section.verified !== 'boolean') return []
    const facts = Array.isArray(section.facts)
      ? section.facts.flatMap((fact) => {
          const item = record(fact)
          return item && typeof item.label === 'string' && typeof item.value === 'string'
            ? [{ label: item.label, value: item.value }]
            : []
        })
      : []
    return [{
      title: text(section.title),
      state: text(section.state),
      verified: section.verified,
      headline: text(section.headline),
      detail: text(section.detail),
      action: typeof section.action === 'string' ? section.action : null,
      facts,
    }]
  })
}

function updatesFrom(value: unknown): SnapshotUpdatePlan | null {
  const root = record(value)
  const plan = record(root?.updates)
  if (!plan || plan.requiresApproval !== true || plan.autoDeploy !== false || typeof plan.rollback !== 'string') return null
  const candidates = [...(Array.isArray(plan.batch) ? plan.batch : []), ...(Array.isArray(plan.deferred) ? plan.deferred : [])]
  const items = candidates.flatMap((candidate) => {
    const item = record(candidate)
    if (!item || typeof item.name !== 'string' || typeof item.installed !== 'string' || typeof item.latest !== 'string' || typeof item.reason !== 'string' || typeof item.kind !== 'string') return []
    return [{ name: item.name, installed: item.installed, latest: item.latest, kind: item.kind, reason: item.reason }]
  })
  return { items, rollback: plan.rollback }
}

export function ReportHistory({ reports }: { reports: ReportHistoryEntry[] | null }) {
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [messages, setMessages] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)

  async function requestReview(reportId: string, packageName: string, key: string) {
    setBusyKey(key)
    setError(null)
    try {
      const response = await fetch('/api/dashboard/reliability/proposals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshotId: reportId, packageName }),
      })
      const body = await response.json().catch(() => null) as { message?: string; error?: string } | null
      if (!response.ok || !body?.message) {
        setError(body?.error ?? 'The review request could not be saved.')
        return
      }
      setMessages((current) => ({ ...current, [key]: body.message! }))
    } catch {
      setError('The review request could not be saved. Check your connection and try again.')
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <section aria-labelledby="maintenance-report-history" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
      <h2 id="maintenance-report-history" className="text-lg font-semibold text-foreground">Scheduled report history</h2>
      <p className="mt-1 text-sm text-muted-foreground">Saved reports keep the result from the time they ran. A report that could not be saved is not shown as complete.</p>
      {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
      {reports === null ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">Report history is unavailable right now.</p>
      ) : reports.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No scheduled reports have been saved yet.</p>
      ) : (
        <ol className="mt-4 space-y-3">
          {reports.map((report) => {
            const snapshot = record(report.snapshot)
            const sections = sectionsFrom(report.snapshot)
            const updatePlan = updatesFrom(report.snapshot)
            const headline = text(snapshot?.headline)
            const detail = text(snapshot?.detail)
            const stamp = report.generatedAt.toISOString()
            return (
              <li key={report.id} className="rounded-lg border border-border p-4">
                <details>
                  <summary className="cursor-pointer rounded-sm text-sm font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <span>{new Date(stamp).toLocaleString()}</span>
                    <span className="ml-2 rounded-full border border-border px-2 py-0.5 text-xs font-medium">{report.overall.replaceAll('-', ' ')}</span>
                    <span className="ml-2 text-xs font-normal text-muted-foreground">Template {report.templateVersion}</span>
                  </summary>
                  <div className="mt-3 space-y-3 text-sm">
                    {headline && <p className="font-medium text-foreground">{headline}</p>}
                    {detail && <p className="text-muted-foreground">{detail}</p>}
                    {sections.map((section, index) => (
                      <article key={`${section.title}-${index}`} className="border-t border-border pt-3">
                        <h3 className="font-semibold text-foreground">{section.title || 'Report section'} — {section.state.replaceAll('-', ' ')}{section.verified ? '' : ' (not verified)'}</h3>
                        {section.headline && <p className="mt-1 text-foreground">{section.headline}</p>}
                        {section.detail && <p className="mt-1 text-muted-foreground">{section.detail}</p>}
                        {section.facts.length > 0 && <dl className="mt-2 grid gap-1 sm:grid-cols-2">{section.facts.map((fact) => <div key={`${fact.label}-${fact.value}`}><dt className="inline font-medium">{fact.label}: </dt><dd className="inline text-muted-foreground">{fact.value}</dd></div>)}</dl>}
                        {section.action && <p className="mt-2 text-muted-foreground">Next step: {section.action}</p>}
                      </article>
                    ))}
                    {sections.length === 0 && <p className="text-muted-foreground">The saved report details could not be read.</p>}
                    {updatePlan && (
                      <section aria-label="Request dependency update review" className="border-t border-border pt-3">
                        <h3 className="font-semibold text-foreground">Request a dependency update review</h3>
                        <p className="mt-1 text-muted-foreground">This records a proposal for independent review only. Nothing is installed, merged, or deployed.</p>
                        {updatePlan.items.length === 0 ? (
                          <p className="mt-2 text-muted-foreground">This report has no classified dependency updates to propose.</p>
                        ) : (
                          <ul className="mt-3 space-y-3">
                            {updatePlan.items.map((update) => {
                              const key = `${report.id}:${update.name}`
                              return (
                                <li key={key} className="flex flex-col gap-2 rounded-md border border-border p-3 sm:flex-row sm:items-center sm:justify-between">
                                  <div className="min-w-0">
                                    <p className="break-words font-medium text-foreground">{update.name}: {update.installed} to {update.latest}</p>
                                    <p className="mt-1 text-muted-foreground">{update.kind.replaceAll('-', ' ')} · {update.reason}</p>
                                    {messages[key] && <p role="status" className="mt-1 text-xs text-foreground">{messages[key]}</p>}
                                  </div>
                                  <button
                                    type="button"
                                    aria-label={`Request review for ${update.name} update`}
                                    disabled={busyKey !== null || Boolean(messages[key])}
                                    onClick={() => void requestReview(report.id, update.name, key)}
                                    className="min-h-11 shrink-0 rounded-md border border-border px-4 py-2 text-sm font-semibold text-foreground disabled:cursor-not-allowed disabled:opacity-60"
                                  >
                                    {busyKey === key ? 'Saving…' : messages[key] ? 'Review requested' : 'Request review'}
                                  </button>
                                </li>
                              )
                            })}
                          </ul>
                        )}
                      </section>
                    )}
                  </div>
                </details>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}
