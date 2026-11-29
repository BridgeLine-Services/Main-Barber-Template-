import { z } from 'zod'

const timestamp = z.string().datetime({ offset: true })
const nonnegative = z.number().finite().nonnegative()

export const timeClockBoardRowSchema = z.object({
  barberId: z.string().min(1),
  barberName: z.string().min(1),
  state: z.enum(['IN', 'BREAK', 'OUT']),
  since: timestamp.nullable(),
  todayHours: nonnegative,
  eligible: z.boolean(),
})

export const timeClockReportRowSchema = z.object({
  barberId: z.string().min(1),
  barberName: z.string().min(1),
  dayHours: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), nonnegative),
  regularHours: nonnegative,
  dailyOvertimeHours: nonnegative,
  weeklyOvertimeHours: nonnegative,
  overtimeHours: nonnegative,
  totalHours: nonnegative,
  openShift: z.boolean(),
  entryCount: z.number().int().nonnegative(),
})

export const timeClockTotalsSchema = z.object({
  regularHours: nonnegative,
  dailyOvertimeHours: nonnegative,
  weeklyOvertimeHours: nonnegative,
  overtimeHours: nonnegative,
  totalHours: nonnegative,
})

const revisionSchema = z.object({
  id: z.string().min(1),
  field: z.string().min(1),
  reason: z.string(),
  changedByName: z.string().min(1),
  changedByEmail: z.string(),
  originalValue: z.string(),
  newValue: z.string(),
  createdAt: timestamp,
})

export const timeClockEntryRowSchema = z.object({
  id: z.string().min(1),
  barberId: z.string().min(1),
  barber: z.object({ name: z.string().min(1) }),
  clockInAt: timestamp,
  clockOutAt: z.union([timestamp, z.null()]),
  breakMinutes: z.number().int().nonnegative(),
  notes: z.union([z.string(), z.null()]),
  revisions: z.array(revisionSchema),
}).refine((entry) => 'clockOutAt' in entry && 'notes' in entry)
  .transform((entry) => ({ ...entry, clockOutAt: entry.clockOutAt ?? null, notes: entry.notes ?? null }))

export const ownerBoardResponseSchema = z.object({ board: z.array(timeClockBoardRowSchema) })
export const ownerReportResponseSchema = z.object({
  barbers: z.array(timeClockReportRowSchema),
  totals: timeClockTotalsSchema,
})
export const ownerEntriesResponseSchema = z.object({ entries: z.array(timeClockEntryRowSchema) })
export const barberOptionsResponseSchema = z.union([
  z.array(z.object({ id: z.string().min(1), name: z.string().min(1) })),
  z.object({ barbers: z.array(z.object({ id: z.string().min(1), name: z.string().min(1) })) }),
])

export const myTimeClockResponseSchema = z.object({
  available: z.literal(true),
  timezone: z.string().min(1),
  state: z.enum(['IN', 'BREAK', 'OUT']),
  since: z.union([timestamp, z.null()]),
  todayBreakMinutes: z.number().int().nonnegative(),
  summary: z.array(z.object({
    preset: z.enum(['today', 'week', 'payperiod']),
    from: timestamp,
    to: timestamp,
    totalHours: nonnegative,
    regularHours: nonnegative,
    overtimeHours: nonnegative,
    openShift: z.boolean(),
  })).length(3),
  entries: z.array(z.object({
    id: z.string().min(1),
    clockInAt: timestamp,
    clockOutAt: z.union([timestamp, z.null()]),
    breakMinutes: z.number().int().nonnegative(),
  })),
}).refine((data) => 'since' in data && data.entries.every((entry) => 'clockOutAt' in entry))
  .transform((data) => ({
    ...data,
    since: data.since ?? null,
    entries: data.entries.map((entry) => ({ ...entry, clockOutAt: entry.clockOutAt ?? null })),
  }))

export type DashboardRequestResult<T> =
  | { success: true; data: T }
  | { success: false }

export type DashboardFetcher = (url: string) => Promise<{
  ok: boolean
  json: () => Promise<unknown>
}>

export async function fetchDashboardJson<T>(
  url: string,
  schema: z.ZodType<T>,
  fetcher: DashboardFetcher = (requestUrl) => fetch(requestUrl),
): Promise<DashboardRequestResult<T>> {
  try {
    const response = await fetcher(url)
    if (!response.ok) return { success: false }
    const parsed = schema.safeParse(await response.json())
    return parsed.success ? { success: true, data: parsed.data } : { success: false }
  } catch {
    return { success: false }
  }
}
