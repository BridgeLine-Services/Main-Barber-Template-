let passed = 0
let failed = 0
function ok(condition: boolean, message: string) {
  if (condition) { console.log(`  PASS ${message}`); passed++ }
  else { console.error(`  FAIL ${message}`); failed++ }
}

async function main() {
  process.env.NEXTAUTH_SECRET = 'ci-only-date-validation-test-secret'
  const { parseCalendarDateOnly } = await import('../src/lib/validation')
  const { dateKey, createReportSchema } = await import('../src/app/api/dashboard/payroll/reports/route')

  ok(parseCalendarDateOnly('2026-12-04')?.toISOString() === '2026-12-04T00:00:00.000Z', 'valid date is accepted')
  ok(parseCalendarDateOnly('2028-02-29') !== null, 'valid leap day is accepted')
  ok(parseCalendarDateOnly('2026-13-04') === null, 'invalid month is rejected')
  ok(parseCalendarDateOnly('2026-12-32') === null, 'invalid day is rejected')
  ok(parseCalendarDateOnly('2026-02-29') === null, 'impossible calendar date is rejected')
  ok(parseCalendarDateOnly('2026-12-4') === null, 'incorrect format is rejected')
  ok(dateKey.safeParse('2026-12-04').success, 'route date schema accepts a valid date')
  ok(!dateKey.safeParse('2026-02-29').success, 'route date schema rejects an impossible date')
  ok(createReportSchema.safeParse({ anchor: '2026-12-04' }).success, 'anchor report shape is accepted')
  ok(!createReportSchema.safeParse({ anchor: '2026-12-4' }).success, 'malformed anchor report shape is rejected')
  ok(createReportSchema.safeParse({ from: '2026-12-01', to: '2026-12-04' }).success, 'valid custom range shape is accepted')
  ok(!createReportSchema.safeParse({ from: '2026-12-04', to: '2026-12-01' }).success, 'route schema rejects reversed range shape')
  ok(!createReportSchema.safeParse(null).success, 'missing body is rejected')

  console.log(`\nPayroll route date validation: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main()
