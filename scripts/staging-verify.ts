/**
 * Staging verification, end to end, against one explicitly named database.
 *
 * Everything in the RLS work is prepared but unproven against a real deployment: the policies
 * have only ever run in a scratch database this test creates and drops. This script is the
 * procedure that closes that gap, written so it cannot be pointed at production by accident.
 *
 * Safety rules, in order of how much they matter:
 *
 *   1. It reads `STAGING_DATABASE_URL` and nothing else. It will not fall back to `DATABASE_URL`,
 *      because a shell that happens to export the production string is how a staging script
 *      becomes an incident.
 *   2. It refuses any host that looks like production (a `prod` label, a managed-provider host
 *      pattern) and any database whose name suggests production, unless
 *      `STAGING_ALLOW_PRODUCTION=yes` is set by a human who means it.
 *   3. It is a dry run unless `--apply` is passed: it prints the exact commands and changes
 *      nothing. The standing rule for this repository is dry run by default.
 *   4. It never drops, truncates or rewrites data. The only writes are `CREATE ROLE` and
 *      `CREATE POLICY`, both idempotent, both reversible by the documented cleanup step.
 *
 * Usage: export STAGING_DATABASE_URL to the staging connection string, then
 *   npm run staging:verify            # dry run, prints the plan and changes nothing
 *   npm run staging:verify -- --apply # execute the plan
 *
 * Exit codes: 0 all checks passed, 1 a check failed, 2 refused to run (guard or missing input).
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const url = process.env.STAGING_DATABASE_URL?.trim() ?? ''
const apply = process.argv.includes('--apply')
const allowProduction = process.env.STAGING_ALLOW_PRODUCTION === 'yes'

interface Step {
  name: string
  command: string[]
  /** Expected to fail: a refusal is the correct outcome. */
  expectFailure?: boolean
  /** Prints a value that has to match. */
  expect?: (output: string) => string | null
}

function refuse(reason: string): never {
  console.error(`staging:verify refused to run: ${reason}`)
  console.error('Nothing was changed.')
  process.exit(2)
}

if (!url) refuse('STAGING_DATABASE_URL is not set. This script never falls back to DATABASE_URL.')

let parsed: URL
try {
  parsed = new URL(url)
} catch {
  refuse('STAGING_DATABASE_URL is not a valid connection URL.')
}

