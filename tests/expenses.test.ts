import { readFileSync } from 'node:fs'
import {
  confirmedExpenseTotal,
  escapeCsvCell,
  expensesToCsv,
  expenseInputSchema,
  formatAmountMinor,
  parseAmountMinor,
  parseDateOnly,
} from '../src/lib/expenses'

let passed = 0
let failed = 0
function ok(name: string, condition: boolean) {
  if (condition) { passed++; return }
  failed++
  console.error(`FAIL ${name}`)
}

const complete = { enabled: true, completeThrough: new Date('2026-03-31T00:00:00.000Z') }

ok('USD is converted to integer cents without floating-point rounding', parseAmountMinor('19.99', 'USD') === 1999)
ok('JPY is accepted without fractional digits', parseAmountMinor('2000', 'JPY') === 2000)
ok('fractional JPY is rejected', parseAmountMinor('20.5', 'JPY') === null)
ok('unsupported currencies are rejected', parseAmountMinor('2.00', 'ZZZ') === null)
ok('zero, negative and excessive precision amounts are rejected', parseAmountMinor('0', 'USD') === null && parseAmountMinor('-1.00', 'USD') === null && parseAmountMinor('1.001', 'USD') === null)
ok('minor units format back to a stable decimal string', formatAmountMinor(4305, 'USD') === '43.05')
ok('valid leap-day date parses', parseDateOnly('2024-02-29')?.toISOString() === '2024-02-29T00:00:00.000Z')
ok('invalid calendar date is rejected', parseDateOnly('2025-02-29') === null)
ok('timestamps are rejected where a date-only value is required', parseDateOnly('2026-03-31T00:00:00Z') === null)

const valid = {
  category: 'supplies', description: 'Clippers', amount: '129.50', currency: 'USD', expenseDate: '2026-03-31',
  locationId: null, vendor: 'Supply shop', paymentMethod: 'card', referenceNumber: null, notes: null,
}
ok('a well-formed expense passes validation', expenseInputSchema.safeParse(valid).success)
ok('empty descriptions are rejected', !expenseInputSchema.safeParse({ ...valid, description: ' ' }).success)
ok('oversized descriptions are rejected', !expenseInputSchema.safeParse({ ...valid, description: 'x'.repeat(161) }).success)
ok('commissions cannot be duplicated as operating expenses', !expenseInputSchema.safeParse({ ...valid, category: 'commissions' }).success)
ok('wages cannot be duplicated as operating expenses', !expenseInputSchema.safeParse({ ...valid, category: 'payroll wages' }).success)
ok('custom commission liability categories cannot bypass the separation', !expenseInputSchema.safeParse({ ...valid, category: 'Commission liability' }).success)
ok('a custom business category remains possible', expenseInputSchema.safeParse({ ...valid, category: 'Local permit' }).success)

ok('an enabled ledger with owner-confirmed coverage sums USD minor units', confirmedExpenseTotal(complete, [{ amountMinor: 100, currency: 'USD' }, { amountMinor: 250, currency: 'USD' }], new Date('2026-03-31T00:00:00Z')) === 350)
ok('a certified empty ledger is a real zero', confirmedExpenseTotal(complete, [], new Date('2026-03-31T00:00:00Z')) === 0)
ok('missing owner-confirmed coverage is unknown, not zero', confirmedExpenseTotal({ enabled: true, completeThrough: null }, [], new Date('2026-03-31T00:00:00Z')) === null)
ok('disabled expense tracking is unknown, not zero', confirmedExpenseTotal({ enabled: false, completeThrough: complete.completeThrough }, [], new Date('2026-03-31T00:00:00Z')) === null)
ok('stale coverage is unknown', confirmedExpenseTotal(complete, [], new Date('2026-04-01T00:00:00Z')) === null)
ok('failed reads are unknown', confirmedExpenseTotal(complete, null, new Date('2026-03-31T00:00:00Z')) === null)
ok('mixed currencies are never combined', confirmedExpenseTotal(complete, [{ amountMinor: 100, currency: 'USD' }, { amountMinor: 200, currency: 'CAD' }], new Date('2026-03-31T00:00:00Z')) === null)
ok('totals that exceed safe integer precision are unknown', confirmedExpenseTotal(complete, [{ amountMinor: Number.MAX_SAFE_INTEGER, currency: 'USD' }, { amountMinor: 1, currency: 'USD' }], new Date('2026-03-31T00:00:00Z')) === null)

