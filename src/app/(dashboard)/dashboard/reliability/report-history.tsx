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

export function ReportHistory({ reports }: { reports: ReportHistoryEntry[] | null }) {
  return (
    <section aria-labelledby="maintenance-report-history" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
      <h2 id="maintenance-report-history" className="text-lg font-semibold text-foreground">Scheduled report history</h2>
      <p className="mt-1 text-sm text-muted-foreground">Saved reports keep the result from the time they ran. A report that could not be saved is not shown as complete.</p>
      {reports === null ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">Report history is unavailable right now.</p>
      ) : reports.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No scheduled reports have been saved yet.</p>
      ) : (
        <ol className="mt-4 space-y-3">
          {reports.map((report) => {
            const snapshot = record(report.snapshot)
            const sections = sectionsFrom(report.snapshot)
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