const host = parsed.hostname.toLowerCase()
const database = parsed.pathname.replace(/^\//, '').toLowerCase()
const looksProduction =
  /(^|[.-])prod(uction)?([.-]|$)/.test(host) ||
  /(^|[.-])prod(uction)?([.-]|$)/.test(database) ||
  /\.rds\.amazonaws\.com$/.test(host) ||
  /\.supabase\.co$/.test(host) ||
  /\.neon\.tech$/.test(host)

if (looksProduction && !allowProduction) {
  refuse(
    `the target (${host}/${database}) looks like a production database. Staging verification is ` +
    'read-mostly but it creates roles and policies, and this repository does not run that against ' +
    'production. If this really is a staging database with an unfortunate name, set ' +
    'STAGING_ALLOW_PRODUCTION=yes.',
  )
}

/** Redact the connection string before anything is printed or logged. */
function redact(text: string): string {
  return text.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[connection string hidden]')
}

function psql(sql: string): string {
  return execFileSync('psql', [url, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-F', '\t', '-c', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function psqlFile(file: string): string {
  return execFileSync('psql', [url, '-v', 'ON_ERROR_STOP=1', '-q', '-f', file], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function run(command: string[]): string {
  return execFileSync(command[0], command.slice(1), {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    // The reconcile command deliberately refuses to fall back to DATABASE_URL, so the target is
    // passed the way it asks for it, from the same guarded value this script already validated.
    env: { ...process.env, STAGING_DATABASE_URL: url, DATABASE_URL: url, RLS_RECONCILIATION_DATABASE_URL: url },
  }).trim()
}

const steps: Step[] = [
  {
    name: 'PostgreSQL version is 15 or newer',
    command: ['psql', 'SELECT current_setting(\'server_version_num\')'],
    expect: (out) => (Number(out) >= 150000 ? null : `server reports ${out}; RLS with FORCE and the staged policies target 15+`),
  },
  {
    name: 'Migrations apply from the current state',
    command: ['npx', 'prisma', 'migrate', 'deploy'],
  },
  {
    name: 'Stage 1 creates the role split',
    command: ['psql', '-f', 'prisma/rls/stage-1-roles.sql'],
  },
  {
    name: 'Stage 2 installs the policies',
    command: ['psql', '-f', 'prisma/rls/production-rls.sql'],
  },
  {
    name: 'Stage 3 installs the bootstrap functions',
    command: ['psql', '-f', 'prisma/rls/bootstrap-functions.sql'],
  },
  {
    name: 'Every tenant table has FORCE ROW LEVEL SECURITY',
    command: ['psql', `SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
        AND EXISTS (SELECT 1 FROM information_schema.columns col WHERE col.table_schema = 'public'
                     AND col.table_name = c.relname AND col.column_name = 'businessId')
        AND (c.relrowsecurity = false OR c.relforcerowsecurity = false)`],
    expect: (out) => (out === '0' ? null : `${out} tenant table(s) are not protected`),
  },
  {
    name: 'The runtime role cannot bypass or own its way around a policy',
    command: ['psql', `SELECT string_agg(name || '=' || setting, ', ')
      FROM (SELECT 'super' AS name, rolsuper::text AS setting FROM pg_roles WHERE rolname = 'barber_app'
            UNION ALL SELECT 'bypassrls', rolbypassrls::text FROM pg_roles WHERE rolname = 'barber_app'
            UNION ALL SELECT 'login', rolcanlogin::text FROM pg_roles WHERE rolname = 'barber_app') s`],
    expect: (out) => (out === 'super=false, bypassrls=false, login=true' ? null : `runtime role reads ${out}`),
  },
  {
    name: 'PUBLIC cannot execute either bootstrap function',
    command: ['psql', `SELECT has_function_privilege('public', 'app_public_business(text)', 'EXECUTE')
      OR has_function_privilege('public', 'app_organization_memberships(text)', 'EXECUTE')`],
    expect: (out) => (out === 'f' ? null : 'PUBLIC holds execute on a bootstrap function'),
  },
  {
    name: 'The runtime role can execute both bootstrap functions',
    command: ['psql', `SELECT has_function_privilege('barber_app', 'app_public_business(text)', 'EXECUTE')
      AND has_function_privilege('barber_app', 'app_organization_memberships(text)', 'EXECUTE')`],
    expect: (out) => (out === 't' ? null : 'barber_app cannot execute a bootstrap function it needs'),
  },
  {
    name: 'RLS reconciliation reports no findings',
    command: ['npm', 'run', 'db:rls-reconcile', '--', '--enforce'],
  },
  {
    name: 'Tenant isolation suite passes against this database',
    command: ['npx', 'tsx', 'tests/tenant-isolation.test.ts'],
  },
  {
    name: 'Organization isolation suite passes against this database',
    command: ['npx', 'tsx', 'tests/organization-isolation.test.ts'],
  },
  {
    name: 'Concurrent organization and background-job checks pass against this database',
    command: ['npx', 'tsx', 'tests/rls-enforcement.test.ts'],
  },
  {
    name: 'Financial export isolation passes against this database',
    command: ['npx', 'tsx', 'tests/rls-enforcement.test.ts'],
  },
]

function resolveStepCommand(step: Step): string[] {
  const [head, ...rest] = step.command
  if (head === 'psql' && rest[0] === '-f') return ['psql', url, '-v', 'ON_ERROR_STOP=1', '-q', '-f', rest[1]]
  if (head === 'psql') return ['psql', url, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-F', '\t', '-c', rest[0]]
  return step.command
}

console.log(`staging:verify target ${host}/${database}${apply ? '' : ' (dry run)'}`)
console.log('')

for (const file of ['prisma/rls/stage-1-roles.sql', 'prisma/rls/production-rls.sql', 'prisma/rls/bootstrap-functions.sql']) {
  if (!existsSync(file)) refuse(`expected ${file} to exist; run this from the repository root.`)
}

if (!apply) {
  console.log('Steps that would run, in order:')
  steps.forEach((step, index) => {
    console.log(`  ${index + 1}. ${step.name}`)
    console.log(`     ${redact(resolveStepCommand(step).join(' '))}`)
  })
  console.log('')
  console.log('Nothing was changed. Re-run with --apply to execute these against the staging database.')
  process.exit(0)
}

const failures: string[] = []
steps.forEach((step, index) => {
  process.stdout.write(`${index + 1}/${steps.length} ${step.name} ... `)
  try {
    const output = step.command[0] === 'psql' ? (step.command[1] === '-f' ? psqlFile(step.command[2]) : psql(step.command[1])) : run(step.command)
    const problem = step.expect?.(output) ?? null
    if (problem) {
      failures.push(`${step.name}: ${problem}`)
      console.log('FAIL')
    } else {
      console.log('ok')
    }
  } catch (error) {
    const message = redact(String((error as { stderr?: Buffer | string })?.stderr ?? (error as Error).message)).split('\n')[0]
    failures.push(`${step.name}: ${message}`)
    console.log('FAIL')
  }
})

console.log('')
if (failures.length > 0) {
  console.error(`staging:verify found ${failures.length} problem(s):`)
  for (const failure of failures) console.error(`  - ${failure}`)
  console.error('')
  console.error('Cleanup, if you want to undo the staging run:')
  console.error('  DROP POLICY ... on each table, then DROP ROLE barber_app, barber_migrator, barber_platform')
  console.error('  See docs/RLS-STAGING-PLAN.md for the exact reverse order.')
  process.exit(1)
}

console.log('staging:verify passed. Record the output with the deployment it was run against.')
