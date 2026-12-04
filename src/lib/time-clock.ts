/**
 * Barber Time Clock — core domain library.
 *
 * OPTIONAL shop feature, owner-controlled end to end:
 *   - TimeClockSettings.enabled is the OWNER's master switch. OFF hides all
 *     time-clock UI and blocks new clock-in/out records server-side; it
 *     never deletes or hides historical entries (payroll history survives).
 *     Scheduling, appointments, and commissions continue independently.
 *   - Authorized barbers (owner-managed BarberTimeClockAccess) clock in/out
 *     and take breaks; every transition is validated so a client crash can
 *     never create duplicate clock-ins, clock-outs, or overlapping breaks.
 *   - Owner corrections NEVER rewrite values silently: each changed field
 *     appends an immutable TimeClockEntryRevision (original → new, who,
 *     when, why).
 *   - Overtime rules are shop DATA (daily/weekly thresholds, 0 = disabled),
 *     never hard-coded. The system produces payroll-ready data only — it
 *     never creates payroll payments.
 *
 * All queries are businessId-scoped (tenant isolation is also enforced by
 * Postgres RLS; this keeps application reads scoped too).
 */
import { prisma } from '@/lib/prisma'
import { withTenant } from '@/lib/tenant-context'
import { DateTime } from 'luxon'
import type { Barber, PayPeriodType, Prisma, TimeClockSettings } from '@prisma/client'

// ─── Settings ──────────────────────────────────────────────────────────────

/** Shop-level settings, lazily created with the documented defaults. */
export async function getTimeClockSettings(businessId: string): Promise<TimeClockSettings> {
  // Read-then-create in one transaction: two first visits at the same moment must not race to
  // create the settings row twice.
  return withTenant(businessId, async (tx) => {
    const existing = await tx.timeClockSettings.findUnique({ where: { businessId } })
    if (existing) return existing
    return tx.timeClockSettings.create({ data: { businessId } })
  })
}

/** Owner (or platform owner) manages time clock configuration & reports. */
export function canManageTimeClock(role: string): boolean {
  return role === 'OWNER' || role === 'PLATFORM_OWNER'
}

/** Per-barber access row, lazily created with the defaults (eligible, no
 *  team view). A missing row means the barber's default state. */
export async function getBarberAccess(businessId: string, barberId: string) {
  const existing = await withTenant(businessId, (tx) => tx.barberTimeClockAccess.findUnique({ where: { barberId } }))
  if (existing) {
    if (existing.businessId === businessId) return existing
    return { ...existing, eligible: false, canViewTeamRecords: false }
  }
  // Default row: eligible=true, canViewTeamRecords=false. Not created
  // eagerly — the owner only creates rows to CHANGE someone's defaults.
  return {
    id: null,
    businessId,
    barberId,
    eligible: true,
    canViewTeamRecords: false,
    createdAt: null,
    updatedAt: null,
  }
}

// ─── Date ranges (shop timezone) ───────────────────────────────────────────

const dayInTz = (now: Date, tz: string) =>
  DateTime.fromJSDate(now, { zone: tz }).toISODate()!

/** Convert the start of a local calendar day to its UTC instant. */
const startOfDayUtc = (date: Date, tz: string) =>
  DateTime.fromJSDate(date, { zone: tz }).startOf('day').toUTC().toJSDate()

const addCalendarDays = (date: Date, days: number, tz: string) =>
  DateTime.fromJSDate(date, { zone: tz }).plus({ days }).toUTC().toJSDate()

/** Monday-based start of the local week containing `now` (UTC instant). */
export function startOfWeekUtc(now: Date, tz: string): Date {
  return DateTime.fromJSDate(now, { zone: tz }).startOf('week').toUTC().toJSDate()
}

/**
 * Pay-period range [from, to) containing `now`, in shop tz.
 * WEEKLY: Monday→Sunday. BIWEEKLY: two-week periods anchored on the
 * settings' payPeriodAnchorDate (any Monday); periods count forward from
 * it, so every shop gets stable, gapless pay periods.
 */
