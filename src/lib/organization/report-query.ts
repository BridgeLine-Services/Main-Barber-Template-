/**
 * Reading the numbers behind an organization report (Priority 2 stage 3).
 *
 * Every query runs inside a tenant and organization context derived from resolved server
 * context, never from a request. Each figure is read in its own transaction so one
 * unreadable source produces "unknown" rather than a zero or an aborted report.
 *
 * This module returns counts and money only. It never selects a customer name, email,
 * phone or address, which is what keeps corporate reporting aggregate.
 */

import type { Prisma } from '@prisma/client'
import { confirmedExpenseTotal } from '@/lib/expenses'
import { weeklyOpenMinutes, type ScheduleRow } from '@/lib/analytics/utilisation'
import { assertOrganizationId, assertTenantId, withOrganization, withTenantAndOrganization } from '@/lib/tenant-context'
import type { LocationRollup } from './reporting'

export interface ReportRange {
  start: Date
  end: Date
  label: string
}

export interface LocationRef {
  businessId: string
  organizationId: string
  name: string
  region: string | null
  status: string
}

async function safely<T>(
  businessId: string,
  organizationId: string,
  read: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T | null> {
  try {
    return await withTenantAndOrganization(businessId, organizationId, read)
  } catch {
    return null
  }
}

const SETTLED = ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'] as const
const COUNTS_AS_BOOKED = ['COMPLETED', 'CONFIRMED', 'PENDING', 'RESCHEDULED'] as const

export async function loadLocationRollup(location: LocationRef, range: ReportRange): Promise<LocationRollup> {
  const businessId = assertTenantId(location.businessId)
  const organizationId = assertOrganizationId(location.organizationId)
  const window = { gte: range.start, lte: range.end }

  const [appointments, completed, cancelled] = await Promise.all([
    safely(businessId, organizationId, (tx) => tx.appointment.count({ where: { businessId, startTime: window } })),
    safely(businessId, organizationId, (tx) => tx.appointment.count({ where: { businessId, startTime: window, status: 'COMPLETED' } })),
    safely(businessId, organizationId, (tx) => tx.appointment.count({ where: { businessId, startTime: window, status: 'CANCELLED' } })),
  ])

  const paymentRows = await safely(businessId, organizationId, (tx) =>
    tx.payment.findMany({
      where: { businessId, createdAt: window, status: { in: [...SETTLED] } },
      select: { amount: true, refundedAmount: true, kind: true },
    }),
  )

  const grossRevenueCents = paymentRows
    ? Math.round(paymentRows.filter((p) => p.kind !== 'REFUND').reduce((sum, p) => sum + p.amount, 0) * 100)
    : null
  const refundsCents = paymentRows
    ? Math.round(paymentRows.reduce((sum, p) => sum + (p.refundedAmount ?? 0), 0) * 100)
    : null
  const netRevenueCents = grossRevenueCents !== null && refundsCents !== null ? grossRevenueCents - refundsCents : null

  const commissionRows = await safely(businessId, organizationId, (tx) =>
    tx.commissionEntry.findMany({
      where: { businessId, createdAt: window },
      select: { commissionAmount: true, adjustment: true, refundAdjustment: true },
    }),
  )
  const commissionsCents = commissionRows
    ? Math.round(commissionRows.reduce((sum, c) => sum + c.commissionAmount + c.adjustment + c.refundAdjustment, 0) * 100)
    : null

  const [expenseSettings, expenseRows] = await Promise.all([
    safely(businessId, organizationId, (tx) => tx.businessExpenseSettings.findUnique({ where: { businessId }, select: { enabled: true, completeThrough: true } })),
    safely(businessId, organizationId, (tx) => tx.businessExpense.findMany({
      where: { businessId, archivedAt: null, expenseDate: window },
      select: { amountMinor: true, currency: true },
    })),
  ])
  const rangeEndDay = new Date(Date.UTC(range.end.getUTCFullYear(), range.end.getUTCMonth(), range.end.getUTCDate()))
  const recordedExpensesCents = confirmedExpenseTotal(expenseSettings, expenseRows, rangeEndDay)

  const newCustomers = await safely(businessId, organizationId, (tx) => tx.customer.count({ where: { businessId, createdAt: window } }))
  const returningRows = await safely(businessId, organizationId, (tx) =>
    tx.appointment.findMany({
      where: { businessId, startTime: window, status: 'COMPLETED', customer: { createdAt: { lt: range.start } } },
      select: { customerId: true },
      distinct: ['customerId'],
    }),
  )
  const returningCustomers = returningRows ? returningRows.length : null

  const activeMemberships = await safely(businessId, organizationId, (tx) => tx.membership.count({ where: { businessId, status: 'ACTIVE' } }))
  const staffCount = await safely(businessId, organizationId, (tx) => tx.barber.count({ where: { businessId } }))

  // Schedules belong to barbers, so the business is reached through the barber relation.
  const schedules = await safely(businessId, organizationId, (tx) =>
    tx.schedule.findMany({
      where: { barber: { businessId } },
      select: { dayOfWeek: true, startTime: true, endTime: true, isOff: true },
    }),
  )
  const bookedRows = await safely(businessId, organizationId, (tx) =>
    tx.appointment.findMany({
      where: { businessId, startTime: window, status: { in: [...COUNTS_AS_BOOKED] } },
      select: { startTime: true, endTime: true },
    }),
  )

  let utilisationPercent: number | null = null
  if (schedules && bookedRows) {
    const weekly = weeklyOpenMinutes(schedules as ScheduleRow[])
    const days = Math.max(1, Math.round((range.end.getTime() - range.start.getTime()) / 86_400_000))
    if (weekly !== null && weekly > 0) {
      const available = (weekly / 7) * days
      const booked = bookedRows.reduce((sum, row) => sum + Math.max(0, (row.endTime.getTime() - row.startTime.getTime()) / 60_000), 0)
      utilisationPercent = available > 0 ? Math.min(100, Math.round((booked / available) * 100)) : null
    }
  }

  return {
    businessId,
    name: location.name,
    region: location.region,
    status: location.status,
    grossRevenueCents,
    refundsCents,
    netRevenueCents,
    commissionsCents,
    // Only an owner-certified complete period, in USD, can be reported as an amount.
    // Missing coverage or mixed currencies stays unknown rather than appearing as zero.
    recordedExpensesCents,
    appointments,
    completed,
    cancelled,
    newCustomers,
    returningCustomers,
    activeMemberships,
    membershipRevenueCents: null,
    utilisationPercent,
    staffCount,
  }
}

export async function loadLocationRefs(organizationId: string, businessIds: string[]): Promise<LocationRef[]> {
  if (businessIds.length === 0) return []
  const organizationScope = assertOrganizationId(organizationId)
  const rows = await withOrganization(organizationScope, (tx) =>
    tx.organizationLocation.findMany({
      where: { organizationId: organizationScope, businessId: { in: businessIds } },
      select: { organizationId: true, businessId: true, region: true, status: true, business: { select: { name: true } } },
    }),
  )
  return rows.map((row) => ({
    organizationId: row.organizationId,
    businessId: row.businessId,
    name: row.business.name,
    region: row.region,
    status: row.status,
  }))
}
