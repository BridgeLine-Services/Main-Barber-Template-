#!/usr/bin/env node
/**
 * RLS reconciliation: expected protection versus the actual PostgreSQL catalog.
 *
 *   npm run db:rls-reconcile            # needs RLS_RECONCILIATION_DATABASE_URL in the shell
 *   npm run db:rls-reconcile -- --json      # machine-readable report
 *   npm run db:rls-reconcile -- --enforce   # exit 1 when any discrepancy is found
 *
 * The first version of this tool only looked at tables that already had RLS enabled, so a
 * tenant table with RLS switched off was invisible and the report said "no gaps". A clean
 * result has to mean every expected table is protected, so this compares the whole expected
 * inventory (the Prisma schema through `scripts/rls-plan.ts`, and the staged policy arrays in
 * `prisma/rls/production-rls.sql`) against what the catalog actually contains.
 *
 * It never writes: no ALTER, no CREATE POLICY, no GRANT, no role change. It only reads.
 * Set RLS_RECONCILIATION_DATABASE_URL to a positively identified disposable or staging
 * database; the ordinary application connection is never used as a target.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { classify, parseModels } from './rls-plan'

export type ProtectionKind = 'business' | 'organization' | 'dual' | 'indirect' | 'root'

export interface ExpectedProtection {
  table: string
  model: string
  kind: ProtectionKind
  /** Policy the staged plan creates on this table. */
  policy: string
  /** Setting the policy expression must read. */
  setting: string
}

export interface CatalogPolicy {
  name: string
  permissive: boolean
  cmd: string
  qual: string | null
  withCheck: string | null
}

export interface CatalogTable {
  table: string
  rls: boolean
  forced: boolean
  owner: string
  policies: CatalogPolicy[]
  /** Privileges the runtime role holds on this table, as reported by information_schema. */
  grants: string[]
}

export interface RoleInfo {
  name: string
  superuser: boolean
  bypassRls: boolean
  memberOfPlatform: boolean
}

export interface Finding {
  check: string
  severity: 'error' | 'warn'
  model: string
  table: string
  expected: string
  actual: string
  remediation: string
}

const BUSINESS_SETTING = 'app.current_business_id'
const ORGANIZATION_SETTING = 'app.current_organization_id'

/** Read the policy arrays the staged SQL builds, so the expectation comes from the same text that applies it. */
/**
 * A policy is unconditional when its expression is literally true, not when it merely contains
 * the word. `current_setting('app.current_business_id', true)` carries a `true` argument (the
 * missing_ok flag), so a substring search flagged every correctly written tenant policy as a
 * permissive one and made `--enforce` useless: 94 errors on a database where the adversarial
 * suites pass. Only a whole expression that evaluates to true is unconditional.
 */
function isUnconditional(expression: string | null): boolean {
  if (!expression) return false
  const normalized = expression.trim().replace(/^\(([\s\S]*)\)$/, '$1').replace(/\s+/g, '').toLowerCase()
  return normalized === 'true' || normalized === '1=1' || normalized === '(1=1)'
}