export function payPeriodRange(settings: TimeClockSettings, now: Date, tz: string): { from: Date; to: Date } {
  const weekStart = startOfWeekUtc(now, tz)
  const type: PayPeriodType = settings.payPeriodType ?? 'WEEKLY'
  if (type === 'WEEKLY') {
    return { from: weekStart, to: addCalendarDays(weekStart, 7, tz) }
  }
  // Persisted anchor dates are calendar dates; compare them as date keys so
  // a DST week does not shift the biweekly period by an hour.
  const anchorDate = DateTime.fromJSDate(settings.payPeriodAnchorDate, { zone: 'utc' }).startOf('day')
  const anchorMonday = anchorDate.minus({ days: anchorDate.weekday - 1 })
  const currentMonday = DateTime.fromJSDate(now, { zone: tz }).startOf('day').minus({ days: DateTime.fromJSDate(now, { zone: tz }).weekday - 1 })
  const weeks = Math.floor(currentMonday.diff(anchorMonday, 'days').days / 7)
  const periodStart = anchorMonday.plus({ days: Math.floor(weeks / 2) * 14 })
  const from = DateTime.fromISO(periodStart.toISODate()!, { zone: tz }).startOf('day').toUTC().toJSDate()
  return { from, to: addCalendarDays(from, 14, tz) }
}

/** today | week | payperiod ranges for dashboard + barber self-view. */
export function timeClockRange(
  preset: string,
  settings: TimeClockSettings,
  now: Date,
  tz: string
): { from: Date; to: Date } {
  if (preset === 'today') {
    const from = startOfDayUtc(now, tz)
    return { from, to: addCalendarDays(from, 1, tz) }
  }
  if (preset === 'week') {
    const from = startOfWeekUtc(now, tz)
    return { from, to: addCalendarDays(from, 7, tz) }
  }
  if (preset === 'payperiod') return payPeriodRange(settings, now, tz)
  throw new Error('preset must be today | week | payperiod')
}

// ─── Hours & overtime math (pure functions) ─────────────────────────────────

export interface EntryLike {
  clockInAt: Date
  clockOutAt: Date | null
  breakMinutes: number
}

/** Worked hours of one entry: clock span minus closed break minutes.
 *  Open entries count up to `now` (missing clock-out handling: the shift
 *  keeps accruing until the owner corrects it or the barber clocks out). */
export function entryHours(entry: EntryLike, now: Date): number {
  const clockIn = entry.clockInAt?.getTime()
  const clockOut = entry.clockOutAt?.getTime()
  const current = now.getTime()
  if (!Number.isFinite(clockIn) || !Number.isFinite(current) || clockIn > current) {
    throw new RangeError('Time entry has an invalid or future clock-in timestamp.')
  }
  if (entry.clockOutAt && (!Number.isFinite(clockOut) || clockOut! < clockIn || clockOut! > current)) {
    throw new RangeError('Time entry has an invalid clock-out timestamp.')
  }
  if (!Number.isInteger(entry.breakMinutes) || entry.breakMinutes < 0) {
    throw new RangeError('Time entry has invalid break minutes.')
  }
  const end = entry.clockOutAt ?? now
  const spanMinutes = (end.getTime() - clockIn) / 60_000
  if (entry.breakMinutes > spanMinutes) {
    throw new RangeError('Recorded break time exceeds the shift duration.')
  }
  return (spanMinutes - entry.breakMinutes) / 60
}

/** Daily overtime split for one day's total hours (pure).
 *  threshold 0 = daily OT disabled → everything regular. */
export function dailyOvertimeSplit(hours: number, dailyThreshold: number): { regular: number; overtime: number } {
  if (!Number.isFinite(hours) || hours < 0 || !Number.isFinite(dailyThreshold) || dailyThreshold < 0) {
    throw new RangeError('Hours and daily overtime threshold must be finite, non-negative numbers.')
  }
  if (dailyThreshold === 0) return { regular: hours, overtime: 0 }
  const overtime = Math.max(0, hours - dailyThreshold)
  return { regular: hours - overtime, overtime }
}

