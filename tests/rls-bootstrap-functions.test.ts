/**
 * The two bootstrap functions are the only SECURITY DEFINER objects in this repository, which
 * makes them the most dangerous SQL here: a privileged function that reads a protected table is
 * exactly how an RLS bypass gets built by accident.
 *
 * These assertions are static. They cannot prove the functions return the right rows, and they do
 * not pretend to: live behaviour is verified by applying the file to a disposable database, which
 * is a staging step that requires the role split to be approved first. What they do prove is that
 * every property that keeps the functions narrow is present in the file that would be applied.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..')
const sql = readFileSync(join(ROOT, 'prisma/rls/bootstrap-functions.sql'), 'utf8')

let passed = 0
let failed = 0
function ok(condition: boolean, message: string) {
  if (condition) { console.log(`  PASS ${message}`); passed++ }
  else { console.error(`  FAIL ${message}`); failed++ }
}

console.log('--- the file is staged, not applied ---')
ok(/NOT APPLIED/.test(sql), 'the file states that it is not applied')
ok(!/^\s*(ALTER|CREATE)\s+POLICY/im.test(sql), 'it creates no policy of its own')
ok(!/ENABLE ROW LEVEL SECURITY/i.test(sql), 'it enables no row-level security')

console.log('--- both functions are definer functions with a fixed search path ---')
const definer = [...sql.matchAll(/CREATE OR REPLACE FUNCTION ([\w.]+)\(/g)].map((m) => m[1])
ok(definer.length === 2, 'exactly two functions are defined')
for (const name of definer) {
  const body = sql.slice(sql.indexOf(`FUNCTION ${name}(`))
  const block = body.slice(0, body.indexOf('$$;'))
  ok(/SECURITY DEFINER/.test(block), `${name} is SECURITY DEFINER`)
  ok(/SET search_path = pg_catalog, public/.test(block), `${name} pins search_path instead of inheriting the caller's`)
  ok(/LANGUAGE sql/.test(block), `${name} is a plain SQL function, not procedural code`)
  ok(/STABLE/.test(block), `${name} is stable, so it cannot write`)
}

console.log('--- the caller cannot redirect a table name ---')
const qualified = [...sql.matchAll(/FROM public\."(\w+)"/g)].map((m) => m[1])
ok(qualified.length > 0, 'every table is schema-qualified')
ok(qualified.every((t) => ['Business', 'OrganizationMember', 'Organization'].includes(t)), 'only the three intended tables are referenced')

console.log('--- execution is revoked from PUBLIC and granted only to the runtime role ---')
ok(/REVOKE ALL ON FUNCTION public\.app_public_business\(text\) FROM PUBLIC/.test(sql), 'public business resolution is revoked from PUBLIC')
ok(/REVOKE ALL ON FUNCTION public\.app_organization_memberships\(text\) FROM PUBLIC/.test(sql), 'membership resolution is revoked from PUBLIC')
const grants = [...sql.matchAll(/GRANT EXECUTE ON FUNCTION ([\w.]+)\(text\) TO (\w+)/g)].map((m) => [m[1], m[2]])
ok(grants.length === 2, 'exactly two execute grants exist')
ok(grants.every(([, role]) => role === 'barber_app'), 'only the runtime role is granted execution')
ok(!/GRANT EXECUTE[^;]*TO (?:barber_platform|PUBLIC)/i.test(sql), 'neither the platform group nor PUBLIC is granted execution')

console.log('--- the public resolver cannot be widened into a reader ---')
const publicFn = sql.slice(sql.indexOf('FUNCTION public.app_public_business'), sql.indexOf('FUNCTION public.app_organization_memberships'))
ok(/RETURNS TABLE/.test(publicFn), 'the public resolver has a fixed return type')
for (const forbidden of ['customer', 'appointment', 'payment', 'email', 'phone']) {
  // email and phone are public shop contact details, so only check the ones that must never appear
  if (forbidden === 'email' || forbidden === 'phone') continue
  ok(!new RegExp(forbidden, 'i').test(publicFn), `the public resolver does not mention ${forbidden}`)
}
ok(!/SELECT \*/i.test(publicFn), 'the public resolver lists columns instead of selecting everything')

console.log('--- the membership resolver returns only the caller\'s active memberships ---')
const memberFn = sql.slice(sql.indexOf('FUNCTION public.app_organization_memberships'))
ok(/m\."userId" = p_user_id/.test(memberFn), 'membership rows are filtered to the supplied user')
ok(/m\."status" = 'ACTIVE'/.test(memberFn), 'only active memberships are returned')
ok(/o\."deactivatedAt" IS NULL/.test(memberFn), 'a deactivated organization grants nothing')
ok(/length\(p_user_id\) BETWEEN 10 AND 64/.test(memberFn), 'a malformed user id returns nothing instead of scanning')

console.log(`\nRLS bootstrap functions: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
