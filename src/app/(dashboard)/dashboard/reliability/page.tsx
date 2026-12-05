export const dynamic = 'force-dynamic'

import { redirect } from 'next/navigation'
import { requireOwner } from '@/lib/auth-helpers'
import { buildReadinessReport } from '@/lib/health'
import { buildMaintenanceReport } from '@/lib/platform-reliability/dependency-monitor'
import { compatibilityReport, supportedFlag } from '@/lib/platform-reliability/compatibility'
import { manifestVersions, withLiveVersions } from '@/lib/platform-reliability/installed-versions'
import { readLivePostgresMajor } from '@/lib/platform-reliability/live-database-version'
import { checkLiveAdvisories } from '@/lib/platform-reliability/live-advisories'
import { checkLiveUpdates } from '@/lib/platform-reliability/live-updates'
import { buildUpdatePlan } from '@/lib/platform-reliability/update-plan'
import { LiveDependencyUpdates, RuntimeCompatibilitySection, SecurityAdvisorySection } from './live-sections'
import { TEMPLATE_VERSION, describeTemplateVersion, nodeIsSufficient } from '@/lib/template-version'
import { historyAvailability, summariseHistory, describeRecord } from '@/lib/platform-reliability/maintenance-history'
import type { MaintenanceReviewDetails } from '@/lib/platform-reliability/maintenance-history'
import { withTenant } from '@/lib/tenant-context'
import { listMaintenanceHistory } from '@/lib/platform-reliability/maintenance-history-store'
import { listMaintenanceReportSnapshots } from '@/lib/platform-reliability/report-snapshot-store'
import { ReportHistory } from './report-history'
import { MaintenanceApprovals } from './maintenance-approvals'
import {
  buildReliabilitySections,
  summariseSections,
  type ReliabilitySection,
  type SectionState,
} from '@/lib/platform-reliability/reliability-sections'
import { readFileSync } from 'node:fs'
import { prisma } from '@/lib/prisma'
import { evaluateRecovery, type BackupEvidence, type RestoreEvidence } from '@/lib/platform-reliability/recovery-verification'
import { approvalsAnswer, backupAnswer, overallAnswer, recoveryAnswer, toneBadge, type OwnerAnswer } from '@/lib/platform-reliability/owner-recovery'

/**
 * The Reliability Center: six plain answers for an owner.
 *
 * Everything here comes from the existing health, status, backup and dependency
 * systems. Owners may record a review request or decision, but nothing on this page
 * changes shop operations, customer records, production settings, or deployments. A
 * section only reads "healthy" when a check actually ran and passed.
 */

const TONE: Record<SectionState, { label: string; className: string }> = {
  healthy: { label: 'HEALTHY', className: 'text-emerald-400' },
  'needs-attention': { label: 'ATTENTION NEEDED', className: 'text-amber-400' },
  'action-required': { label: 'APPROVAL REQUIRED', className: 'text-red-400' },
  'not-configured': { label: 'COULD NOT VERIFY', className: 'text-muted-foreground' },
  'unable-to-verify': { label: 'COULD NOT VERIFY', className: 'text-muted-foreground' },
}

