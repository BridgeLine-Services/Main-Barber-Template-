/**
 * Database-operation inventory for everything that is not an API route.
 *
 * `scripts/tenant-inventory.ts` reads `src/app/api/**\/route.ts`. That covered 218 routes and
 * missed the layer where most of the actual database work happens: services in `src/lib`,
 * server components under `src/app`, and the scripts and workers that touch the database
 * directly. This reads those, so a query added in a service is visible to review instead of
 * hiding behind an authorising handler.
 *
 * What it answers, per file: how many database operations it performs, which models it names,
 * and whether the file shows evidence of a tenant boundary. The evidence is the same shape the
 * route inventory uses: a tenant key inside a where clause, a tenant key on a write, an
 * ownership comparison, or a transaction client. A file that takes `businessId` or a
 * transaction client as a parameter counts as contextual, because the caller supplies the
 * boundary.
 *
 * What it cannot do: prove a query is safe. A file can mention `businessId` and still build the
 * wrong filter. It is a review queue that cannot silently grow, which is why `--check` fails on
 * a file with global database access and no recorded justification.
 *
 * Usage:
 *   npm run tenant:operations            # regenerate docs/TENANT-OPERATIONS.md
 *   npm run tenant:operations -- --json  # machine-readable
 *   npm run tenant:operations -- --check # exit 1 when an operation has no boundary and no reason
 */
import { readdirSync, readFileSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = process.cwd()
const OUT = resolve(ROOT, 'docs/TENANT-OPERATIONS.md')

/** Files scanned: everything that is not an API route (routes have their own inventory). */
const SOURCE_ROOTS = ['src', 'scripts']

const OPERATION = /\b(?:prisma|tx|client)\s*\.\s*(\w+)\s*\.\s*(findMany|findFirst|findUnique|findUniqueOrThrow|findFirstOrThrow|count|aggregate|groupBy|create|createMany|update|updateMany|upsert|delete|deleteMany)\b/g
const RAW_SQL = /\$(?:queryRaw|executeRaw|queryRawUnsafe|executeRawUnsafe)\b/g
const WHERE_TENANT = /where:\s*\{[^}]*\b(?:businessId|organizationId)\b|\bwhere\w*\s*(?::\s*[\w.<>, ]+)?\s*=\s*\{[^}]*\b(?:businessId|organizationId)\b/
const WRITE_TENANT = /data:\s*\{[^}]*\b(?:businessId|organizationId)\b/
const TRANSACTION_CLIENT = /\btx\s*\.\s*\w+\s*\./
const TENANT_PARAMETER = /(?:businessId|organizationId)\s*:\s*(?:string|\s*string\s*\|)|tx\s*:\s*Prisma\.TransactionClient/

/**
 * Files that use the global client on purpose. Each entry is a security decision, not a
 * convenience: a new entry is a review, and the reason has to hold up on its own.
 */
export const REVIEWED_GLOBAL: Record<string, string> = {
  'src/lib/notification-worker.ts': 'platform delivery worker: claims pending rows by compare-and-set across shops, because a worker that only saw one shop would leave every other shop undelivered. No user input reaches it, and every claim is bounded and idempotent.',
  'src/lib/two-factor-enrollment.ts': 'self-service: every query is keyed by the signed-in account id, so the row a person can reach is their own.',
  'src/lib/session-registry.ts': 'self-service: sessions are listed and revoked by the signed-in account id.',
  'src/lib/organization/invitation-delivery.ts': 'internal delivery of an invitation already created by an authorized org administrator; the organization comes from the invitation row itself, never from a request body.',
  'src/lib/platform-reliability/report-snapshot-store.ts': 'platform maintenance snapshots keyed by a report key, with no shop or customer rows.',
  'src/lib/platform-reliability/live-database-version.ts': 'reads the server version only; no tenant table is touched.',
  'src/lib/health.ts': 'health and readiness probes count platform-level rows; they return no shop data.',
  'src/app/(customer)/appointment/[confirmationNumber]/page.tsx': 'public appointment lookup by the random confirmation number the customer was given; the number is the credential and the page renders only that appointment.',
  'src/app/(customer)/portal/page.tsx': 'customer portal, resolved from the portal session cookie rather than from a URL parameter.',
  'src/app/(dashboard)/dashboard/factory-launch/page.tsx': 'reads the signed-in account to decide whether onboarding is finished; the business is taken from that account.',
  'src/app/(dashboard)/dashboard/factory-status/page.tsx': 'same: the signed-in account is the only input.',
  'src/app/(dashboard)/dashboard/setup/page.tsx': 'same: the signed-in account is the only input.',
  'src/app/login/page.tsx': 'reads the account being signed in; nothing else.',
  'src/app/platform/page.tsx': 'platform owner screen, behind requirePlatformOwner.',
  'scripts/rls-reconcile.ts': 'database catalog inspection for the reconciliation report; it reads pg_catalog, never tenant rows.',
  'scripts/rls-status.ts': 'database catalog inspection; no tenant rows.',
  'scripts/apply-rls.ts': 'applies the staged policy file to an explicitly named disposable or staging database.',
  'scripts/env-doctor.ts': 'reads the environment, not the database contents.',
  'scripts/client-preflight.ts': 'deployment preflight: counts rows to warn about a reused database; it reports no customer data.',
  'scripts/client-setup.ts': 'one-off client provisioning, run by an operator against the target deployment.',
  'scripts/reset-first-owner.ts': 'operator recovery script; it is destructive by design and documented as such.',
  'scripts/seed-featured-module-qa.ts': 'seeds synthetic QA data in a demo or test deployment.',
  'scripts/check-review-request-state.mjs': 'read-only diagnostic that reports review-request state for an operator.',
  'scripts/backup-offsite.ts': 'backup watchdog: reads the newest verified backup run so a scheduler that stopped is noticed. Backup metadata is platform-level and contains no shop or customer rows.',
  'src/lib/platform-reliability/restore-drill-evidence.ts': 'records the outcome of a restore drill. A drill is a platform operation about the database, not about any tenant.',
}

interface Operation {
  model: string
  kind: string
}

interface FileReport {
  path: string
  operations: Operation[]
  rawSql: number
  classification: 'scoped' | 'contextual' | 'reviewed-global' | 'unreviewed'
  reason: string | null
}

function walk(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, found)
    else if (/\.(ts|tsx|mjs)$/.test(entry)) found.push(full)
  }
  return found
}

