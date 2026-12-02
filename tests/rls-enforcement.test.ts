/**
 * Proves that the RLS stage-2 policies actually enforce tenant isolation.
 *
 * Everything else in the RLS work is paperwork until this runs: a policy file
 * that has never been executed against a database is a wish. This test builds a
 * throwaway database from the schema of the source database, inserts its OWN
 * synthetic tenants, creates the stage-1 roles, applies
 * prisma/rls/production-rls.sql exactly as a deployment would, then connects as
 * the runtime role and tries to see and write another tenant's data.
 *
 * Two properties matter more than the assertions:
 *
 *   1. It never depends on whatever records happen to be in the database. Two
 *      synthetic tenants are created here, so the run is identical on a developer
 *      machine, a fresh CI service and a laptop with an empty database. No real
 *      customer or shop data is read, copied or reported.
 *   2. It never touches the source database. Only its schema is dumped; the
 *      scratch database is dropped in a finally block.
 *
 * Connection settings come from explicit test-only variables. `DATABASE_URL` is
 * deliberately NOT used as a fallback: pointing a test that creates and drops
 * databases at whatever a shell happens to export is how a development machine
 * loses its data.
 *
 *   RLS_TEST_HOST            default 127.0.0.1
 *   RLS_TEST_PORT            default 5432
 *   RLS_TEST_ADMIN_USER      default postgres
 *   RLS_TEST_ADMIN_PASSWORD  default (none: peer/trust auth)
 *   RLS_TEST_APP_USER        default barber_app  (created by stage 1)
 *   RLS_TEST_APP_PASSWORD    default (generated per run)
 *   RLS_TEST_SOURCE_DB       default barber      (schema source, never modified)
 *   RLS_TEST_PROBE_DB        default barber_rls_probe (a unique suffix is added)
 *   RLS_TEST_REQUIRED        'true' makes a missing prerequisite a FAILURE
 *
 * Usage:
 *   npx tsx tests/rls-enforcement.test.ts
 *
 * Exit codes: 0 pass, 1 failures (or a missing prerequisite in required mode),
 * 3 skipped because a local PostgreSQL was intentionally not available.
 */
import { execFile, execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'

const HOST = (process.env.RLS_TEST_HOST ?? '127.0.0.1').trim()
const PORT = (process.env.RLS_TEST_PORT ?? '5432').trim()
const ADMIN_USER = (process.env.RLS_TEST_ADMIN_USER ?? 'postgres').trim()
const ADMIN_PASSWORD = process.env.RLS_TEST_ADMIN_PASSWORD ?? ''
const APP_USER = (process.env.RLS_TEST_APP_USER ?? 'barber_app').trim()
let APP_PASSWORD = process.env.RLS_TEST_APP_PASSWORD ?? ''
const SOURCE_DB = (process.env.RLS_TEST_SOURCE_DB ?? 'barber').trim()
const PROBE_DB = (process.env.RLS_TEST_PROBE_DB ?? 'barber_rls_probe').trim()

/**
 * In CI a security test that did not run must never look like a green tick, so
 * the same conditions that are a polite skip locally are hard failures there.
 */
const MANDATORY =
  process.env.RLS_TEST_REQUIRED === 'true' ||
  process.env.GITHUB_ACTIONS === 'true' ||
  process.env.RLS_TEST_REQUIRED === '1'

let passed = 0
let failed = 0
const failures: string[] = []

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++
    return true
  }
  failed++
  failures.push(message)
  console.log(`  FAIL ${message}`)
  return false
}

/** A prerequisite is missing. Loud in CI, a labelled skip locally. */
function unavailable(reason: string): never {
  if (MANDATORY) {
    console.error(`RLS enforcement tests: FAIL (${reason})`)
    console.error('  This run is mandatory, so an unexecuted security test is a failure, not a skip.')
    process.exit(1)
  }
  console.log(`RLS enforcement tests: SKIPPED (${reason})`)
  console.log('  RLS enforcement was NOT verified by this run. Start a local PostgreSQL or set RLS_TEST_* to run it.')
  process.exit(3)
}

/**
 * Connection details are assembled with encodeURIComponent, and the password is
 * passed as PGPASSWORD in the child environment rather than in the URL, so a
 * credential cannot reach a process listing, a log line or an error message.
 */
function connectionUrl(db: string, user: string): string {
  const host = HOST.includes(':') && !HOST.startsWith('[') ? `[${HOST}]` : HOST
  return `postgresql://${encodeURIComponent(user)}@${host}:${encodeURIComponent(PORT)}/${encodeURIComponent(db)}`
}

function adminUrl(db: string): string {
  return connectionUrl(db, ADMIN_USER)
}

/** The scratch database for this run. Set in main() before any app connection. */
let activeScratch = PROBE_DB

function appUrl(db: string): string {
  return connectionUrl(db, APP_USER)
}

function adminEnv(): NodeJS.ProcessEnv {
  return ADMIN_PASSWORD ? { ...process.env, PGPASSWORD: ADMIN_PASSWORD } : process.env
}

function appEnv(): NodeJS.ProcessEnv {
  return APP_PASSWORD ? { ...process.env, PGPASSWORD: APP_PASSWORD } : process.env
}

/** Safe to print: strips anything that looks like a connection string or password. */
function redact(text: string): string {
  return text
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[connection string hidden]')
    .replace(/\b(password|pgpassword)\s*=\s*\S+/gi, '$1=[hidden]')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join(' | ')
}

function stderrOf(error: unknown): string {
  return String((error as { stderr?: Buffer | string })?.stderr ?? '')
}

/** psql against the administrative connection. */
function psql(url: string, sql: string): string {
  return execFileSync('psql', [url, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-F', '\t', '-c', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: adminEnv(),
  }).trim()
}

/** psql against the scratch database as the unprivileged runtime role. */
function psqlApp(sql: string): string {
  return execFileSync('psql', [appUrl(activeScratch), '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-F', '\t', '-c', sql], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: appEnv(),
  }).trim()
}

/**
 * psql prints the command tag of every non-SELECT statement it runs. With
 * `-c "SET ROLE barber_platform; SELECT ..."` the tag for the SET ROLE is the word
 * "SET" on its own line, and reading that line as if it were the query's first
 * column turned a working platform check into "SET\nbarber_platform:2" and a
 * failure. The tag is stripped here so the value returned is only what the query
 * returned; every other line is left exactly as psql printed it.
 */
const PSQL_COMMAND_TAGS = /^(BEGIN|SET|RESET|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|START TRANSACTION)$/

function dataLines(output: string): string {
  return output
    .split('\n')
    .filter((line) => !PSQL_COMMAND_TAGS.test(line.trim()))
    .join('\n')
    .trim()
}

/**
 * Test the no-login support group under an administrative session, never through
 * barber_app. The platform role is a NOLOGIN group, so the only way to exercise it
 * is for a session that is already allowed to assume it to do so: the disposable
 * administrator of the scratch database (a superuser in CI, which is why
 * `SET ROLE` succeeds) or a login that has been granted membership in production.
 * `barber_app` is never that login.
 */
/** The non-empty values psql printed, joined. A pg_sleep prints a blank line; it is not a value. */
function cells(output: string): string {
  return output.split('\n').map((line) => line.trim()).filter(Boolean).join(',')
}

