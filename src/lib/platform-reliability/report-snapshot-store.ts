import { prisma } from '@/lib/prisma'
import { redactForHistory, redactNamedValue } from './maintenance-history'
import type { ScheduledMaintenanceReport } from './scheduled-report'

const SECRET_FIELD = /(?:password|secret|token|credential|private.?key|api.?key|authorization)/i
const REDACTED = '[redacted]'

export function sanitiseReportSnapshot(value: unknown, key = ''): unknown {
  if (SECRET_FIELD.test(key)) return REDACTED
  if (typeof value === 'string') return redactForHistory(value) ?? ''
  if (Array.isArray(value)) return value.map((entry) => sanitiseReportSnapshot(entry))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([name, entry]) => [
      name,
      SECRET_FIELD.test(name) ? redactNamedValue(name, entry) ?? REDACTED : sanitiseReportSnapshot(entry, name),
    ]))
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null
  return value
}

export function reportSnapshotKey(generatedAt: string): string {
  const timestamp = new Date(generatedAt)
  if (Number.isNaN(timestamp.getTime())) throw new Error('The report generation time is invalid.')
  return timestamp.toISOString().slice(0, 16)
}

/** Stores the exact generated report once per minute; retries never rewrite history. */
export async function saveMaintenanceReportSnapshot(report: ScheduledMaintenanceReport) {
  const reportKey = reportSnapshotKey(report.generatedAt)
  const snapshot = sanitiseReportSnapshot(report) as object
  return prisma.maintenanceReportSnapshot.upsert({
    where: { reportKey },
    create: {
      reportKey,
      generatedAt: new Date(report.generatedAt),
      overall: report.overall,
      templateVersion: report.templateVersion,
      snapshot,
    },
    update: {},
    select: { id: true, reportKey: true, generatedAt: true, overall: true },
  })
}

export async function listMaintenanceReportSnapshots(limit = 20) {
  return prisma.maintenanceReportSnapshot.findMany({
    orderBy: { generatedAt: 'desc' },
    take: Math.min(Math.max(Math.trunc(limit), 1), 100),
    select: { id: true, reportKey: true, generatedAt: true, overall: true, templateVersion: true, snapshot: true },
  })
}
