import { prisma } from '@/lib/prisma'
import { getRebookingTasks } from '@/lib/rebooking-engine'
import { withTenant } from '@/lib/tenant-context'

export interface RetentionDashboardMetrics {
  due: number
  overdue: number
  atRisk: number
  inactive: number
  cancellations: number
  noShows: number
  todayAppointments: number
  tomorrowAppointments: number
}

export async function getRetentionDashboardMetrics(businessId: string): Promise<RetentionDashboardMetrics> {
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const startTomorrow = new Date(startToday)
  startTomorrow.setDate(startTomorrow.getDate() + 1)
  const startDayAfter = new Date(startTomorrow)
  startDayAfter.setDate(startDayAfter.getDate() + 1)

  // One shop, one transaction: the four counters and the rebooking scan read the same shop, and
  // the scan reuses this transaction rather than opening a second one.
  const [tasks, cancellations, noShows, todayAppointments, tomorrowAppointments] = await withTenant(businessId, (tx) => Promise.all([
    getRebookingTasks(businessId, tx),
    tx.appointment.count({ where: { businessId, status: 'CANCELLED', updatedAt: { gte: startToday } } }),
    tx.appointment.count({ where: { businessId, status: 'NO_SHOW', updatedAt: { gte: startToday } } }),
    tx.appointment.count({ where: { businessId, startTime: { gte: startToday, lt: startTomorrow }, status: { in: ['PENDING', 'CONFIRMED', 'RESCHEDULED'] } } }),
    tx.appointment.count({ where: { businessId, startTime: { gte: startTomorrow, lt: startDayAfter }, status: { in: ['PENDING', 'CONFIRMED', 'RESCHEDULED'] } } }),
  ]))

  return {
    due: tasks.length,
    overdue: tasks.filter((task) => task.daysOverdue > 0).length,
    atRisk: tasks.filter((task) => task.daysOverdue >= 30).length,
    inactive: tasks.filter((task) => task.daysOverdue >= 90).length,
    cancellations,
    noShows,
    todayAppointments,
    tomorrowAppointments,
  }
}
