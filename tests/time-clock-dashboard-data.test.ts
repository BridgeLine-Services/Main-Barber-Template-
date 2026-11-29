import { z } from 'zod'
import {
  fetchDashboardJson,
  myTimeClockResponseSchema,
  type DashboardFetcher,
} from '../src/lib/time-clock-dashboard-data'

const countSchema = z.object({ count: z.number().int().nonnegative() })

let passed = 0
let failed = 0
function assert(condition: boolean, message: string) {
  if (condition) {
    passed++
    console.log(`  PASS ${message}`)
  } else {
    failed++
    console.error(`  FAIL ${message}`)
  }
}

async function main() {
  const successFetcher: DashboardFetcher = async () => ({
    ok: true,
    json: async () => ({ count: 3 }),
  })
  const success = await fetchDashboardJson('/report', countSchema, successFetcher)
  assert(success.success && success.data.count === 3, 'successful section data is preserved')

  const rejectedFetcher: DashboardFetcher = async () => {
    throw new Error('sensitive upstream detail')
  }
  const rejected = await fetchDashboardJson('/board', countSchema, rejectedFetcher)
  assert(!rejected.success, 'a network failure becomes a section failure instead of rejecting')
  assert(!JSON.stringify(rejected).includes('sensitive upstream detail'), 'upstream details are not exposed to the UI')

  const failedResponse = await fetchDashboardJson('/entries', countSchema, async () => ({
    ok: false,
    json: async () => ({ error: 'private server detail' }),
  }))
  assert(!failedResponse.success, 'an unsuccessful HTTP response becomes a section failure')

  const malformedResponse = await fetchDashboardJson('/filters', countSchema, async () => ({
    ok: true,
    json: async () => { throw new Error('invalid response') },
  }))
  assert(!malformedResponse.success, 'an unreadable response becomes a section failure')

  const invalidShape = await fetchDashboardJson('/invalid-shape', countSchema, async () => ({
    ok: true,
    json: async () => ({ count: '3' }),
  }))
  assert(!invalidShape.success, 'a successful response with the wrong field type is unavailable')

  const missingField = await fetchDashboardJson('/missing-field', countSchema, async () => ({
    ok: true,
    json: async () => ({}),
  }))
  assert(!missingField.success, 'a successful response with a missing required field is unavailable')

  const completeMyData = {
    available: true as const,
    timezone: 'America/Los_Angeles',
    state: 'OUT' as const,
    since: null,
    todayBreakMinutes: 0,
    summary: ['today', 'week', 'payperiod'].map((preset) => ({
      preset,
      from: '2026-10-05T07:00:00.000Z',
      to: '2026-10-12T07:00:00.000Z',
      totalHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      openShift: false,
    })),
    entries: [],
  }
  assert(myTimeClockResponseSchema.safeParse(completeMyData).success, 'complete self-service clock data validates')
  assert(!myTimeClockResponseSchema.safeParse({ ...completeMyData, entries: [{ id: 'shift', clockInAt: 'invalid', clockOutAt: null, breakMinutes: 0 }] }).success, 'an invalid timestamp invalidates barber shift data')
  const missingClockState = { ...completeMyData } as Record<string, unknown>
  delete missingClockState.state
  assert(!myTimeClockResponseSchema.safeParse(missingClockState).success, 'missing clock state is not normalized into an OUT state')

  const [unavailableSection, healthySection] = await Promise.all([
    fetchDashboardJson('/unavailable', countSchema, rejectedFetcher),
    fetchDashboardJson('/healthy', countSchema, successFetcher),
  ])
  assert(!unavailableSection.success && healthySection.success && healthySection.data.count === 3, 'one failed section does not discard a healthy section')

  console.log(`\nTime clock dashboard requests: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

void main()