/**
 * Combined daily + weekly overtime for a set of per-day hour totals
 * (pure). Weekly OT counts hours beyond the weekly threshold that were
 * NOT already flagged as daily OT (no double counting).
 * 0-threshold disables the respective rule.
 */
export function overtimeTotals(
  dayHours: number[],
  dailyThreshold: number,
  weeklyThreshold: number
): { regular: number; dailyOvertime: number; weeklyOvertime: number; overtime: number; total: number } {
  if (!Array.isArray(dayHours) || dayHours.some((hours) => !Number.isFinite(hours) || hours < 0) || !Number.isFinite(weeklyThreshold) || weeklyThreshold < 0) {
    throw new RangeError('Daily hours and weekly overtime threshold must be finite, non-negative numbers.')
  }
  let regular = 0
  let dailyOvertime = 0
  for (const h of dayHours) {
    const split = dailyOvertimeSplit(h, dailyThreshold)
    regular += split.regular
    dailyOvertime += split.overtime
  }
  // weekly OT counts hours beyond the weekly threshold that were NOT
  // already flagged as daily OT — and moves them out of regular, so
  // regular + overtime always equals total hours (no double counting).
  const gross = regular + dailyOvertime
  let weeklyOvertime = 0
  if (weeklyThreshold > 0 && gross > weeklyThreshold) {
    weeklyOvertime = Math.max(0, gross - weeklyThreshold - dailyOvertime)
  }
  regular = gross - dailyOvertime - weeklyOvertime
  const overtime = dailyOvertime + weeklyOvertime
  return { regular, dailyOvertime, weeklyOvertime, overtime, total: gross }
}

// ─── Report aggregation ─────────────────────────────────────────────────────

export interface ReportEntry extends EntryLike {
  id: string
  barberId: string
  barberName: string
}

export interface BarberHoursSummary {
  barberId: string
  barberName: string
  /** shop-tz day totals (YYYY-MM-DD → hours) used for overtime */
  dayHours: Record<string, number>
  regularHours: number
  dailyOvertimeHours: number
  weeklyOvertimeHours: number
  overtimeHours: number
  totalHours: number
  openShift: boolean
  entryCount: number
}

/**
 * Aggregate entries per barber over [from, to) with daily + weekly overtime
 * (thresholds from settings). Grouping days in the shop timezone keeps a
 * 22:00–02:00 shift on one day for overtime purposes.
 */
export function buildHoursReport(
  entries: ReportEntry[],
  settings: TimeClockSettings,
  tz: string,
  from: Date,
  to: Date,
  now: Date
): BarberHoursSummary[] {
  const byBarber = new Map<string, BarberHoursSummary>()
  for (const e of entries) {
    let sum = byBarber.get(e.barberId)
    if (!sum) {
      sum = {
        barberId: e.barberId,
        barberName: e.barberName,
        dayHours: {},
        regularHours: 0,
        dailyOvertimeHours: 0,
        weeklyOvertimeHours: 0,
        overtimeHours: 0,
        totalHours: 0,
        openShift: false,
        entryCount: 0,
      }
      byBarber.set(e.barberId, sum)
    }
    sum.entryCount++
    if (!e.clockOutAt) sum.openShift = true
    const dayKey = dayInTz(e.clockInAt, tz)
    sum.dayHours[dayKey] = (sum.dayHours[dayKey] ?? 0) + entryHours(e, now)
  }
  const daily = settings.dailyOvertimeThresholdHours
  const weekly = settings.weeklyOvertimeThresholdHours
  for (const sum of byBarber.values()) {
    const totals = overtimeTotals(Object.values(sum.dayHours), daily, weekly)
    sum.regularHours = round2(totals.regular)
    sum.dailyOvertimeHours = round2(totals.dailyOvertime)
    sum.weeklyOvertimeHours = round2(totals.weeklyOvertime)
    sum.overtimeHours = round2(totals.overtime)
    sum.totalHours = round2(totals.total)
  }
  return [...byBarber.values()]
}

const round2 = (n: number) => Math.round(n * 100) / 100

// ─── CSV export (payroll-ready data, never payments) ───────────────────────