export function expectedFromSql(sql: string, models: Array<{ model: string; classification: string }>): ExpectedProtection[] {
  const arrayOf = (name: string): string[] => {
    const contents = sql.match(new RegExp(`${name} TEXT\\[\\] := ARRAY\\[([\\s\\S]*?)\\];`))?.[1] ?? ''
    return Array.from(contents.replace(/--.*$/gm, '').matchAll(/'([^']+)'/g), (match) => match[1])
  }
  const indirect = Array.from(
    (sql.match(/FROM \(VALUES([\s\S]*?)\) AS indirect\(/)?.[1] ?? '').matchAll(/\('([^']+)'\s*,/g),
    (match) => match[1],
  )
  const roots = Array.from(
    (sql.match(/FOREACH tbl IN ARRAY ARRAY\[([\s\S]*?)\] LOOP/)?.[1] ?? '').matchAll(/'([^']+)'/g),
    (match) => match[1],
  )
  const modelFor = new Map(models.map((row) => [row.model, row.model]))
  const byClassification = new Map<string, string[]>()
  for (const row of models) {
    byClassification.set(row.classification, [...(byClassification.get(row.classification) ?? []), row.model])
  }

  const out: ExpectedProtection[] = []
  const push = (table: string, kind: ProtectionKind, policy: string, setting: string) => {
    out.push({ table, model: modelFor.get(table) ?? table, kind, policy, setting })
  }
  for (const table of arrayOf('t_direct')) push(table, 'business', 'tenant_isolation', BUSINESS_SETTING)
  for (const table of roots) push(table, 'root', 'tenant_isolation', BUSINESS_SETTING)
  for (const table of indirect) push(table, 'indirect', 'tenant_isolation', BUSINESS_SETTING)
  const dual = new Set(arrayOf('t_dual'))
  for (const table of arrayOf('t_org')) {
    push(table, dual.has(table) ? 'dual' : 'organization', 'organization_isolation', ORGANIZATION_SETTING)
  }
  // Anything the planner scopes but the SQL arrays never name is a planning hole, not a silent pass.
  const covered = new Set(out.map((row) => row.table))
  for (const row of models) {
    if (row.classification === 'global' || row.classification === 'unclassified') continue
    if (!covered.has(row.model)) {
      out.push({ table: row.model, model: row.model, kind: 'business', policy: 'tenant_isolation', setting: BUSINESS_SETTING })
    }
  }
  return out
}

export function compare(input: {
  expected: ExpectedProtection[]
  tables: CatalogTable[]
  roles: RoleInfo[]
  runtimeRole: string
  platformRole: string
  defaultAclToPublic: boolean
}): Finding[] {
  const findings: Finding[] = []
  const tables = new Map(input.tables.map((row) => [row.table, row]))
  const add = (finding: Finding) => findings.push(finding)

  for (const want of input.expected) {
    const have = tables.get(want.table)
    if (!have) {
      add({
        check: 'table_missing', severity: 'error', model: want.model, table: want.table,
        expected: `${want.kind} table with policy ${want.policy}`,
        actual: 'table does not exist in the catalog',
        remediation: 'Apply the pending migrations before reconciling, or correct the classification if the model was renamed.',
      })
      continue
    }
    if (!have.rls) {
      add({
        check: 'rls_disabled', severity: 'error', model: want.model, table: want.table,
        expected: 'ROW LEVEL SECURITY enabled',
        actual: 'relrowsecurity = false',
        remediation: 'The staged plan enables this table. Reconcile against a database where prisma/rls/production-rls.sql has been applied, or apply it on isolated staging first.',
      })
    }
    if (!have.forced) {
      add({
        check: 'force_rls_disabled', severity: 'error', model: want.model, table: want.table,
        expected: 'FORCE ROW LEVEL SECURITY enabled',
        actual: 'relforcerowsecurity = false',
        remediation: 'Without FORCE, the table owner bypasses its own policies. Enable FORCE on staging after confirming the owner role is barber_migrator.',
      })
    }
    const policy = have.policies.find((row) => row.name === want.policy)
    if (!policy) {
      add({
        check: 'policy_missing', severity: 'error', model: want.model, table: want.table,
        expected: `policy ${want.policy}`, actual: `policies present: ${have.policies.map((row) => row.name).join(', ') || 'none'}`,
        remediation: `Create ${want.policy} from prisma/rls/production-rls.sql; do not hand-write a variant.`,
      })
    } else {
      const expression = `${policy.qual ?? ''} ${policy.withCheck ?? ''}`
      if (!expression.includes(want.setting)) {
        add({
          check: 'policy_wrong_setting', severity: 'error', model: want.model, table: want.table,
          expected: `policy ${want.policy} reads ${want.setting}`,
          actual: expression.trim() || 'policy has no expression',
          remediation: 'Replace the policy with the staged definition. A policy that reads a different setting leaves this table unguarded.',
        })
      }
      if (!policy.withCheck) {
        add({
          check: 'policy_missing_with_check', severity: 'error', model: want.model, table: want.table,
          expected: 'WITH CHECK on writes', actual: 'no WITH CHECK expression',
          remediation: 'A policy without WITH CHECK lets a caller insert a row belonging to another tenant.',
        })
      }
    }
    const permissive = have.policies.filter((row) => row.permissive && (isUnconditional(row.qual) || isUnconditional(row.withCheck)))
    if (permissive.length > 0) {
      add({
        check: 'permissive_policy', severity: 'error', model: want.model, table: want.table,
        expected: 'no permissive policy that short-circuits isolation',
        actual: permissive.map((row) => row.name).join(', '),
        remediation: 'Permissive policies are OR-ed together, so one unconditional policy defeats the tenant policy. Remove it and re-run the adversarial suites.',
      })
    }
    if (have.owner === input.runtimeRole) {
      add({
        check: 'runtime_owns_table', severity: 'error', model: want.model, table: want.table,
        expected: `owned by the migration role, not ${input.runtimeRole}`,
        actual: `owned by ${have.owner}`,
        remediation: 'Transfer ownership to barber_migrator. An owner can alter or drop the policies that protect the table.',
      })
    }
    const required = ['SELECT', 'INSERT', 'UPDATE', 'DELETE']
    const missing = required.filter((privilege) => !have.grants.includes(privilege))
    if (have.grants.length > 0 && missing.length > 0) {
      add({
        check: 'grant_missing', severity: 'warn', model: want.model, table: want.table,
        expected: `runtime role holds ${required.join(', ')}`,
        actual: `runtime role holds ${have.grants.join(', ')}`,
        remediation: 'Check default privileges. A missing grant surfaces as a runtime error the moment the role switch happens.',
      })
    }
  }

  for (const role of input.roles) {
    if (role.name !== input.runtimeRole) continue
    if (role.superuser) {
      add({
        check: 'runtime_is_superuser', severity: 'error', model: '(role)', table: '(role)',
        expected: `${input.runtimeRole} is not a superuser`, actual: 'rolsuper = true',
        remediation: 'Superusers bypass RLS entirely. Create the runtime role without SUPERUSER.',
      })
    }
    if (role.bypassRls) {
      add({
        check: 'runtime_bypassrls', severity: 'error', model: '(role)', table: '(role)',
        expected: `${input.runtimeRole} has no BYPASSRLS`, actual: 'rolbypassrls = true',
        remediation: 'Remove BYPASSRLS from the runtime role; the policies cannot constrain a role that ignores them.',
      })
    }
    if (role.memberOfPlatform) {
      add({
        check: 'runtime_in_platform_role', severity: 'error', model: '(role)', table: '(role)',
        expected: `${input.runtimeRole} is not a member of ${input.platformRole}`,
        actual: 'membership present',
        remediation: 'Revoke the membership. The platform support role must never be reachable from application traffic.',
      })
    }
  }
  if (input.defaultAclToPublic) {
    add({
      check: 'default_acl_public', severity: 'warn', model: '(schema)', table: '(schema)',
      expected: 'default privileges granted to named roles only', actual: 'a default ACL entry grants to PUBLIC',
      remediation: 'Revoke default privileges for PUBLIC so tables created later are not world-readable.',
    })
  }
  return findings
}

