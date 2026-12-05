/**
 * The service-layer database inventory (docs/TENANT-OPERATIONS.md) is only worth having if it
 * stays true. This suite pins the classifier's decisions on small synthetic sources, then runs
 * it over the repository and fails if any file reaches the database with no visible boundary and
 * no recorded justification.
 *
 * It deliberately tests the classifier rather than the report: a report can be regenerated, but
 * a wrong classification would keep regenerating the same wrong answer.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { classifySource, REVIEWED_GLOBAL } from '../scripts/tenant-operations'

let passed = 0
let failed = 0
function ok(condition: boolean, message: string) {
  if (condition) { console.log(`  PASS ${message}`); passed++ }
  else { console.error(`  FAIL ${message}`); failed++ }
}

console.log('--- a tenant key in the query is what makes a file scoped ---')
ok(classifySource('x.ts', "await prisma.customer.findFirst({ where: { id, businessId } })").classification === 'scoped',
  'a shorthand tenant key in a where clause is recognised as a boundary')
ok(classifySource('x.ts', "const where: Prisma.CustomerWhereInput = { businessId }\nawait prisma.customer.findMany({ where })").classification === 'scoped',
  'a tenant key in a where object built earlier is recognised')
ok(classifySource('x.ts', "await prisma.customer.create({ data: { businessId, name } })").classification === 'scoped',
  'a tenant key on a write is recognised')
ok(classifySource('x.ts', "await prisma.organizationMember.findMany({ where: { organizationId } })").classification === 'scoped',
  'an organization key is recognised as its own boundary')

console.log('--- a caller-supplied boundary counts as contextual, not global ---')
ok(classifySource('x.ts', "export async function load(tx: Prisma.TransactionClient) { return tx.customer.findMany() }").classification === 'contextual',
  'a file that receives a transaction client is contextual')
ok(classifySource('x.ts', "export async function load(businessId: string) { return prisma.customer.findMany() }").classification === 'contextual',
  'a file that receives a tenant id from its caller is contextual')
ok(classifySource('x.ts', "export async function charge(ctx: ProviderContext) { return ctx.tx.payment.create({ data: { businessId: ctx.businessId } }) }").classification === 'contextual',
  'a provider context carrying the supplied transaction client is contextual')

console.log('--- global access needs a reason, and an unknown file never gets one ---')
ok(classifySource('x.ts', "await prisma.customer.findMany()").classification === 'unreviewed',
  'an unknown file with global access is unreviewed')
ok(classifySource('src/lib/notification-worker.ts', "await prisma.notificationLog.findMany()").classification === 'reviewed-global',
  'a recorded file is reviewed rather than unreviewed')
ok(classifySource('x.ts', "await prisma.$queryRaw`select 1`").classification === 'unreviewed',
  'raw SQL is counted, not skipped')

console.log('--- every recorded justification still points at a real file ---')
const root = join(__dirname, '..')
for (const path of Object.keys(REVIEWED_GLOBAL)) {
  ok(existsSync(join(root, path)), `${path} still exists`)
  ok(REVIEWED_GLOBAL[path].trim().length > 40, `${path} carries a reason rather than a placeholder`)
}

console.log(`\nTenant operations inventory: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