export const TIME_CLOCK_CSV_HEADER =
  'Barber,Date,Clock In,Break Start,Break End,Clock Out,Regular Hours,Overtime Hours,Total Hours'

const csvCell = (v: string | null | undefined) => {
  const s = v ?? ''
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const hoursCell = (n: number) => (Math.round(n * 100) / 100).toFixed(2)

export interface CsvEntry extends ReportEntry {
  breaks: { startedAt: Date; endedAt: Date | null }[]
}

/**
 * Payroll-ready CSV rows: one CLOSED entry per line (open shifts have no
 * clock-out yet and stay out of payroll exports until corrected/closed).
 * Multi-break shifts export the FIRST break start and LAST break end; all
 * closed break minutes are already deducted from hours. Per-entry overtime
 * uses the DAILY rule only (weekly OT is reported in the dashboard
 * aggregates). Times are ISO-8601 UTC.
 */
export function timeClockCsv(entries: CsvEntry[], settings: TimeClockSettings, tz = 'UTC'): string {
  const lines = [TIME_CLOCK_CSV_HEADER]
  for (const e of entries) {
    if (!e.clockOutAt) continue
    const hours = entryHours(e, new Date())
    const { regular, overtime } = dailyOvertimeSplit(hours, settings.dailyOvertimeThresholdHours)
    const closedBreaks = e.breaks.filter((b) => b.endedAt)
    const breakStart = closedBreaks.length ? closedBreaks[0].startedAt.toISOString() : ''
    const breakEnd = closedBreaks.length ? closedBreaks[closedBreaks.length - 1].endedAt!.toISOString() : ''
    lines.push(
      [
        csvCell(e.barberName),
        csvCell(dayInTz(e.clockInAt, tz)),
        e.clockInAt.toISOString(),
        breakStart,
        breakEnd,
        e.clockOutAt.toISOString(),
        hoursCell(regular),
        hoursCell(overtime),
        hoursCell(hours),
      ].join(',')
    )
  }
  return lines.join('\n')
}

// ─── Clock state transitions (validated, transactional) ─────────────────────

/** Typed domain error so routes can map to precise status codes. */
export class TimeClockError extends Error {
  code:
    | 'TIME_CLOCK_DISABLED'
    | 'BARBER_NOT_ELIGIBLE'
    | 'ALREADY_CLOCKED_IN'
    | 'NOT_CLOCKED_IN'
    | 'BREAK_ALREADY_ACTIVE'
    | 'NO_ACTIVE_BREAK'
    | 'INVALID_TIME'
  constructor(code: TimeClockError['code'], message: string) {
    super(message)
    this.code = code
  }
}

async function withBarberClockLock<T>(
  businessId: string,
  barberId: string,
  action: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  // The lock and the work it protects must share one transaction, and that transaction is the
  // shop's tenant transaction: the lock is taken first so concurrent clock-ins for the same barber
  // queue rather than both reading "no open shift".
  return withTenant(businessId, async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${businessId}), hashtext(${barberId}))::text`
    return action(tx)
  })
}

async function requireOpenEntry(tx: Prisma.TransactionClient, businessId: string, barberId: string) {
  const entry = await tx.timeClockEntry.findFirst({
    where: { businessId, barberId, clockOutAt: null },
    orderBy: { clockInAt: 'desc' },
  })
  if (!entry) throw new TimeClockError('NOT_CLOCKED_IN', 'No open shift: clock in first.')
  return entry
}

/** Clock in. The transaction-scoped advisory lock serializes concurrent
 * requests for one barber before checking for an existing open shift. */
export async function clockIn(businessId: string, barberId: string, at: Date) {
  if (!Number.isFinite(at.getTime())) throw new TimeClockError('INVALID_TIME', 'Clock-in time is invalid.')
  const settings = await getTimeClockSettings(businessId)
  if (!settings.enabled) throw new TimeClockError('TIME_CLOCK_DISABLED', 'Time clock is off.')
  const [access, barber] = await Promise.all([
    getBarberAccess(businessId, barberId),
    withTenant(businessId, (tx) => tx.barber.findFirst({ where: { id: barberId, businessId, isActive: true }, select: { id: true } })),
  ])
  if (!access.eligible || !barber) throw new TimeClockError('BARBER_NOT_ELIGIBLE', 'Not authorized for the time clock.')
  return withBarberClockLock(businessId, barberId, async (tx) => {
    const open = await tx.timeClockEntry.findFirst({ where: { businessId, barberId, clockOutAt: null } })
    if (open) throw new TimeClockError('ALREADY_CLOCKED_IN', 'Already clocked in.')
    return tx.timeClockEntry.create({ data: { businessId, barberId, clockInAt: at } })
  })
}

/** Clock out and close any running break in one serialized transaction. */
export async function clockOut(businessId: string, barberId: string, at: Date) {
  if (!Number.isFinite(at.getTime())) throw new TimeClockError('INVALID_TIME', 'Clock-out time is invalid.')
  const settings = await getTimeClockSettings(businessId)
  if (!settings.enabled) throw new TimeClockError('TIME_CLOCK_DISABLED', 'Time clock is off.')
  return withBarberClockLock(businessId, barberId, async (tx) => {
    const entry = await requireOpenEntry(tx, businessId, barberId)
    if (at < entry.clockInAt) throw new TimeClockError('INVALID_TIME', 'Clock-out cannot be before clock-in.')
    const openBreak = await tx.timeClockBreak.findFirst({ where: { entryId: entry.id, endedAt: null } })
    let breakMinutes = entry.breakMinutes
    if (openBreak) {
      if (at < openBreak.startedAt) throw new TimeClockError('INVALID_TIME', 'Clock-out cannot be before the active break started.')
      await tx.timeClockBreak.update({ where: { id: openBreak.id }, data: { endedAt: at } })
      breakMinutes += (at.getTime() - openBreak.startedAt.getTime()) / 60_000
    }
    return tx.timeClockEntry.update({
      where: { id: entry.id },
      data: { clockOutAt: at, breakMinutes: Math.round(breakMinutes) },
    })
  })
}

/** Start one break at a time; the barber lock prevents simultaneous starts. */
export async function startBreak(businessId: string, barberId: string, at: Date) {
  if (!Number.isFinite(at.getTime())) throw new TimeClockError('INVALID_TIME', 'Break start time is invalid.')
  const settings = await getTimeClockSettings(businessId)
  if (!settings.enabled) throw new TimeClockError('TIME_CLOCK_DISABLED', 'Time clock is off.')
  return withBarberClockLock(businessId, barberId, async (tx) => {
    const entry = await requireOpenEntry(tx, businessId, barberId)
    if (at < entry.clockInAt) throw new TimeClockError('INVALID_TIME', 'A break cannot start before clock-in.')
    const open = await tx.timeClockBreak.findFirst({ where: { entryId: entry.id, endedAt: null } })
    if (open) throw new TimeClockError('BREAK_ALREADY_ACTIVE', 'A break is already running.')
    return tx.timeClockBreak.create({ data: { businessId, entryId: entry.id, startedAt: at } })
  })
}

/** End the running break and fold its whole-minute duration into the shift. */
export async function endBreak(businessId: string, barberId: string, at: Date) {
  if (!Number.isFinite(at.getTime())) throw new TimeClockError('INVALID_TIME', 'Break end time is invalid.')
  const settings = await getTimeClockSettings(businessId)
  if (!settings.enabled) throw new TimeClockError('TIME_CLOCK_DISABLED', 'Time clock is off.')
  return withBarberClockLock(businessId, barberId, async (tx) => {
    const entry = await requireOpenEntry(tx, businessId, barberId)
    const open = await tx.timeClockBreak.findFirst({ where: { entryId: entry.id, endedAt: null } })
    if (!open) throw new TimeClockError('NO_ACTIVE_BREAK', 'No break is running.')
    if (at < open.startedAt) throw new TimeClockError('INVALID_TIME', 'Break end cannot be before break start.')
    const minutes = (at.getTime() - open.startedAt.getTime()) / 60_000
    await tx.timeClockBreak.update({ where: { id: open.id }, data: { endedAt: at } })
    return tx.timeClockEntry.update({
      where: { id: entry.id },
      data: { breakMinutes: { increment: Math.round(minutes) } },
    })
  })
}

// ─── Owner correction (audited, immutable history) ──────────────────────────

export interface CorrectionInput {
  entryId: string
  businessId: string
  changedBy: { userId: string; name: string; email: string }
  reason: string
  clockInAt?: Date | null
  clockOutAt?: Date | null
  breakMinutes?: number
  notes?: string | null
}

const EDITABLE_FIELDS = ['clockInAt', 'clockOutAt', 'breakMinutes', 'notes'] as const

/**
 * Owner manual correction of a time entry. Every changed field appends a
 * TimeClockEntryRevision row: original value, new value, who changed it,
 * when, and the owner's reason (required). Values are never rewritten
 * silently — the revision trail is the audit record.
 */
export async function correctTimeEntry(input: CorrectionInput) {
  const reason = input.reason?.trim()
  if (!reason || reason.length > 1000) throw new TimeClockError('INVALID_TIME', 'A correction reason between 1 and 1000 characters is required.')
  const entry = await withTenant(input.businessId, (tx) => tx.timeClockEntry.findUnique({ where: { id: input.entryId } }))
  if (!entry || entry.businessId !== input.businessId) {
    throw new TimeClockError('INVALID_TIME', 'Entry not found.')
  }
  const updates: Record<string, unknown> = {}
  const revisions: {
    field: string
    originalValue: string
    newValue: string
  }[] = []

  const serialize = (f: string, v: unknown) => (f === 'notes' ? String(v ?? '') : v === null ? 'null' : new Date(v as any).toISOString())

  const pairs: [string, unknown, unknown][] = [
    ['clockInAt', input.clockInAt, entry.clockInAt],
    ['clockOutAt', input.clockOutAt, entry.clockOutAt],
    ['breakMinutes', input.breakMinutes, entry.breakMinutes],
    ['notes', input.notes, entry.notes],
  ]
  for (const [field, incoming, current] of pairs) {
    if (incoming === undefined) continue // field not being edited
    if (field === 'breakMinutes') {
      const n = Number(incoming)
      if (!Number.isInteger(n) || n < 0) throw new TimeClockError('INVALID_TIME', 'Break minutes must be a non-negative whole number.')
      if (n !== current) {
        updates[field] = n
        revisions.push({ field, originalValue: String(current), newValue: String(n) })
      }
      continue
    }
    if (field === 'notes') {
      const next = incoming === null ? null : String(incoming)
      if (next && next.length > 5000) throw new TimeClockError('INVALID_TIME', 'Notes cannot exceed 5000 characters.')
      if ((next ?? null) !== ((current as string | null) ?? null)) {
        updates[field] = next
        revisions.push({ field, originalValue: String(current ?? ''), newValue: String(next ?? '') })
      }
      continue
    }
    // timestamps
    const next = incoming === null ? null : new Date(incoming as Date)
    if (field === 'clockInAt' && !next) throw new TimeClockError('INVALID_TIME', 'clockInAt cannot be removed.')
    if (next && isNaN(next.getTime())) throw new TimeClockError('INVALID_TIME', `Invalid ${field}.`)
    const changed = next?.getTime() !== (current ? (current as Date).getTime() : null)
    if (changed) {
      updates[field] = next
      revisions.push({ field, originalValue: serialize(field, current), newValue: serialize(field, next) })
    }
  }

  // final consistency: clockOut (when set) must follow clockIn
  const finalIn = (updates.clockInAt as Date | undefined) ?? entry.clockInAt
  const finalOut = (updates.clockOutAt as Date | null | undefined) !== undefined ? (updates.clockOutAt as Date | null) : entry.clockOutAt
  if (!Number.isFinite(finalIn.getTime()) || finalIn > new Date()) {
    throw new TimeClockError('INVALID_TIME', 'Clock-in must be a valid time that is not in the future.')
  }
  if (finalOut && (!Number.isFinite(finalOut.getTime()) || finalOut > new Date() || finalOut < finalIn)) {
    throw new TimeClockError('INVALID_TIME', 'Clock-out must be valid, not in the future, and not before clock-in.')
  }
  const finalBreakMinutes = (updates.breakMinutes as number | undefined) ?? entry.breakMinutes
  if (finalOut && finalBreakMinutes > (finalOut.getTime() - finalIn.getTime()) / 60_000) {
    throw new TimeClockError('INVALID_TIME', 'Break minutes cannot exceed the corrected shift duration.')
  }

  if (!revisions.length) return { entry, revisions: [] as PrismaRevision[] }

  // The correction and its revision rows are one change: a corrected shift with no revision trail
  // would be a silent rewrite, which this module exists to prevent.
  return withTenant(input.businessId, async (tx) => {
    const updated = await tx.timeClockEntry.update({ where: { id: entry.id }, data: updates })
    const rows = await Promise.all(
      revisions.map((r) =>
        tx.timeClockEntryRevision.create({
          data: {
            businessId: input.businessId,
            entryId: entry.id,
            changedByUserId: input.changedBy.userId,
            changedByName: input.changedBy.name,
            changedByEmail: input.changedBy.email,
            field: r.field,
            originalValue: r.originalValue,
            newValue: r.newValue,
            reason,
          },
        })
      )
    )
    return { entry: updated, revisions: rows }
  })
}

type PrismaRevision = Awaited<ReturnType<Prisma.TransactionClient['timeClockEntryRevision']['create']>>

// ─── Dashboard board (who is in / on break / out) ───────────────────────────

export interface BarberClockState {
  barberId: string
  barberName: string
  state: 'IN' | 'BREAK' | 'OUT'
  since: string | null // ISO of the last transition
  todayHours: number // hours worked today (shop tz), breaks deducted
  eligible: boolean
}

/** Live board: every barber's current clock state + today's hours. */
export async function buildStatusBoard(businessId: string, tz: string, now: Date): Promise<BarberClockState[]> {
  const today = startOfDayUtc(now, tz)
  const tomorrow = addCalendarDays(today, 1, tz)
  const board = await withTenant(businessId, async (tx) => {
    const barbers = await tx.barber.findMany({
      where: { businessId, isActive: true },
      orderBy: { name: 'asc' },
    })
    const todayEntries = await tx.timeClockEntry.findMany({
      where: { businessId, clockInAt: { gte: today, lt: tomorrow } },
    })
    return { barbers, todayEntries }
  })
  const { barbers, todayEntries } = board
  const byBarber = new Map<string, typeof todayEntries>()
  for (const e of todayEntries) {
    const list = byBarber.get(e.barberId) ?? []
    list.push(e)
    byBarber.set(e.barberId, list)
  }
  const accessRows = await withTenant(businessId, (tx) => tx.barberTimeClockAccess.findMany({ where: { businessId } }))
  const accessByBarber = new Map(accessRows.map((a) => [a.barberId, a]))
  const activeBreaks = await withTenant(businessId, (tx) => tx.timeClockBreak.findMany({
    where: { businessId, endedAt: null, entry: { clockOutAt: null, businessId } },
  }))
  const breakEntries = new Set(activeBreaks.map((b) => b.entryId))

  return barbers.map((b: Barber) => {
    const entries = byBarber.get(b.id) ?? []
    const open = entries.find((e) => !e.clockOutAt)
    const todayHours = entries.reduce((acc, e) => acc + entryHours(e, now), 0)
    const onBreak = open ? breakEntries.has(open.id) : false
    const state: BarberClockState['state'] = open ? (onBreak ? 'BREAK' : 'IN') : 'OUT'
    const since = open ? (onBreak ? activeBreaks.find((x) => x.entryId === open.id)!.startedAt : open.clockInAt) : null
    const access = accessByBarber.get(b.id)
    return {
      barberId: b.id,
      barberName: b.name,
      state,
      since: since ? since.toISOString() : null,
      todayHours: round2(todayHours),
      eligible: access ? access.eligible : true,
    }
  })
}