async function readCatalog(prisma: PrismaClient, runtimeRole: string, platformRole: string) {
  const tables = await prisma.$queryRawUnsafe<Array<{ table: string; rls: boolean; forced: boolean; owner: string }>>(`
    SELECT c.relname AS table,
           c.relrowsecurity AS rls,
           c.relforcerowsecurity AS forced,
           pg_get_userbyid(c.relowner) AS owner
      FROM pg_class c
     WHERE c.relkind = 'r'
       AND c.relnamespace = 'public'::regnamespace
     ORDER BY c.relname`)
  const policies = await prisma.$queryRawUnsafe<Array<{ table: string; name: string; permissive: string; cmd: string; qual: string | null; with_check: string | null }>>(`
    SELECT tablename AS table, policyname AS name, permissive, cmd, qual, with_check
      FROM pg_policies
     WHERE schemaname = 'public'`)
  const grants = await prisma.$queryRawUnsafe<Array<{ table: string; privilege: string }>>(`
    SELECT table_name AS table, privilege_type AS privilege
      FROM information_schema.role_table_grants
     WHERE grantee = $1`, runtimeRole)
  const roles = await prisma.$queryRawUnsafe<Array<{ name: string; superuser: boolean; bypassrls: boolean; member: boolean }>>(`
    SELECT r.rolname AS name, r.rolsuper AS superuser, r.rolbypassrls AS bypassrls,
           EXISTS (
             SELECT 1 FROM pg_auth_members m
               JOIN pg_roles p ON p.oid = m.roleid
              WHERE m.member = r.oid AND p.rolname = $2
           ) AS member
      FROM pg_roles r
     WHERE r.rolname = $1`, runtimeRole, platformRole)
  const defaultAcl = await prisma.$queryRawUnsafe<Array<{ count: bigint }>>(`
    SELECT COUNT(*)::bigint AS count
      FROM pg_default_acl a, aclexplode(a.defaclacl) e
     WHERE e.grantee = 0`)

  const byTable = new Map<string, CatalogTable>()
  for (const row of tables) {
    byTable.set(row.table, { table: row.table, rls: row.rls, forced: row.forced, owner: row.owner, policies: [], grants: [] })
  }
  for (const row of policies) {
    byTable.get(row.table)?.policies.push({
      name: row.name,
      permissive: /PERMISSIVE/i.test(row.permissive),
      cmd: row.cmd,
      qual: row.qual,
      withCheck: row.with_check,
    })
  }
  for (const row of grants) {
    byTable.get(row.table)?.grants.push(row.privilege)
  }
  const roleRows: RoleInfo[] = roles.map((row) => ({
    name: row.name, superuser: row.superuser, bypassRls: row.bypassrls, memberOfPlatform: row.member,
  }))
  return { tables: [...byTable.values()], roles: roleRows, defaultAclToPublic: Number(defaultAcl[0]?.count ?? 0) > 0 }
}