// Versions are read from the installed manifest, not typed in by hand, so the report
// can never describe a version the shop is not running.
function installedComponents() {
  try {
    const pkg = JSON.parse(readFileSync(`${process.cwd()}/package.json`, 'utf8')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    const lock = JSON.parse(readFileSync(`${process.cwd()}/package-lock.json`, 'utf8')) as {
      packages?: Record<string, { version?: string }>
    }
    const all = { ...pkg.dependencies, ...pkg.devDependencies }
      const wanted = ['next', 'react', 'typescript', '@prisma/client', 'prisma']
      return [
        { name: 'node', installed: process.version, supported: supportedFlag('node', process.version) },
        ...wanted
          .filter((name) => typeof all[name] === 'string')
          .map((name) => {
            const installedVersion = String(lock.packages?.[`node_modules/${name}`]?.version ?? all[name]).replace(/^[^\d]*/, '')
            return {
              name,
              installed: installedVersion,
              supported: supportedFlag(name === '@prisma/client' ? 'prisma' : name, installedVersion),
            }
          }),
      ]

  } catch {
    return []
  }
}

export default async function ReliabilityPage() {
  const auth = await requireOwner()
  if (!auth.success) redirect('/login')

  // The repair record table is part of the schema, but a copy that has not run the
  // migration yet must still render. A failed read means "could not read", not "empty".
  const history = await listMaintenanceHistory(auth.user.businessId, 20).catch(() => null)
  const reportHistory = await listMaintenanceReportSnapshots(20).catch(() => null)
  const historyState = historyAvailability({ tableReady: history !== null })

  const readiness = await buildReadinessReport().catch(() => null)
  const maintenance =
    installedComponents().length > 0
      ? buildMaintenanceReport({
          components: installedComponents(),
          audit: null,
          checkedAt: new Date().toISOString(),
        })
      : null
  const [advisoryCheck, updateCheck, postgresVersion] = await Promise.all([
    checkLiveAdvisories(),
    checkLiveUpdates(),
    readLivePostgresMajor(),
  ])
  const compatibility = compatibilityReport(withLiveVersions(manifestVersions(), { postgres: postgresVersion }))
  const advisoryPackages = new Set(advisoryCheck.advisories.map((advisory) => advisory.dependency))
  const updatePlan = updateCheck.verified
    ? buildUpdatePlan(
        updateCheck.dependencies.map((dependency) => ({ ...dependency, hasAdvisory: advisoryPackages.has(dependency.name) })),
        updateCheck.checkedAt,
      )
    : null

  // Backups and restore drills are platform records, not shop records: they are read here
  // and shown to the owner, never written. A failed read stays a failed read.
  const recovery = await (async () => {
    try {
      const [backupRows, drillRows] = await Promise.all([
        prisma.backupRun.findMany({
          where: { kind: 'database', status: 'succeeded' },
          orderBy: { startedAt: 'desc' },
          take: 20,
          select: { id: true, startedAt: true, sizeBytes: true, verifiedAt: true },
        }),
        prisma.restoreDrill.findMany({
          orderBy: { startedAt: 'desc' },
          take: 10,
          select: {
            id: true, backupId: true, startedAt: true, completedAt: true,
            tablesRestored: true, rowsCompared: true, rowCountsMatched: true, status: true, detail: true,
          },
        }),
      ])
      const backups: BackupEvidence[] = backupRows.map((row) => ({
        id: row.id,
        createdAt: row.startedAt.toISOString(),
        sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
        checksumVerifiedAt: row.verifiedAt?.toISOString() ?? null,
      }))
      const restores: RestoreEvidence[] = drillRows.map((row) => ({
        id: row.id,
        backupId: row.backupId ?? '',
        startedAt: row.startedAt.toISOString(),
        completedAt: row.completedAt?.toISOString() ?? null,
        tablesRestored: row.tablesRestored,
        rowsCompared: row.rowsCompared,
        rowCountsMatched: row.rowCountsMatched,
        errors: row.status === 'succeeded' ? [] : [row.detail ?? 'The drill did not succeed.'],
      }))
      return evaluateRecovery(backups, restores, new Date())
    } catch {
      return null
    }
  })()

  // Owner decisions are limited to this shop's proposals; platform-wide actions remain
  // outside the shop-owner approval surface.
  const pendingApprovalActions = await prisma.maintenanceAction.findMany({
    where: { businessId: auth.user.businessId, approvalState: 'proposed' },
    orderBy: { createdAt: 'desc' },
    take: 50,
    select: {
      id: true,
      actionKey: true,
      repairClass: true,
      component: true,
      previousValue: true,
      proposedValue: true,
      requestedById: true,
      requiresSecondApproval: true,
      reviewDetails: true,
      createdAt: true,
    },
  }).catch(() => null)
  const pendingApprovals = pendingApprovalActions?.length ?? null

  // What happened after approval is read separately, so the page can never show an approval as a
  // repair. A failed read stays null and is reported as "could not read", not as "nothing ran".
  const repairExecution = await (async () => {
    try {
      const rows = await withTenant(auth.user.businessId, (tx) => tx.maintenanceAction.findMany({
        where: { businessId: auth.user.businessId, approvalState: 'approved' },
        orderBy: { approvedAt: 'desc' },
        take: 50,
        select: {
          id: true,
          actionKey: true,
          component: true,
          executionState: true,
          result: true,
          rollbackRef: true,
          testsPassed: true,
          approvedAt: true,
          startedAt: true,
          completedAt: true,
        },
      }))
      const count = (state: string) => rows.filter((row) => row.executionState === state).length
      return {
        running: count('running'),
        prepared: count('succeeded'),
        failed: count('failed') + count('rolled-back'),
        unavailable: count('unavailable'),
        items: rows.slice(0, 10).map((row) => {
          const text = `${row.result ?? ''} ${row.rollbackRef ?? ''}`
          const pullRequestUrl = text.match(/(?:Pull request:\s*)?(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+)/)?.[1] ?? null
          const result = row.result?.replace(/(?:^|\s)Pull request: https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/, '').trim() || null
          return {
            id: row.id,
            actionKey: row.actionKey,
            component: row.component,
            executionState: row.executionState,
            result,
            pullRequestUrl,
            testsPassed: row.testsPassed,
            approvedAt: row.approvedAt?.toISOString() ?? null,
            startedAt: row.startedAt?.toISOString() ?? null,
            completedAt: row.completedAt?.toISOString() ?? null,
          }
        }),
      }
    } catch {
      return null
    }
  })()

  const sections = buildReliabilitySections({
    readiness,
    maintenance,
    backupAgeHours: readiness?.backupAgeHours ?? null,
    securityFindings: null,
    pendingApprovals,
    repairExecution,
    now: new Date(),
  })

  const backupView = backupAnswer(readiness?.backupAgeHours ?? null)
  const recoveryView = recoveryAnswer(recovery)
  const approvalsView = approvalsAnswer(pendingApprovals)
  const overall = overallAnswer([backupView, recoveryView, approvalsView])

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <p className="text-sm font-medium uppercase tracking-wider text-[var(--dash-brand)]">Reliability</p>
        <h1 className="mt-2 text-3xl font-bold text-foreground">Is my shop okay?</h1>
        <p className="mt-2 text-muted-foreground">{summariseSections(sections)}</p>
        <p className="mt-2 text-sm font-medium text-foreground">
          <span className="mr-2 rounded-full border border-border px-2 py-0.5 text-[11px] font-normal text-muted-foreground">
            {toneBadge(overall.tone)}
          </span>
          {overall.headline}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Review requests and decisions are recorded here. Nothing here changes your website, bookings, customer records, production settings, or deployments.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {sections.map((section) => (
          <SectionCard key={section.id} section={section} />
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <AnswerCard id="backups" title="Your data is backed up" answer={backupView} />
        <AnswerCard id="restore" title="A backup has been restored in a test" answer={recoveryView} />
        <AnswerCard id="decisions" title="Waiting for your decision" answer={approvalsView} />
      </div>

      <MaintenanceApprovals actions={pendingApprovalActions?.map((action) => ({
        ...action,
        reviewDetails: action.reviewDetails as MaintenanceReviewDetails | null,
        createdAt: action.createdAt.toISOString(),
      })) ?? null} />

      <RepairExecutionProgress items={repairExecution?.items ?? null} />

      <LiveDependencyUpdates updateCheck={updateCheck} updatePlan={updatePlan} />

      <RuntimeCompatibilitySection report={compatibility} checkedAt={new Date().toISOString()} />

      <SecurityAdvisorySection check={advisoryCheck} />

      {readiness && readiness.checks.length > 0 && (
        <section aria-labelledby="checks" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
          <h2 id="checks" className="text-lg font-semibold text-foreground">What each check found</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {readiness.checks.map((check) => (
              <li key={check.name} className="flex flex-col gap-0.5">
                <span className="font-medium text-foreground">{check.name}</span>
                <span className="text-muted-foreground">{check.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {maintenance && maintenance.findings.length > 0 && (
        <section aria-labelledby="versions" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
          <h2 id="versions" className="text-lg font-semibold text-foreground">Software versions and support</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Every line below was checked against the source named next to it, on the date shown. Where a source
            could not be read, we say so instead of assuming the version is fine.
          </p>
          <ul className="mt-3 space-y-4">
            {maintenance.findings.map((finding) => (
              <li key={finding.id} className="border-t border-border pt-3 first:border-t-0 first:pt-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground">{finding.headline}</span>
                  <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
                    {STATE_LABEL[finding.state]}
                  </span>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">{finding.impact}</p>
                <p className="mt-1 text-sm text-foreground/90">{finding.action}</p>
                {finding.support && (
                  <dl className="mt-2 grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
                    <div>
                      <dt className="inline font-medium text-foreground">Installed: </dt>
                      <dd className="inline">{finding.support.installed}</dd>
                    </div>
                    <div>
                      <dt className="inline font-medium text-foreground">Recommended: </dt>
                      <dd className="inline">{finding.support.recommended ?? 'Could not check this information.'}</dd>
                    </div>
                    <div>
                      <dt className="inline font-medium text-foreground">Support: </dt>
                      <dd className="inline">{SUPPORT_LABEL[finding.support.status]}</dd>
                    </div>
                    <div>
                      <dt className="inline font-medium text-foreground">Checked: </dt>
                      <dd className="inline">{finding.support.checkedAt.slice(0, 10)}</dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="inline font-medium text-foreground">Source: </dt>
                      <dd className="inline">
                        <a
                          href={finding.support.sourceUrl}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="underline underline-offset-2"
                        >
                          {finding.support.source}
                        </a>
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="inline font-medium text-foreground">Security: </dt>
                      <dd className="inline">{finding.support.security}</dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="inline font-medium text-foreground">What a change would touch: </dt>
                      <dd className="inline">{finding.support.compatibility}</dd>
                    </div>
                  </dl>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <ReportHistory reports={reportHistory} />

      <section aria-labelledby="repair-history" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
        <h2 id="repair-history" className="text-lg font-semibold text-foreground">Repairs and their history</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {history === null ? 'We could not read the repair record just now.' : summariseHistory(history).sentence}
        </p>
        {history !== null && history.length > 0 && (
          <ul className="mt-3 space-y-1 text-sm text-foreground">
            {history.map((entry) => (
              <li key={entry.id} className="flex gap-2">
                <span aria-hidden="true" className="text-muted-foreground">•</span>
                <span>{describeRecord(entry)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-sm text-muted-foreground">{historyState.reason}</p>
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-foreground">
            What a repair record will show
          </summary>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-muted-foreground">
            <li>What was found, and when.</li>
            <li>What was recommended, and whether it could be done safely on its own.</li>
            <li>Who approved it, when approval was needed.</li>
            <li>What changed, whether the checks passed, and whether it was undone.</li>
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            It will never record a password, a key or any secret value, and it will never record a customer&apos;s
            personal details.
          </p>
        </details>
      </section>

      <section aria-labelledby="version" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
        <h2 id="version" className="text-lg font-semibold text-foreground">Which version is this?</h2>
        <p className="mt-1 text-sm text-foreground">{describeTemplateVersion()}</p>
        <dl className="mt-2 grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
          <div>
            <dt className="inline font-medium text-foreground">Runtime: </dt>
            <dd className="inline">
              Node.js {process.version} —{' '}
              {nodeIsSufficient(process.version) === true
                ? 'newer than this version needs.'
                : nodeIsSufficient(process.version) === false
                  ? `this version needs Node.js ${TEMPLATE_VERSION.requiredNodeMajor} or newer.`
                  : 'we could not read the version, so we cannot say.'}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-foreground">Database migrations in this version: </dt>
            <dd className="inline">{TEMPLATE_VERSION.schemaMigrationCount}</dd>
          </div>
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">
          To see whether a newer template release exists, run the update check in your own copy. It only reports what
          changed; it never applies anything, and it never touches your bookings, records or settings.
        </p>
      </section>

      <section aria-labelledby="help" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
        <h2 id="help" className="text-lg font-semibold text-foreground">If something needs a person</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Updates, database work, sign-in changes, payment changes and permission changes are never made
          automatically. They need a decision first, and your shop keeps taking bookings while that is sorted out.
        </p>
      </section>
    </div>
  )
}

const STATE_LABEL: Record<string, string> = {
  'action-required': 'APPROVAL REQUIRED',
  'needs-attention': 'ATTENTION NEEDED',
  healthy: 'HEALTHY',
  'not-configured': 'COULD NOT VERIFY',
}

const SUPPORT_LABEL: Record<string, string> = {
  supported: 'Still supported',
  unsupported: 'No longer supported',
  unknown: 'Could not check this information.',
}

function executionStatusLabel(item: {
  executionState: string
  testsPassed: boolean | null
  pullRequestUrl: string | null
}): string {
  if (item.executionState === 'running') return 'Repair in progress; checks are not verified yet'
  if (item.executionState === 'succeeded') {
    if (item.testsPassed !== true) return 'Prepared; test results could not be verified'
    return item.pullRequestUrl ? 'Tests passed; review required' : 'Tests passed; review link unavailable'
  }
  if (item.executionState === 'rolled-back') return 'Checks failed; the change was rolled back'
  if (item.executionState === 'failed') return item.testsPassed === false ? 'Checks failed' : 'Repair could not be completed'
  if (item.executionState === 'unavailable') return 'Repair could not start; setup is unavailable'
  return 'Approved; repair not started'
}

function RepairExecutionProgress({
  items,
}: {
  items: Array<{
    id: string
    actionKey: string
    component: string
    executionState: string
    result: string | null
    pullRequestUrl: string | null
    testsPassed: boolean | null
    approvedAt: string | null
    startedAt: string | null
    completedAt: string | null
  }> | null
}) {
  return (
    <section aria-labelledby="repair-execution" className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
      <h2 id="repair-execution" className="text-lg font-semibold text-foreground">What happened after approval</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Approval and execution are separate. A prepared repair is not merged or deployed automatically.
      </p>
      {items === null ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">We could not read the repair progress just now.</p>
      ) : items.length === 0 ? (
        <p role="status" className="mt-3 text-sm text-muted-foreground">No approved repairs have started.</p>
      ) : (
        <ul className="mt-4 flex flex-col gap-3">
          {items.map((item) => (
            <li key={item.id} className="rounded-lg border border-border p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-semibold text-foreground">
                  {item.component}: {item.actionKey.replaceAll('-', ' ')}
                </h3>
                <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                  {executionStatusLabel(item)}
                </span>
              </div>
              {item.result && <p className="mt-2 text-sm text-muted-foreground">{item.result}</p>}
              <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="font-medium text-foreground">Checks</dt>
                  <dd className="mt-1 text-muted-foreground">
                    {item.testsPassed === true ? 'Passed' : item.testsPassed === false ? 'Failed' : 'Not verified'}
                  </dd>
                </div>
                {item.approvedAt && (
                  <div>
                    <dt className="font-medium text-foreground">Approved</dt>
                    <dd className="mt-1 text-muted-foreground">{new Date(item.approvedAt).toLocaleString()}</dd>
                  </div>
                )}
                {item.startedAt && (
                  <div>
                    <dt className="font-medium text-foreground">Started</dt>
                    <dd className="mt-1 text-muted-foreground">{new Date(item.startedAt).toLocaleString()}</dd>
                  </div>
                )}
                {item.completedAt && (
                  <div>
                    <dt className="font-medium text-foreground">Finished</dt>
                    <dd className="mt-1 text-muted-foreground">{new Date(item.completedAt).toLocaleString()}</dd>
                  </div>
                )}
              </dl>
              {item.pullRequestUrl && (
                <a
                  href={item.pullRequestUrl}
                  target="_blank"
                  rel="noreferrer noopener"
                  className="mt-3 inline-block min-h-11 rounded-md border border-border px-4 py-2 text-sm font-semibold text-foreground underline underline-offset-2"
                >
                  Review pull request
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function reliabilityImpact(section: ReliabilitySection) {
  switch (section.id) {
    case 'health':
      return {
        website: section.state === 'unable-to-verify' ? 'We could not check the site just now.' : 'A check found a problem that may affect the site.',
        bookings: section.state === 'unable-to-verify' ? 'We cannot confirm booking availability.' : 'Bookings may be affected; review the failed checks below.',
        specialist: 'Ask your operator to review the failed checks; nothing is repaired automatically.',
      }
    case 'security':
      return {
        website: section.state === 'unable-to-verify' ? 'The scan did not report back.' : 'A software weakness was reported; this is not evidence of a break-in.',
        bookings: 'No booking outage is established by this scan.',
        specialist: 'A technical security review is needed before changing software.',
      }
    case 'software':
      return {
        website: section.state === 'unable-to-verify' ? 'The version check did not run.' : 'An update may be available; it has not been applied.',
        bookings: 'No immediate booking impact is established by this version check.',
        specialist: 'Ask your operator to review compatibility and the required tests before an update.',
      }
    case 'backups':
      return {
        website: 'The website can keep running; this check is about recovery if records are lost.',
        bookings: 'Bookings are not stopped by this backup status.',
        specialist: 'Ask the operator to verify storage and restore evidence; a stale or missing copy needs technical attention.',
      }
    case 'maintenance':
      return {
        website: 'Proposed work has not been applied automatically.',
        bookings: 'Existing booking behavior is unchanged while approval is pending.',
        specialist: 'The operator should explain the repair and its risks before approval.',
      }
    case 'cost':
      return {
        website: 'This is an estimate policy, not a health check.',
        bookings: 'This section does not change booking availability.',
        specialist: 'Approve specialist work only after reviewing its written estimate.',
      }
  }
}

function SectionCard({ section }: { section: ReliabilitySection }) {
  const tone = TONE[section.state]
  const impact = reliabilityImpact(section)
  const label = section.state === 'action-required' && ['health', 'backups'].includes(section.id)
    ? 'SPECIALIST REQUIRED'
    : section.id === 'security' && section.state === 'needs-attention'
      ? 'APPROVAL REQUIRED'
      : section.id === 'software' && section.state === 'needs-attention'
        ? 'UPDATE AVAILABLE'
        : section.id === 'maintenance' && section.headline.includes('waiting for a yes')
          ? 'APPROVAL REQUIRED'
          : tone.label
  return (
    <section aria-labelledby={`section-${section.id}`} className="rounded-xl border border-border bg-[var(--dash-surface)] p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={`section-${section.id}`} className="text-base font-semibold text-foreground">{section.title}</h2>
        <span className={`text-xs font-medium ${tone.className}`}>{label}</span>
      </div>
      <p className="mt-2 text-sm font-medium text-foreground">{section.headline}</p>
      <p className="mt-1 text-sm text-muted-foreground">{section.detail}</p>
      {section.state !== 'healthy' && <dl className="mt-3 grid gap-1 text-xs text-muted-foreground">
        <div><dt className="inline font-medium text-foreground">Website effect: </dt><dd className="inline">{impact.website}</dd></div>
        <div><dt className="inline font-medium text-foreground">Bookings: </dt><dd className="inline">{impact.bookings}</dd></div>
        <div><dt className="inline font-medium text-foreground">Specialist help: </dt><dd className="inline">{impact.specialist}</dd></div>
      </dl>}
      {section.action && <p className="mt-2 text-xs text-muted-foreground">What to do: {section.action}</p>}
    </section>
  )
}

/** One plain answer, with its badge, its explanation and the next step. */
function AnswerCard({ id, title, answer }: { id: string; title: string; answer: OwnerAnswer }) {
  const toneClass =
    answer.tone === 'fine'
      ? 'text-emerald-400'
      : answer.tone === 'attention'
        ? 'text-amber-400'
        : answer.tone === 'action'
          ? 'text-red-400'
          : 'text-muted-foreground'
  return (
    <section aria-labelledby={`answer-${id}`} className="rounded-xl border border-border bg-[var(--dash-surface)] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`answer-${id}`} className="text-sm font-semibold text-foreground">{title}</h2>
        <span className={`text-[11px] font-medium ${toneClass}`}>{answer.badge}</span>
      </div>
      <p className="mt-2 text-sm font-medium text-foreground">{answer.headline}</p>
      <p className="mt-1 text-sm text-muted-foreground">{answer.detail}</p>
      {answer.next && (
        <p className="mt-2 text-sm text-foreground/90">
          <span className="font-medium">What to do: </span>
          {answer.next}
        </p>
      )}
    </section>
  )
}