export function classifySource(path: string, body: string): FileReport {
  const operations: Operation[] = []
  for (const match of body.matchAll(OPERATION)) {
    operations.push({ model: match[1], kind: match[2] })
  }
  const rawSql = [...body.matchAll(RAW_SQL)].length
  const total = operations.length + rawSql

  let classification: FileReport['classification']
  if (WHERE_TENANT.test(body) || WRITE_TENANT.test(body)) classification = 'scoped'
  else if (TRANSACTION_CLIENT.test(body) || TENANT_PARAMETER.test(body)) classification = 'contextual'
  else if (REVIEWED_GLOBAL[path]) classification = 'reviewed-global'
  else classification = 'unreviewed'

  return { path, operations, rawSql, classification, reason: REVIEWED_GLOBAL[path] ?? null }
}

function main() {
  const files: string[] = []
  for (const root of SOURCE_ROOTS) {
    const absolute = resolve(ROOT, root)
    try {
      if (statSync(absolute).isDirectory()) walk(absolute, files)
    } catch {
      // A repository without a scripts directory is still worth scanning.
    }
  }

  const reports: FileReport[] = []
  for (const file of files) {
    const path = relative(ROOT, file).replace(/\\/g, '/')
    if (path.startsWith('src/app/api/')) continue // the route inventory owns those
    if (path === 'scripts/tenant-operations.ts' || path === 'scripts/tenant-inventory.ts') continue
    const body = readFileSync(file, 'utf8')
    const report = classifySource(path, body)
    if (report.operations.length + report.rawSql === 0) continue
    reports.push(report)
  }

  reports.sort((a, b) => a.path.localeCompare(b.path))

  const byClass = (name: FileReport['classification']) => reports.filter((r) => r.classification === name)
  const unreviewed = byClass('unreviewed')
  const totalOperations = reports.reduce((sum, r) => sum + r.operations.length + r.rawSql, 0)

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({
      files: reports.length,
      operations: totalOperations,
      scoped: byClass('scoped').length,
      contextual: byClass('contextual').length,
      reviewedGlobal: byClass('reviewed-global').length,
      unreviewed: unreviewed.map((r) => r.path),
      reports: reports.map((r) => ({
        path: r.path,
        operations: r.operations.length,
        rawSql: r.rawSql,
        models: [...new Set(r.operations.map((o) => o.model))].sort(),
        classification: r.classification,
        reason: r.reason,
      })),
    }, null, 2))
    if (process.argv.includes('--check') && unreviewed.length > 0) process.exit(1)
    return
  }

  const lines: string[] = []
  lines.push('# Database operations outside the API routes')
  lines.push('')
  lines.push('Generated by `npm run tenant:operations`. Do not edit by hand.')
  lines.push('')
  lines.push('The route inventory covers `src/app/api`. This covers the layer beneath it: services in')
  lines.push('`src/lib`, server components under `src/app`, and the scripts and workers that reach the')
  lines.push('database directly. A handler can authorize a request correctly and still call a service')
  lines.push('that queries without a tenant boundary, so the service is what this file reviews.')
  lines.push('')
  lines.push('**What it is.** A static reading: how many database operations each file performs, which')
  lines.push('models it names, and what evidence of a tenant boundary it carries.')
  lines.push('')
  lines.push('**What it is not.** Proof. A file can mention `businessId` and build the wrong filter.')
  lines.push('Behavioural coverage lives in `tests/tenant-isolation.test.ts`,')
  lines.push('`tests/organization-isolation.test.ts` and `tests/rls-enforcement.test.ts`.')
  lines.push('')
  lines.push('## Summary')
  lines.push('')
  lines.push('| Measure | Count |')
  lines.push('| --- | --- |')
  lines.push(`| Files performing database operations | ${reports.length} |`)
  lines.push(`| Operations (Prisma calls and raw SQL) | ${totalOperations} |`)
  lines.push(`| Scoped: a tenant key appears in a where clause or a write | ${byClass('scoped').length} |`)
  lines.push(`| Contextual: takes a tenant id or a transaction client from its caller | ${byClass('contextual').length} |`)
  lines.push(`| Global by review, with a recorded justification | ${byClass('reviewed-global').length} |`)
  lines.push(`| Unreviewed | ${unreviewed.length} |`)
  lines.push('')
  if (unreviewed.length > 0) {
    lines.push('## Unreviewed files')
    lines.push('')
    lines.push('These use the global client and show no tenant boundary. Either give them one, or add')
    lines.push('them to `REVIEWED_GLOBAL` in `scripts/tenant-operations.ts` with a reason that holds up.')
    lines.push('')
    for (const report of unreviewed) lines.push(`- \`${report.path}\` (${report.operations.length + report.rawSql} operations)`)
    lines.push('')
  }
  lines.push('## Every file')
  lines.push('')
  lines.push('| File | Operations | Raw SQL | Models | Boundary |')
  lines.push('| --- | --- | --- | --- | --- |')
  for (const report of reports) {
    const models = [...new Set(report.operations.map((o) => o.model))].sort()
    const shown = models.length > 4 ? `${models.slice(0, 4).join(', ')}, +${models.length - 4}` : models.join(', ')
    const boundary = report.classification === 'reviewed-global' ? 'global (reviewed)' : report.classification
    lines.push(`| \`${report.path}\` | ${report.operations.length} | ${report.rawSql} | ${shown || '—'} | ${boundary} |`)
  }
  lines.push('')
  lines.push('## Global access, and why each one is allowed')
  lines.push('')
  lines.push('Every entry below reads across shops or accounts on purpose. The reason is the security')
  lines.push('argument: if it stopped being true, the entry has to come out.')
  lines.push('')
  for (const report of byClass('reviewed-global')) {
    lines.push(`- \`${report.path}\`: ${report.reason}`)
  }
  lines.push('')

  mkdirSync(resolve(OUT, '..'), { recursive: true })
  writeFileSync(OUT, lines.join('\n'), 'utf8')
  console.log('Wrote docs/TENANT-OPERATIONS.md')
  console.log(`  files: ${reports.length}`)
  console.log(`  operations: ${totalOperations}`)
  console.log(`  scoped: ${byClass('scoped').length}`)
  console.log(`  contextual: ${byClass('contextual').length}`)
  console.log(`  global (reviewed): ${byClass('reviewed-global').length}`)
  console.log(`  unreviewed: ${unreviewed.length}`)

  if (process.argv.includes('--check') && unreviewed.length > 0) {
    console.error('\nUnreviewed database access:')
    for (const report of unreviewed) console.error(`  ${report.path}`)
    process.exit(1)
  }
}

if (process.argv[1]?.includes('tenant-operations')) main()