async function main() {
  const url = process.env.RLS_RECONCILIATION_DATABASE_URL
  if (!url) {
    console.error('Set RLS_RECONCILIATION_DATABASE_URL to a positively identified disposable or staging database')
    process.exit(1)
  }
  const runtimeRole = process.env.RLS_RUNTIME_ROLE ?? 'barber_app'
  const platformRole = process.env.RLS_PLATFORM_ROLE ?? 'barber_platform'
  const asJson = process.argv.includes('--json')
  const enforce = process.argv.includes('--enforce')
  const prisma = new PrismaClient({ datasources: { db: { url } } })

  try {
    const root = process.cwd()
    const models = classify(parseModels(readFileSync(path.join(root, 'prisma', 'schema.prisma'), 'utf8')))
    const sql = readFileSync(path.join(root, 'prisma', 'rls', 'production-rls.sql'), 'utf8')
    const expected = expectedFromSql(sql, models)
    const catalog = await readCatalog(prisma, runtimeRole, platformRole)
    const findings = compare({ expected, ...catalog, runtimeRole, platformRole })
    const errors = findings.filter((row) => row.severity === 'error')

    if (asJson) {
      console.log(JSON.stringify({
        target: 'RLS_RECONCILIATION_DATABASE_URL',
        runtimeRole,
        platformRole,
        expectedTables: expected.length,
        catalogTables: catalog.tables.length,
        summary: { errors: errors.length, warnings: findings.length - errors.length },
        findings,
      }, null, 2))
    } else if (findings.length === 0) {
      console.log(`Reconciled ${expected.length} expected tables against ${catalog.tables.length} catalog tables: every expected table exists, has RLS and FORCE RLS, carries ${'tenant_isolation/organization_isolation'} reading the right setting with a WITH CHECK, is owned by a migration role, and ${runtimeRole} has no bypass.`)
    } else {
      console.log(`${findings.length} discrepancy${findings.length === 1 ? '' : 'ies'} across ${expected.length} expected tables:\n`)
      for (const row of findings) {
        console.log(`  [${row.severity}] ${row.table} (${row.check})`)
        console.log(`    expected: ${row.expected}`)
        console.log(`    actual:   ${row.actual}`)
        console.log(`    fix:      ${row.remediation}`)
        console.log('')
      }
      console.log(`Errors: ${errors.length}. Warnings: ${findings.length - errors.length}. Nothing was changed.`)
    }

    if (enforce && errors.length > 0) {
      console.error('--enforce set: failing on errors.')
      process.exitCode = 1
    }
  } finally {
    await prisma.$disconnect()
  }
}

if (process.argv[1] && /rls-reconcile\.(ts|js|mts|mjs)$/.test(process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