ok('CSV values are quoted and escaped', escapeCsvCell('shop "one"') === '"shop ""one"""')
ok('CSV formula injection is neutralized', escapeCsvCell('=HYPERLINK("https://bad")').startsWith("\"'=HYPERLINK"))
const csv = expensesToCsv([{ expenseDate: new Date('2026-03-31T00:00:00Z'), category: 'supplies', description: '=SUM(1,2)', amountMinor: 200, currency: 'USD', vendor: null, paymentMethod: null, referenceNumber: null }])
ok('CSV export uses a stable header and formula-safe rows', csv.startsWith('"Date","Category"') && csv.includes("' =SUM") === false && csv.includes("'=SUM"))

const schema = readFileSync('prisma/schema.prisma', 'utf8')
const migration = readFileSync('prisma/migrations/20261201100000_business_expenses/migration.sql', 'utf8')
ok('business expense records and completeness settings are first-class schema models', /model BusinessExpense \{/.test(schema) && /model BusinessExpenseSettings \{/.test(schema))
ok('the expense migration is additive and creates no row-level security rules', /CREATE TABLE "BusinessExpense"/.test(migration) && /CREATE TABLE "BusinessExpenseSettings"/.test(migration) && !/^\s*DROP\s+/im.test(migration) && !/ENABLE ROW LEVEL SECURITY|CREATE POLICY/i.test(migration))
ok('indexes support business, date, location, category, and archive queries', /BusinessExpense_businessId_expenseDate_idx/.test(migration) && /BusinessExpense_businessId_locationId_expenseDate_idx/.test(migration) && /BusinessExpense_businessId_category_expenseDate_idx/.test(migration) && /BusinessExpense_businessId_archivedAt_expenseDate_idx/.test(migration))

const listRoute = readFileSync('src/app/api/dashboard/expenses/route.ts', 'utf8')
const detailRoute = readFileSync('src/app/api/dashboard/expenses/[id]/route.ts', 'utf8')
ok('all expense endpoints use server-resolved owner identity', (listRoute.match(/requireOwner\(\)/g)?.length ?? 0) >= 3 && (detailRoute.match(/requireOwner\(\)/g)?.length ?? 0) === 3)
ok('list, detail, update and archive queries scope by businessId', /where:\s*\{\s*businessId,/.test(listRoute) && (detailRoute.match(/businessId/g)?.length ?? 0) >= 8)
ok('location writes validate location and business together', listRoute.includes('id: input.locationId, businessId') && detailRoute.includes('id: input.locationId, businessId'))
ok('expense totals aggregate every matching row by currency, independently of the capped list', listRoute.includes('businessExpense.groupBy') && listRoute.includes("by: ['currency']") && listRoute.includes('take: 500'))
ok('CSV export is date-bounded and includes all rows in the selected range', listRoute.includes('if (isCsv && (!from || !to))') && listRoute.includes('400 * 86_400_000') && listRoute.includes('...(isCsv ? {} : { take: 500 })'))
ok('updates and archives use optimistic version checks', detailRoute.includes('archivedAt: null, version') && detailRoute.includes('version: { increment: 1 }'))
ok('every financial write and audit entry share a transaction', listRoute.includes('prisma.$transaction') && detailRoute.includes('prisma.$transaction') && detailRoute.includes("action: 'BUSINESS_EXPENSE_UPDATED'"))
ok('changing the ledger invalidates owner-certified completeness', listRoute.includes('completeThrough: null') && detailRoute.includes('completeThrough: null'))
ok('no receipt URL or public object path is accepted from the client', !listRoute.includes('receiptUrl') && !detailRoute.includes('receiptUrl'))

console.log(`\nExpense tests: ${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