function psqlPlatform(sql: string): string {
  return dataLines(
    execFileSync('psql', [adminUrl(activeScratch), '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-F', '\t', '-c', `SET ROLE barber_platform; ${sql}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: adminEnv(),
    }),
  )
}

function psqlFile(url: string, file: string): string {
  return execFileSync('psql', [url, '-v', 'ON_ERROR_STOP=1', '-q', '-f', file], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: adminEnv(),
  }).trim()
}

function psqlAppTx(sql: string): string {
  return psqlApp(sql)
    .split('\n')
    .filter((line) => !/^(BEGIN|SET|COMMIT|ROLLBACK|SAVEPOINT|RESET)$/i.test(line.trim()))
    .join('\n')
    .trim()
}

/**
 * Runs a multi-statement script without ON_ERROR_STOP, so a statement that is
 * SUPPOSED to fail (a deliberate 1/0) does not abort the rest of the script. Only
 * the data lines are returned, which is what the assertions look at.
 */
function psqlAppScript(sql: string): string {
  return execFileSync('psql', [appUrl(activeScratch), '-t', '-A', '-F', '\t'], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    env: appEnv(),
  })
    .split('\n')
    .filter((line) => !/^(BEGIN|SET|COMMIT|ROLLBACK|SAVEPOINT|RESET|ERROR)/i.test(line.trim()))
    .join('\n')
    .trim()
}

/**
 * The same runtime-role connection as `psqlApp`, but asynchronous, so two sessions can
 * genuinely overlap. Concurrency cannot be tested with a synchronous helper: the first call
 * would finish before the second started, which proves nothing about pooled connections.
 */
function psqlAppAsync(sql: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('psql', [appUrl(activeScratch), '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-F', '\t', '-c', sql], {
      encoding: 'utf8',
      env: appEnv(),
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(redact(String(stderr || error.message))))
        return
      }
      resolve(dataLines(stdout))
    })
  })
}

function psqlExpectFailure(url: string, sql: string, asApp = false): string {
  try {
    execFileSync('psql', [url, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: asApp ? appEnv() : adminEnv(),
    })
    return ''
  } catch (error) {
    return stderrOf(error)
  }
}

/**
 * Can the administrative connection be opened? Returns a plain-language reason
 * instead of swallowing the error, because "no database" and "wrong password"
 * need completely different actions from whoever is reading the log.
 */
function diagnoseConnection(): { ok: true } | { ok: false; reason: string } {
  try {
    execFileSync('psql', [adminUrl('postgres'), '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', 'SELECT 1'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: adminEnv(),
    })
    return { ok: true }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { ok: false, reason: 'the psql client is not installed' }
    }
    const stderr = stderrOf(error).toLowerCase()
    if (/password authentication failed|no password supplied|authentication failed/.test(stderr)) {
      return { ok: false, reason: `PostgreSQL refused the administrator credentials for user "${ADMIN_USER}"` }
    }
    if (/role .* does not exist/.test(stderr)) {
      return { ok: false, reason: `PostgreSQL has no role named "${ADMIN_USER}"` }
    }
    if (/database .* does not exist/.test(stderr)) {
      return { ok: false, reason: 'the maintenance database "postgres" does not exist' }
    }
    if (/connection refused|could not connect|could not translate host|no such host|timeout|timed out/.test(stderr)) {
      return { ok: false, reason: `no PostgreSQL server is reachable at ${HOST}:${PORT}` }
    }
    if (/too many clients|remaining connection slots/.test(stderr)) {
      return { ok: false, reason: 'PostgreSQL is up but has no free connections' }
    }
    // Never echo the raw error: it can contain a connection string.
    return { ok: false, reason: 'the administrative connection failed for a reason this test does not recognise' }
  }
}

function requireTool(tool: string) {
  const found = execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim()
  if (!found) unavailable(`the ${tool} client is not installed`)
}

/** Identifier safety: a generated name is only ever used after this check. */
function assertSafeIdentifier(name: string) {
  if (!/^[a-z0-9_]{1,63}$/.test(name)) {
    throw new Error(`refusing to use an unsafe database identifier: ${name.replace(/[^a-z0-9_]/gi, '?')}`)
  }
}

/**
 * A pg_dump NEWER than the server writes settings the server has never heard of.
 * PostgreSQL 18, for example, starts every dump with `SET transaction_timeout = 0;`
 * and a 15 server answers `ERROR: unrecognized configuration parameter
 * "transaction_timeout"` — which aborted the whole restore. Those lines are dropped
 * from the dump's leading block; every other statement is left exactly as dumped,
 * and an error anywhere else still stops the run.
 */
function preambleServerSafe(dump: string, known: Set<string>): { sql: string; removed: string[] } {
  const removed: string[] = []
  const out: string[] = []
  let inPreamble = true
  for (const line of dump.split('\n')) {
    const trimmed = line.trim()
    if (inPreamble) {
      if (trimmed === '' || trimmed.startsWith('--')) { out.push(line); continue }
      // psql meta-commands belong to the dump's opening block: recent pg_dump
      // versions emit `\restrict <token>` there for injection safety, and treating
      // that as "the preamble has ended" is what let a later SET slip through.
      if (trimmed.startsWith('\\')) { out.push(line); continue }
      const setting = /^SET\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/i.exec(trimmed)
      if (/^SELECT\s+pg_catalog\.set_config\(/i.test(trimmed)) { out.push(line); continue }
      if (setting) {
        if (known.has(setting[1].toLowerCase())) out.push(line)
        else removed.push(trimmed)
        continue
      }
      inPreamble = false
    }
    out.push(line)
  }
  return { sql: out.join('\n'), removed }
}

/** Every setting name the target server actually accepts. */
function knownServerParameters(target: string): Set<string> {
  return new Set(
    psql(adminUrl(target), `SELECT name FROM pg_settings`)
      .split('\n')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  )
}

/** The statement PostgreSQL 18's pg_dump writes and a 15 server rejects. */
const NEWER_CLIENT_PREAMBLE = 'SET transaction_timeout = 0;'

/**
 * A dump exactly as the CI client produces it: the same dump, with the one
 * statement a newer pg_dump adds and this server has never accepted. This is not a
 * mock of the restore, it is the real dump that failed in GitHub Actions.
 */
function asNewerClientDump(dump: string): string {
  const lines = dump.split('\n')
  const after = lines.findIndex((line) => /^SET\s+statement_timeout\s*=/i.test(line.trim()))
  lines.splice(after >= 0 ? after + 1 : 0, 0, NEWER_CLIENT_PREAMBLE)
  return lines.join('\n')
}

/** Schema only: no shop records, no customer records, no production data. */
function dumpSchema(): string {
  // --no-comments and --no-tablespaces keep the dump to statements that restore
  // anywhere: a COMMENT ON EXTENSION is owned by the extension, and a tablespace
  // only exists on the server that made it. Both are the classic reasons a
  // schema that dumps perfectly will not restore into a fresh database.
  const flags = ['--schema-only', '--no-owner', '--no-privileges', '--no-comments', '--no-tablespaces']
  try {
    return execFileSync('pg_dump', [...flags, adminUrl(SOURCE_DB)], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: adminEnv(),
    })
  } catch (error) {
    throw new Error(`dumping the schema of "${SOURCE_DB}" failed: ${redact(stderrOf(error)) || 'no diagnostic output'}`)
  }
}

/** True when the scratch database is still empty, i.e. a failed restore created nothing. */
function scratchTableCount(target: string): number {
  return Number(psql(adminUrl(target), `SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'`))
}

/** Restores a dump, dropping only the settings this server does not accept. */
function restoreSchema(target: string, dump: string, { filter = true }: { filter?: boolean } = {}) {  const { sql, removed } = filter ? preambleServerSafe(dump, knownServerParameters(target)) : { sql: dump, removed: [] as string[] }
  if (removed.length > 0) {
    // Reported, never silent: the operator should know the dump came from a newer
    // client than the server, even though the restore is unaffected by it.
    console.log(`  note: the dump carried ${removed.length} setting(s) this server does not accept; skipped ${removed.map((line) => line.split('=')[0].trim()).join(', ')}`)
  }
  try {
    execFileSync('psql', [adminUrl(target), '-v', 'ON_ERROR_STOP=1', '-q'], {
      input: sql,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: adminEnv(),
    })
  } catch (error) {
    const stderr = stderrOf(error)
    const reported = /(?:<stdin>|LINE)\s*:?\s*(\d+)/i.exec(stderr)
    const lineNumber = reported ? Number(reported[1]) : 0
    const statement = lineNumber > 0 ? (sql.split('\n')[lineNumber - 1] ?? '').trim() : ''
    const context = sql.split('\n').filter((line) => line.trim()).slice(0, 3).join(' | ')
    throw new Error(
      `restoring the schema into "${target}" failed: ${redact(stderr) || 'no diagnostic output'}` +
        (statement ? ` (statement: ${redact(statement)})` : ` (dump starts: ${redact(context)})`),
    )
  }
}

/**
 * Two synthetic tenants, built from the same tables the interface uses. The ids
 * are fixed so a failure names the same rows on every run, and the contact
 * details use the reserved .invalid domain so nothing can ever be delivered.
 */
export const FIXTURES = {
  tenants: [
    { id: 'rls_test_biz_a', slug: 'rls-test-tenant-a', name: 'RLS Test Shop A', customer: 'rls_test_cust_a', barber: 'rls_test_barber_a', service: 'rls_test_service_a', appointment: 'rls_test_appt_a' },
    { id: 'rls_test_biz_b', slug: 'rls-test-tenant-b', name: 'RLS Test Shop B', customer: 'rls_test_cust_b', barber: 'rls_test_barber_b', service: 'rls_test_service_b', appointment: 'rls_test_appt_b' },
  ],
  organizations: [
    { id: 'rls_test_org_a', slug: 'rls-test-org-a', name: 'RLS Test Organization A', businessId: 'rls_test_biz_a', userId: 'rls_test_user_a', customerId: 'rls_test_org_cust_a', locationId: 'rls_test_org_loc_a', assignmentId: 'rls_test_org_asg_a', templateId: 'rls_test_org_tpl_a', requestId: 'rls_test_org_req_a' },
    { id: 'rls_test_org_b', slug: 'rls-test-org-b', name: 'RLS Test Organization B', businessId: 'rls_test_biz_b', userId: 'rls_test_user_b', customerId: 'rls_test_org_cust_b', locationId: 'rls_test_org_loc_b', assignmentId: 'rls_test_org_asg_b', templateId: 'rls_test_org_tpl_b', requestId: 'rls_test_org_req_b' },
  ],
} as const

function seedFixtures(target: string) {
  for (const tenant of FIXTURES.tenants) {
    const suffix = tenant.id.slice(-1)
    psql(
      adminUrl(target),
      `
      INSERT INTO "Business" (id, name, slug, "createdAt", "updatedAt")
      VALUES ('${tenant.id}', '${tenant.name}', '${tenant.slug}', now(), now());

      INSERT INTO "Customer" (id, "businessId", "firstName", "lastName", phone, email, "createdAt", "updatedAt")
      VALUES ('${tenant.customer}', '${tenant.id}', 'Test', 'Customer ${suffix.toUpperCase()}', '+1555000${suffix}000', 'tenant-${suffix}@example.invalid', now(), now());

      INSERT INTO "Barber" (id, "businessId", name, slug, "createdAt", "updatedAt")
      VALUES ('${tenant.barber}', '${tenant.id}', 'Test Barber ${suffix.toUpperCase()}', 'rls-test-barber-${suffix}', now(), now());

      INSERT INTO "Service" (id, "businessId", name, duration, price, "isActive", "order", "createdAt", "updatedAt")
      VALUES ('${tenant.service}', '${tenant.id}', 'Test Service ${suffix.toUpperCase()}', 30, 25, true, 0, now(), now());

      INSERT INTO "Appointment" (id, "confirmationNumber", "customerAccessToken", "businessId", "customerId", "barberId", "serviceId", "startTime", "endTime", "createdAt", "updatedAt")
      VALUES ('${tenant.appointment}', 'RLSTEST${suffix.toUpperCase()}', 'rls-test-token-${suffix}-${'0'.repeat(24)}', '${tenant.id}', '${tenant.customer}', '${tenant.barber}', '${tenant.service}', now() + interval '1 day', now() + interval '1 day 30 minutes', now(), now());

      INSERT INTO "Payment" (id, "businessId", "appointmentId", "customerId", "barberId", kind, method, provider, amount, "taxAmount", "refundedAmount", currency, status, "createdAt", "updatedAt")
      VALUES ('rls_test_pay_${suffix}', '${tenant.id}', '${tenant.appointment}', '${tenant.customer}', '${tenant.barber}', 'CHARGE', 'CASH', 'in_person', ${suffix === 'a' ? 100 : 200}, 0, 0, 'USD', 'SUCCEEDED', now(), now());
      `,
    )
  }

  for (const organization of FIXTURES.organizations) {
    psql(
      adminUrl(target),
      `
      INSERT INTO "Organization" (id, name, slug, "createdAt", "updatedAt")
      VALUES ('${organization.id}', '${organization.name}', '${organization.slug}', now(), now());

      INSERT INTO "OrganizationMember" (id, "organizationId", "userId", role, status, "allRegions", "createdAt", "updatedAt")
      VALUES ('rls_test_member_${organization.id.slice(-1)}', '${organization.id}', '${organization.userId}', 'ORGANIZATION_OWNER', 'ACTIVE', false, now(), now());

      INSERT INTO "OrganizationLocation" (id, "organizationId", "businessId", status, "createdAt", "updatedAt")
      VALUES ('${organization.locationId}', '${organization.id}', '${organization.businessId}', 'active', now(), now());

      INSERT INTO "StaffLocationAssignment" (id, "organizationId", "userId", "businessId", role, "effectiveFrom", "createdAt", "updatedAt")
      VALUES ('${organization.assignmentId}', '${organization.id}', '${organization.userId}', '${organization.businessId}', 'BARBER', now(), now(), now());

      INSERT INTO "CustomerLocationLink" (id, "organizationId", "customerId", "businessId", "consentText", "consentedAt")
      VALUES ('rls_test_link_${organization.id.slice(-1)}', '${organization.id}', '${organization.customerId}', '${organization.businessId}', 'Synthetic RLS test consent', now());

      INSERT INTO "OrganizationServiceTemplate" (id, "organizationId", name, "durationMinutes", "defaultPriceCents", "createdAt", "updatedAt")
      VALUES ('${organization.templateId}', '${organization.id}', 'RLS Test Service', 30, 2500, now(), now());

      INSERT INTO "OrganizationServicePriceRequest" (id, "organizationId", "templateId", "businessId", "priceCents", "requestedById", "createdAt", "updatedAt")
      VALUES ('${organization.requestId}', '${organization.id}', '${organization.templateId}', '${organization.businessId}', 3000, '${organization.userId}', now(), now());
      `,
    )
  }
}

function ids(url: string, table: string, column: string, tenant: string): string[] {
  const raw = psql(url, `SELECT ${column} FROM "${table}" WHERE "businessId" = '${tenant}' ORDER BY ${column}`)
  return raw ? raw.split('\n') : []
}

async function main() {
  // Runs before any connection: this is the logic that decides what the restore is
  // allowed to skip, and it must be verified even on a machine with no PostgreSQL.
  console.log('📦 The restore only drops settings the server does not accept')
  const pureChecksBefore = passed
  const pureFailuresBefore = failed
  {
    const known = new Set(['statement_timeout', 'search_path', 'client_encoding'])
    const dump = [
      '--',
      '-- PostgreSQL database dump',
      '--',
      '',
      'SET statement_timeout = 0;',
      'SET transaction_timeout = 0;',
      "SET client_encoding = 'UTF8';",
      "SELECT pg_catalog.set_config('search_path', '', false);",
      'CREATE TABLE "Probe" (id text);',
      'SET transaction_timeout = 0;',
    ].join('\n')
    const { sql, removed } = preambleServerSafe(dump, known)
    assert(removed.length === 1 && removed[0] === 'SET transaction_timeout = 0;', 'the one setting this server lacks is dropped')
    assert(sql.includes('SET statement_timeout = 0;'), 'a setting the server accepts is kept')
    assert(sql.includes('SET client_encoding'), 'the encoding is kept, so restored text is not reinterpreted')
    assert(sql.includes('SELECT pg_catalog.set_config'), 'the search_path reset is kept, so nothing is restored into the wrong schema')
    assert(sql.includes('CREATE TABLE "Probe"'), 'the schema statements are untouched')
    assert(sql.split('\n').filter((line) => line.includes('transaction_timeout')).length === 1, 'only the leading block is filtered: a later statement is left alone')
    const withMeta = ['\\restrict abc', 'SET statement_timeout = 0;', 'SET transaction_timeout = 0;', 'CREATE TABLE "X" (id text);'].join('\n')
    const metaResult = preambleServerSafe(withMeta, known)
    assert(metaResult.removed.length === 1, 'a psql meta-command at the top of the dump does not end the block being checked')
    assert(metaResult.sql.includes('\\restrict abc'), 'and the meta-command is preserved exactly')

    const untouched = preambleServerSafe(dump, new Set(['statement_timeout', 'transaction_timeout', 'client_encoding']))
    assert(untouched.removed.length === 0 && untouched.sql === dump, 'a client that matches the server changes nothing at all')
  }
  console.log(`  ${passed - pureChecksBefore} checks passed${failed > pureFailuresBefore ? `, ${failed - pureFailuresBefore} failed` : ''} (no database needed)\n`)

  const reachable = diagnoseConnection()
  if (reachable.ok === false) unavailable(reachable.reason)
  requireTool('psql')
  requireTool('pg_dump')

  if (!existsSync('prisma/rls/production-rls.sql') || !existsSync('prisma/rls/stage-1-roles.sql')) {
    console.error('RLS enforcement tests: FAIL (the RLS SQL files are missing from prisma/rls)')
    process.exit(1)
  }

  // A unique scratch name keeps two runs (CI matrix, two developers on one host)
  // from dropping each other's database.
  const scratch = `${PROBE_DB}_${randomBytes(3).toString('hex')}`
  assertSafeIdentifier(scratch)
  activeScratch = scratch

  const sourceExists = psql(adminUrl('postgres'), `SELECT count(*) FROM pg_database WHERE datname = '${SOURCE_DB.replace(/'/g, "''")}'`)
  if (sourceExists !== '1') {
    unavailable(`the source database "${SOURCE_DB}" does not exist, so there is no schema to copy`)
  }

  let created = false
  try {
    console.log(`\n1. Creating the scratch database ${scratch} and copying the schema only`)
    try {
      psql(adminUrl('postgres'), `CREATE DATABASE "${scratch}" TEMPLATE template0`)
      created = true
    } catch {
      unavailable('the scratch database could not be created (does this role have CREATEDB?)')
    }
    let dump: string
    try {
      dump = dumpSchema()
    } catch (error) {
      console.error('RLS enforcement tests: FAIL (the schema could not be copied into the scratch database)')
      console.error(`  ${error instanceof Error ? error.message : 'unknown error'}`)
      process.exitCode = 1
      return
    }

    console.log('\n1b. A dump from a newer client than the server restores anyway (the CI failure)')
    {
      // The exact failure that turned both GitHub jobs red: the runner's pg_dump was
      // 18.6 against a 15 server, so the dump began with a setting 15 has never had.
      // The negative control runs first, on the empty scratch database: it is the
      // real dump, restored without the compatibility step, and it must fail.
      let message = ''
      try {
        restoreSchema(scratch, asNewerClientDump(dump), { filter: false })
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      assert(message.includes('unrecognized configuration parameter'), 'the unfiltered dump fails the way CI failed, so this really is the same bug')
      assert(scratchTableCount(scratch) === 0, 'and the failed dump left the database untouched, not half-applied')
      restoreSchema(scratch, asNewerClientDump(dump))
      assert(scratchTableCount(scratch) > 50, 'the same dump restores once the unsupported setting is dropped')
    }

    const publicTables = (db: string) =>
      psql(adminUrl(db), `SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1`)
    const tables = Number(psql(adminUrl(scratch), `SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'`))
    if (!assert(tables > 50, `copied the schema (${tables} tables)`)) return
    // Assertions must never run against a partial schema, so the copy is compared
    // to the source table for table rather than trusted because psql exited 0.
    const copied = publicTables(scratch) === publicTables(SOURCE_DB)
    if (!assert(copied, `the scratch database has exactly the source's ${tables} tables, by name`)) return

    console.log('\n2. Creating two synthetic tenants (no real shop or customer data is used)')
    seedFixtures(scratch)
    const seeded = Number(psql(adminUrl(scratch), `SELECT count(*) FROM "Business"`))
    if (!assert(seeded === 2, `exactly two synthetic businesses exist (got ${seeded})`)) return

    console.log('\n3. Applying stage 1 (roles) and stage 2 (policies) exactly as a deployment would')
    psqlFile(adminUrl(scratch), 'prisma/rls/stage-1-roles.sql')

    // The role's password is set for this disposable run only; the SQL file keeps
    // its placeholder so no real credential lives in the repository.
    if (!APP_PASSWORD) {
      // Generated per run and never printed: the SQL file keeps its placeholder,
      // so no real credential exists in the repository or in the logs.
      APP_PASSWORD = `rls-${randomBytes(12).toString('hex')}`
      psql(adminUrl(scratch), `ALTER ROLE "${APP_USER.replace(/"/g, '""')}" WITH PASSWORD '${APP_PASSWORD}'`)
    }

    const roleRow = psql(adminUrl(scratch), `SELECT rolsuper::text || ',' || rolbypassrls::text FROM pg_roles WHERE rolname='${APP_USER.replace(/'/g, "''")}'`)
    assert(roleRow === 'false,false', `${APP_USER} is not a superuser and cannot bypass RLS (got "${roleRow}")`)

    const adminRole = psql(adminUrl(scratch), 'SELECT current_user')
    assert(adminRole === ADMIN_USER, `the administrative session is running as ${ADMIN_USER} (got "${adminRole}")`)

    psqlFile(adminUrl(scratch), 'prisma/rls/production-rls.sql')
    // Stage 3: the two bootstrap lookups. They are the only SECURITY DEFINER objects in the
    // deployment, so they are applied here and attacked below like any other boundary.
    psqlFile(adminUrl(scratch), 'prisma/rls/bootstrap-functions.sql')

    // Proof the two connections are genuinely different roles, not the same
    // superuser wearing two hats: this is the whole point of the test.
    const appRole = psqlApp('SELECT current_user')
    assert(appRole === APP_USER, `the runtime session runs as ${APP_USER} (got "${appRole}")`)
    assert(appRole !== adminRole, 'the runtime and administrative sessions use different roles')

    console.log('\n4. Every tenant table is protected, and protected against its owner too')
    const unprotected = psql(
      adminUrl(scratch),
      `SELECT c.relname
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND EXISTS (SELECT 1 FROM information_schema.columns col
                       WHERE col.table_schema='public' AND col.table_name=c.relname
                         AND col.column_name='businessId')
          AND (c.relrowsecurity = false OR c.relforcerowsecurity = false)
        ORDER BY c.relname`,
    )
    assert(unprotected === '', `no table with a businessId column is left without forced RLS${unprotected ? `: ${unprotected.split('\n').join(', ')}` : ''}`)

    const tenantTables = Number(psql(
      adminUrl(scratch),
      `SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND column_name='businessId'`,
    ))
    assert(tenantTables >= 50, `checked every tenant table (${tenantTables} carry businessId)`)

    const policyless = psql(
      adminUrl(scratch),
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND c.relkind='r'
          AND EXISTS (SELECT 1 FROM information_schema.columns col
                       WHERE col.table_schema='public' AND col.table_name=c.relname AND col.column_name='businessId')
          AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname AND p.policyname IN ('tenant_isolation', 'organization_isolation'))
        ORDER BY c.relname`,
    )
    assert(policyless === '', `every business-scoped table has a tenant or organization isolation policy${policyless ? `: ${policyless.split('\n').join(', ')}` : ''}`)

    console.log('\n5. The runtime role only ever sees the tenant it was given')
    const [tenantA, tenantB] = FIXTURES.tenants.map((t) => t.id)
    for (const [label, tenant] of [['A', tenantA], ['B', tenantB]] as const) {
      const expectedAppointments = ids(adminUrl(scratch), 'Appointment', 'id', tenant)
      assert(expectedAppointments.length === 1, `tenant ${label} has exactly one fixture appointment (got ${expectedAppointments.length})`)
      const seen = psqlAppTx(
        `BEGIN; SET LOCAL app.current_business_id = '${tenant}'; SELECT coalesce(string_agg(id, E'\\n' ORDER BY id), '') FROM "Appointment"; COMMIT;`,
      ).split('\n').filter(Boolean)
      assert(
        seen.length === expectedAppointments.length && seen.every((id, i) => id === expectedAppointments[i]),
        `tenant ${label} sees exactly its own ${expectedAppointments.length} appointment(s)`,
      )

      const businessRows = psqlAppTx(`BEGIN; SET LOCAL app.current_business_id = '${tenant}'; SELECT count(*) FROM "Business"; COMMIT;`)
      assert(businessRows === '1', `tenant ${label} sees exactly one Business row (got ${businessRows})`)
    }

    console.log('\n6. Organization and dual-scoped rows require both independent boundaries')
    const [organizationA, organizationB] = FIXTURES.organizations
    const orgOnly = psqlAppTx(`BEGIN; SET LOCAL app.current_organization_id = '${organizationA.id}'; SELECT count(*) FROM "Organization"; COMMIT;`)
    assert(orgOnly === '1', `an organization-only context sees its own organization root (got ${orgOnly})`)
    const dualTables = ['OrganizationLocation', 'StaffLocationAssignment', 'CustomerLocationLink', 'OrganizationServicePriceRequest'] as const
    for (const table of dualTables) {
      const organizationOnly = psqlAppTx(`BEGIN; SET LOCAL app.current_organization_id = '${organizationA.id}'; SELECT count(*) FROM "${table}"; COMMIT;`)
      const businessOnly = psqlAppTx(`BEGIN; SET LOCAL app.current_business_id = '${organizationA.businessId}'; SELECT count(*) FROM "${table}"; COMMIT;`)
      const mismatched = psqlAppTx(`BEGIN; SET LOCAL app.current_business_id = '${organizationB.businessId}'; SET LOCAL app.current_organization_id = '${organizationA.id}'; SELECT count(*) FROM "${table}"; COMMIT;`)
      const matching = psqlAppTx(`BEGIN; SET LOCAL app.current_business_id = '${organizationA.businessId}'; SET LOCAL app.current_organization_id = '${organizationA.id}'; SELECT count(*) FROM "${table}"; COMMIT;`)
      assert(organizationOnly === '0', `${table} is hidden with organization context only`)
      assert(businessOnly === '0', `${table} is hidden with business context only`)
      assert(mismatched === '0', `${table} is hidden when organization and business contexts disagree`)
      assert(matching === '1', `${table} is visible only when both matching contexts are set`)
    }
    const missingOrganization = psqlAppTx(`BEGIN; SET LOCAL app.current_business_id = '${organizationA.businessId}'; SELECT count(*) FROM "OrganizationLocation"; COMMIT;`)
    assert(missingOrganization === '0', `a missing organization boundary returns no dual-scoped location (got ${missingOrganization})`)
    const missingBusiness = psqlAppTx(`BEGIN; SET LOCAL app.current_organization_id = '${organizationA.id}'; SELECT count(*) FROM "OrganizationLocation"; COMMIT;`)
    assert(missingBusiness === '0', `a missing business boundary returns no dual-scoped location (got ${missingBusiness})`)

    console.log('\n7. A session with no tenant set sees nothing at all (fail closed)')
    const unset = psqlApp(`SELECT count(*) FROM "Appointment"`)
    assert(unset === '0', `no tenant set returns no appointments (got ${unset})`)

    console.log('\n7. A forged tenant cannot be written, updated or deleted')
    const foreignBarber = psql(adminUrl(scratch), `SELECT id FROM "Barber" WHERE "businessId" = '${tenantB}' LIMIT 1`)
    const foreignService = psql(adminUrl(scratch), `SELECT id FROM "Service" WHERE "businessId" = '${tenantB}' LIMIT 1`)
    assert(foreignBarber !== '' && foreignService !== '', 'the other tenant has a barber and a service to attack')
    {
      const insertError = psqlExpectFailure(
        appUrl(scratch),
        `BEGIN; SET LOCAL app.current_business_id = '${tenantA}';
         INSERT INTO "Service" (id, "businessId", name, duration, price, "isActive", "order", "createdAt", "updatedAt")
         VALUES ('rls_probe_service', '${tenantB}', 'Probe', 30, 10, true, 0, now(), now()); COMMIT;`,
        true,
      )
      assert(insertError !== '', 'a write into another tenant is refused by the database')
      const landed = psql(adminUrl(scratch), `SELECT count(*) FROM "Service" WHERE id = 'rls_probe_service'`)
      assert(landed === '0', 'the refused write left no row behind')

      const updated = psqlAppTx(
        `BEGIN; SET LOCAL app.current_business_id = '${tenantA}';
         WITH changed AS (UPDATE "Service" SET name = 'Hijacked' WHERE "businessId" = '${tenantB}' RETURNING 1)
         SELECT count(*) FROM changed; COMMIT;`,
      )
      assert(updated === '0', `a cross-tenant update changes no rows (got ${updated})`)

      const deleted = psqlAppTx(
        `BEGIN; SET LOCAL app.current_business_id = '${tenantA}';
         WITH gone AS (DELETE FROM "Service" WHERE "businessId" = '${tenantB}' RETURNING 1)
         SELECT count(*) FROM gone; COMMIT;`,
      )
      assert(deleted === '0', `a cross-tenant delete removes no rows (got ${deleted})`)
      const survived = psql(adminUrl(scratch), `SELECT count(*) FROM "Service" WHERE "businessId" = '${tenantB}'`)
      assert(Number(survived) > 0, 'the other tenant still has its services')
    }

    const dualInsertError = psqlExpectFailure(
      appUrl(scratch),
      `BEGIN; SET LOCAL app.current_business_id = '${organizationA.businessId}'; SET LOCAL app.current_organization_id = '${organizationA.id}';
       INSERT INTO "CustomerLocationLink" (id, "organizationId", "customerId", "businessId", "consentText", "consentedAt")
       VALUES ('rls_test_forged_link', '${organizationA.id}', 'rls_test_forged_customer', '${organizationB.businessId}', 'Forged scope', now()); COMMIT;`,
      true,
    )
    assert(/row-level security/i.test(dualInsertError), 'a forged dual-scoped insert is rejected by both-boundary WITH CHECK')
    const forgedRow = psql(adminUrl(scratch), `SELECT count(*) FROM "CustomerLocationLink" WHERE id = 'rls_test_forged_link'`)
    assert(forgedRow === '0', 'the rejected dual-scoped insert leaves no row behind')
    const dualUpdate = psqlAppTx(`BEGIN; SET LOCAL app.current_business_id = '${organizationA.businessId}'; SET LOCAL app.current_organization_id = '${organizationA.id}'; WITH changed AS (UPDATE "CustomerLocationLink" SET "consentText" = 'Hijacked' WHERE "businessId" = '${organizationB.businessId}' RETURNING 1) SELECT count(*) FROM changed; COMMIT;`)
    assert(dualUpdate === '0', 'a mismatched dual-scoped update changes no rows')

    console.log('\n8. The tenant setting never survives its transaction (pooled connections stay safe)')
    const leaked = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}'; SET LOCAL app.current_organization_id = '${organizationA.id}'; COMMIT; SELECT coalesce(current_setting('app.current_business_id', true), '') || '|' || coalesce(current_setting('app.current_organization_id', true), '')`,
    )
    assert(leaked === '|', `both transaction-local contexts are cleared after commit (saw "${leaked}")`)

    const rolledBack = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantB}'; SET LOCAL app.current_organization_id = '${organizationB.id}'; ROLLBACK; SELECT coalesce(current_setting('app.current_business_id', true), '') || '|' || coalesce(current_setting('app.current_organization_id', true), '')`,
    )
    assert(rolledBack === '|', `both transaction-local contexts are cleared after rollback (saw "${rolledBack}")`)

    const contamination = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}'; SET LOCAL app.current_organization_id = '${organizationA.id}'; COMMIT;
       BEGIN; SELECT count(*) FROM "CustomerLocationLink"; COMMIT;`,
    )
    assert(contamination === '0', `the next transaction starts with neither tenant context (saw ${contamination})`)

    // One session: a transaction that blows up and is rolled back must leave no
    // tenant behind for the transaction that follows it on the same connection.
    const failedTx = psqlAppScript(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}'; SELECT 1/0; ROLLBACK;
       BEGIN; SELECT count(*) FROM "Appointment"; COMMIT;`,
    )
    assert(failedTx === '0', `a failed transaction leaves no tenant context behind (saw ${failedTx})`)
    assert(failedTx === '0', 'a failed transaction leaves no tenant context behind')

    console.log('\n8b. The bootstrap lookups resolve one row and refuse everything else')
    // A public visitor has no tenant context yet. The function is the only way to learn which
    // shop the hostname belongs to, so it must answer exactly that question and nothing more.
    const publicLookup = psqlApp(`SELECT id || ':' || slug FROM app_public_business('rls-test-tenant-a')`)
    assert(publicLookup === `${tenantA}:rls-test-tenant-a`, `the public lookup resolves the shop for its slug (got "${publicLookup}")`)
    const publicMiss = psqlApp(`SELECT count(*) FROM app_public_business('no-such-shop')`)
    assert(publicMiss === '0', `an unknown slug resolves to nothing rather than the first shop (got ${publicMiss})`)
    const publicInjection = psqlApp(`SELECT count(*) FROM app_public_business('x'' OR ''1''=''1')`)
    assert(publicInjection === '0', 'a quoted slug is a value, not a predicate')

    // Organization bootstrap: a member learns their own membership and no one else's.
    const ownMembership = psqlApp(`SELECT "organizationId" FROM app_organization_memberships('${FIXTURES.organizations[0].userId}')`)
    assert(ownMembership === organizationA.id, `a member resolves their own organization (got "${ownMembership}")`)
    const otherMembership = psqlApp(`SELECT "organizationId" FROM app_organization_memberships('${FIXTURES.organizations[1].userId}')`)
    assert(otherMembership === organizationB.id, 'a different user resolves a different organization')
    const forgedUser = psqlApp(`SELECT count(*) FROM app_organization_memberships('rls_test_user_does_not_exist')`)
    assert(forgedUser === '0', 'an unknown user resolves no organization at all')
    const crossRead = psqlApp(`SELECT count(*) FROM app_organization_memberships('${FIXTURES.organizations[0].userId}') WHERE "organizationId" = '${organizationB.id}'`)
    assert(crossRead === '0', 'the membership lookup cannot be widened to another organization')

    // The bootstrap answer is only an id; the row the resolver actually uses is read under the
    // organization that answer established, and that is the integration the application performs.
    const membershipRow = psqlAppTx(
      `BEGIN; SET LOCAL app.current_organization_id = '${organizationA.id}';
       SELECT "userId" || ':' || role || ':' || status FROM "OrganizationMember"; COMMIT;`,
    )
    assert(membershipRow === `${FIXTURES.organizations[0].userId}:ORGANIZATION_OWNER:ACTIVE`,
      `the full membership row is readable once its organization context exists (got "${membershipRow}")`)
    const foreignMembership = psqlAppTx(
      `BEGIN; SET LOCAL app.current_organization_id = '${organizationA.id}';
       SELECT count(*) FROM "OrganizationMember" WHERE "organizationId" = '${organizationB.id}'; COMMIT;`,
    )
    assert(foreignMembership === '0', 'the membership read cannot reach the other organization')

    // The privilege itself must stay narrow: no public execution, and the runtime role cannot
    // hand it to anyone, alter it, or read the underlying tables without a context.
    const publicExecute = psql(adminUrl(scratch), `SELECT has_function_privilege('public', 'app_public_business(text)', 'EXECUTE')::text`)
    assert(publicExecute === 'false', 'PUBLIC cannot execute the public lookup')
    const publicMembershipExecute = psql(adminUrl(scratch), `SELECT has_function_privilege('public', 'app_organization_memberships(text)', 'EXECUTE')::text`)
    assert(publicMembershipExecute === 'false', 'PUBLIC cannot execute the membership lookup')
    const appExecute = psql(adminUrl(scratch), `SELECT has_function_privilege('${APP_USER}', 'app_public_business(text)', 'EXECUTE')::text`)
    assert(appExecute === 'true', 'the runtime role can execute the public lookup it needs')
    const withoutContext = psqlApp(`SELECT count(*) FROM "Business"`)
    assert(withoutContext === '0', `the lookup does not double as a general Business reader (got ${withoutContext})`)

    console.log('\n8d. Two organizations, genuinely concurrent, cannot trade records')
    // Two real psql sessions, opened at the same time, each holding its own organization
    // transaction open across a sleep so the other one is provably running at the same moment.
    // Sequential calls would prove nothing here: the point is that one pooled backend never
    // carries the other's context.
    for (let round = 1; round <= 3; round += 1) {
      const sessionFor = (organization: (typeof FIXTURES.organizations)[number], delay: number) => psqlAppAsync(
        `BEGIN;
         SET LOCAL app.current_business_id = '${organization.businessId}';
         SET LOCAL app.current_organization_id = '${organization.id}';
         SELECT count(*) FROM "OrganizationLocation";
         SELECT pg_sleep(${delay});
         SELECT count(*) FROM "OrganizationLocation";
         SELECT count(*) FROM "StaffLocationAssignment";
         COMMIT;`,
      )
      const [resultA, resultB] = await Promise.all([sessionFor(organizationA, 0.35), sessionFor(organizationB, 0.15)])
      assert(cells(resultA) === '1,1,1', `round ${round}: organization A sees only its own location and assignment (got ${resultA})`)
      assert(cells(resultB) === '1,1,1', `round ${round}: organization B sees only its own location and assignment (got ${resultB})`)
    }

    // A concurrent write on one organization must be invisible to the other while it is open.
    const writer = psqlAppAsync(
      `BEGIN;
       SET LOCAL app.current_business_id = '${organizationA.businessId}';
       SET LOCAL app.current_organization_id = '${organizationA.id}';
       UPDATE "OrganizationLocation" SET status = 'paused' WHERE id = '${organizationA.locationId}';
       SELECT pg_sleep(0.35);
       COMMIT;`,
    )
    const reader = psqlAppAsync(
      `BEGIN;
       SET LOCAL app.current_business_id = '${organizationB.businessId}';
       SET LOCAL app.current_organization_id = '${organizationB.id}';
       SELECT pg_sleep(0.15);
       SELECT count(*) FROM "OrganizationLocation" WHERE status = 'paused';
       COMMIT;`,
    )
    const [, seenByOther] = await Promise.all([writer, reader])
    assert(seenByOther === '0', `an uncommitted write in one organization is invisible to the other (got ${seenByOther})`)
    const foreignUpdate = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${organizationB.businessId}'; SET LOCAL app.current_organization_id = '${organizationB.id}';
       WITH changed AS (UPDATE "OrganizationLocation" SET status = 'active' WHERE id = '${organizationA.locationId}' RETURNING 1)
       SELECT count(*) FROM changed; COMMIT;`,
    )
    assert(foreignUpdate === '0', `organization B cannot update organization A's location (got ${foreignUpdate})`)

    console.log('\n8e. A background job is confined to the tenant it was authorized for')
    // A job is just a process with a tenant id. The database cannot tell an honest job from a
    // malicious payload, so what it can prove is that the context decides everything and that
    // nothing survives a failure. These are the job properties the worker has to rely on.
    const jobContext = (businessId: string) => psqlAppAsync(
      `BEGIN; SET LOCAL app.current_business_id = '${businessId}';
       SELECT count(*) FROM "Appointment"; COMMIT;`,
    )
    const [jobA, jobB] = await Promise.all([jobContext(tenantA), jobContext(tenantB)])
    assert(jobA === '1' && jobB === '1', `two jobs for two shops each see their own single appointment (${jobA}, ${jobB})`)

    // A substituted tenant id in a payload cannot reach the other shop's rows with the wrong
    // context: the context is what the policy compares, so a job that claims shop A sees shop A.
    const substituted = psqlAppAsync(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}';
       SELECT count(*) FROM "Appointment" WHERE "businessId" = '${tenantB}'; COMMIT;`,
    )
    assert(await substituted === '0', 'a payload naming the other shop returns nothing under the authorized context')

    // No authorization at all fails closed rather than defaulting to everything.
    const unauthenticatedJob = psqlAppAsync(`SELECT count(*) FROM "Appointment"`)
    assert(await unauthenticatedJob === '0', 'a job with no tenant context sees nothing')

    // A job that fails part-way leaves no context for its retry to inherit.
    const failedJob = psqlAppScript(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}'; SELECT 1/0; ROLLBACK;
       BEGIN; SELECT count(*) FROM "Appointment"; COMMIT;`,
    )
    assert(failedJob.split('\n').filter(Boolean).pop() === '0', 'a retry after a failed job starts with no context')

    // Batch processing: one pass per shop, each with its own context, in the same session.
    const batch = await psqlAppAsync(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}'; SELECT count(*) FROM "Appointment"; COMMIT;
       BEGIN; SET LOCAL app.current_business_id = '${tenantB}'; SELECT count(*) FROM "Appointment"; COMMIT;
       BEGIN; SET LOCAL app.current_business_id = '${tenantA}'; SELECT count(*) FROM "Appointment"; COMMIT;`,
    )
    assert(cells(batch) === '1,1,1', `a batch pass re-establishes context per shop (got ${batch})`)

    // A failure in the middle of a batch must not leak into the next shop's pass.
    const batchFailure = psqlAppScript(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}'; SELECT 1/0; ROLLBACK;
       BEGIN; SET LOCAL app.current_business_id = '${tenantB}'; SELECT count(*) FROM "Appointment"; COMMIT;`,
    )
    assert(batchFailure.split('\n').filter(Boolean).pop() === '1', 'one shop failing does not contaminate the next shop in the batch')

    console.log('\n8c. The public resolver hands back an id, and the row is read under that context')
    // This is the exact two-step the application performs in resolver mode: identify the shop
    // through the function, then read the full row inside that shop's transaction. A one-step
    // read is impossible once policies are on, which is why the fallback that counts every shop
    // is refused in that mode.
    const resolvedId = psqlApp(`SELECT id FROM app_public_business('rls-test-tenant-b')`)
    assert(resolvedId === tenantB, `the resolver identifies the shop behind the hostname (got "${resolvedId}")`)
    const fullRow = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${resolvedId}';
       SELECT id || ':' || slug || ':' || name FROM "Business"; COMMIT;`,
    )
    assert(fullRow === `${tenantB}:rls-test-tenant-b:RLS Test Shop B`, `the full row is readable once that context exists (got "${fullRow}")`)
    const otherRow = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${resolvedId}';
       SELECT count(*) FROM "Business" WHERE id = '${tenantA}'; COMMIT;`,
    )
    assert(otherRow === '0', 'the resolved context cannot read a different shop')
    const withoutResolver = psqlApp(`SELECT count(*) FROM "Business"`)
    assert(withoutResolver === '0', 'without the resolver there is no Business row to read, so the direct path cannot work under RLS')
    const forgedHost = psqlApp(`SELECT count(*) FROM app_public_business('rls-test-tenant-a.evil.example')`)
    assert(forgedHost === '0', 'a hostname that merely contains another shop name resolves nothing')

    console.log('\n9. The runtime role cannot change the schema')
    const ddlError = psqlExpectFailure(appUrl(scratch), 'CREATE TABLE rls_probe_ddl (id int)', true)
    assert(ddlError !== '', `${APP_USER} cannot create tables`)

    console.log('\n10. Platform access requires the separate support role; the runtime cannot grant it to itself')
    // barber_platform is a NOLOGIN group, so the only session that can exercise it is
    // one already allowed to assume it. Here that is the disposable administrator of
    // the scratch database, which is a superuser in CI. Nothing is granted to
    // barber_app and no production permission is touched: this check only proves the
    // role can be assumed at all before the visibility assertion reads its rows.
    const administratorMayAssume = psql(
      adminUrl(scratch),
      `SELECT (r.rolsuper OR pg_has_role(current_user, 'barber_platform', 'member'))::text FROM pg_roles r WHERE r.rolname = current_user`,
    )
    assert(administratorMayAssume === 'true',
      `the disposable administrator may assume the platform support role for this check (got "${administratorMayAssume}")`)

    const platformIsNologin = psql(adminUrl(scratch), `SELECT rolcanlogin::text FROM pg_roles WHERE rolname = 'barber_platform'`)
    assert(platformIsNologin === 'false', 'barber_platform stays a NOLOGIN support role')

    const appIsNotPlatform = psql(adminUrl(scratch), `SELECT pg_has_role('barber_app', 'barber_platform', 'member')::text`)
    assert(appIsNotPlatform === 'false', 'barber_app is never a member of barber_platform')

    const platformResult = psqlPlatform(`SELECT current_user || ':' || count(DISTINCT "businessId") FROM "Appointment"`)
    const [platformRole, platformTenantCount] = platformResult.split(':')
    assert(platformRole === 'barber_platform' && Number(platformTenantCount) >= 2,
      `the dedicated platform role can see both synthetic tenants (${platformResult})`)
    const selfEscalation = psqlExpectFailure(appUrl(scratch), 'SET ROLE barber_platform', true)
    assert(selfEscalation !== '', 'barber_app cannot become a member of barber_platform')
    console.log('\n11. A financial report cannot see another tenant\'s money')
    const paymentA = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}';
       SELECT count(*) || ':' || coalesce(sum(amount), 0)::text FROM "Payment"; COMMIT;`,
    )
    assert(paymentA === '1:100', `tenant A's takings are its own one payment of 100 (got ${paymentA})`)
    const paymentB = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantB}';
       SELECT count(*) || ':' || coalesce(sum(amount), 0)::text FROM "Payment"; COMMIT;`,
    )
    assert(paymentB === '1:200', `tenant B's takings are its own one payment of 200 (got ${paymentB})`)

    // The shape a CSV export or an owner's revenue report uses: one query, no tenant filter,
    // joined across the money tables. The policy is what keeps it to one shop.
    const exportShape = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}';
       SELECT coalesce(string_agg(p."businessId" || ':' || p.amount::text, ',' ORDER BY p."businessId"), '')
         FROM "Payment" p
         JOIN "Appointment" a ON a.id = p."appointmentId"
         JOIN "Customer" c ON c.id = p."customerId"; COMMIT;`,
    )
    assert(exportShape === `${tenantA}:100`, `an unfiltered export query returns only tenant A (got "${exportShape}")`)

    console.log('\n12. Raw SQL answers to the same policy as the ORM')
    const rawForeign = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}';
       SELECT count(*) FROM "Payment" WHERE "businessId" = '${tenantB}'; COMMIT;`,
    )
    assert(rawForeign === '0', `raw SQL naming the other tenant returns nothing (got ${rawForeign})`)
    const rawAll = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}'; SELECT count(*) FROM "Payment"; COMMIT;`,
    )
    assert(rawAll === '1', `raw SQL with no filter is still limited to the bound tenant (got ${rawAll})`)
    const rawFunction = psqlAppTx(
      `BEGIN; SET LOCAL app.current_business_id = '${tenantA}';
       SELECT count(*) FROM (SELECT * FROM "Payment" UNION ALL SELECT * FROM "Payment") doubled; COMMIT;`,
    )
    assert(rawFunction === '2', `a subquery cannot widen the boundary either (got ${rawFunction})`)

    console.log('\n13. A rolled-back write leaves no row and no context')
    const rollbackScript = `BEGIN; SET LOCAL app.current_business_id = '${tenantA}';
       INSERT INTO "Payment" (id, "businessId", kind, method, provider, amount, currency, status, "createdAt", "updatedAt")
       VALUES ('rls_test_pay_rollback', '${tenantA}', 'CHARGE', 'CASH', 'in_person', 999, 'USD', 'SUCCEEDED', now(), now());
       ROLLBACK;
       BEGIN; SET LOCAL app.current_business_id = '${tenantA}'; SELECT count(*) FROM "Payment"; COMMIT;`
    // psql prints the INSERT status line before the SELECT result, so the answer is the last line.
    const afterRollback = psqlAppScript(rollbackScript).split('\n').filter(Boolean).pop() ?? ''
    assert(afterRollback === '1', `the rolled-back payment is gone (saw "${afterRollback}")`)
    const rollbackLanded = psql(adminUrl(scratch), `SELECT count(*) FROM "Payment" WHERE id = 'rls_test_pay_rollback'`)
    assert(rollbackLanded === '0', 'the refused transaction left no row behind, even for the owner')

  } finally {
    if (created) {
      try {
        psql(adminUrl('postgres'), `DROP DATABASE IF EXISTS "${scratch}"`)
      } catch {
        console.error(`  note: the scratch database ${scratch} could not be dropped; drop it by hand`)
        if (failed === 0 && !process.exitCode) process.exitCode = 1
      }
    }
  }

  console.log(`\nRLS enforcement tests: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    for (const failure of failures) console.log(`  - ${failure}`)
  }
  process.exit(failed === 0 ? 0 : 1)
}

// The run is asynchronous now (two sessions have to overlap for the concurrency checks), so a
// rejection is handled here rather than by a try/catch around a call that no longer throws.
main().catch((error) => {
  // An unexpected throw is a failure, never a silent skip, and it must not hide
  // behind a stack trace: the scratch database has already been dropped by the
  // finally block above.
  console.error('RLS enforcement tests: FAIL (the run could not be completed)')
  console.error(`  ${error instanceof Error ? error.message.split('\n')[0] : 'unknown error'}`)
  process.exitCode = 1
})
