/**
 * Payroll Reporting settings API (owner-only).
 *
 * GET   — the shop's payroll reporting configuration.
 * PATCH — update the master switch / pay period / barber self-view grant.
 *
 * The `enabled` master switch is the owner's FINAL AUTHORITY: OFF hides all
 * payroll reporting (list, generation, barber self-view) while historical
 * report rows remain untouched in the database. Appointments, payments,
 * commissions, and the time clock continue working independently.
 * Server-side authorization on every request — hiding UI is never the
 * only defense. Barbers/admins get 403 regardless of payload.
 */
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { handleApiError } from '@/lib/api-errors'
import { requireOwner, logAudit, toAuditJson } from '@/lib/auth-helpers'
import { getPayrollSettings } from '@/lib/payroll'
import { prisma } from '@/lib/prisma'
import type { AuditAction } from '@prisma/client'

const calendarDate = z.string().regex(/^\\d{4}-\\d{2}-\\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}, 'Must be a real calendar date')
const settingsSchema = z.object({
  enabled: z.boolean().optional(),
  barberSelfView: z.boolean().optional(),
  payPeriodType: z.enum(['WEEKLY', 'BIWEEKLY', 'MONTHLY', 'CUSTOM']).optional(),
  payPeriodAnchorDate: calendarDate.optional(),
  customPeriodDays: z.number().int().min(1).max(365).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one valid field is required')

export async function GET() {
  try {
    const auth = await requireOwner()
    if (!auth.success) return auth.response
    const settings = await getPayrollSettings(auth.user.businessId!)
    return NextResponse.json({ settings })
  } catch (error) {
    return handleApiError(error, 'GET /api/dashboard/payroll/settings')
  }
}

export async function PATCH(request: Request) {
  try {
    const auth = await requireOwner()
    if (!auth.success) return auth.response
    const businessId = auth.user.businessId!
    const parsedBody = settingsSchema.safeParse(await request.json().catch(() => null))
    if (!parsedBody.success) {
      return NextResponse.json({ error: 'Settings contain invalid, missing, or unsupported fields.' }, { status: 400 })
    }
    const body = parsedBody.data
    const current = await getPayrollSettings(businessId)

    const data: Record<string, unknown> = {}
    const enabled = body.enabled
    if (enabled !== undefined) data.enabled = enabled

    // Barber self-view grant (owner-controlled; never exposes other barbers
    // or shop totals — the /my endpoint scopes to the session's barberId).
    if (body.barberSelfView !== undefined) data.barberSelfView = body.barberSelfView
    if (body.payPeriodType !== undefined) data.payPeriodType = body.payPeriodType
    if (body.payPeriodAnchorDate !== undefined) data.payPeriodAnchorDate = new Date(`${body.payPeriodAnchorDate}T00:00:00.000Z`)
    if (body.customPeriodDays !== undefined) data.customPeriodDays = body.customPeriodDays

    const settings = await prisma.payrollSettings.upsert({
      where: { businessId },
      update: data,
      create: { businessId, ...data },
    })

    // Audit trail: the owner flip is a payroll-relevant shop decision.
    const enabledChanged = enabled !== undefined && enabled !== current.enabled
    if (enabledChanged || Object.keys(data).length > 0) {
      const action: AuditAction = enabledChanged
        ? settings.enabled
          ? 'PAYROLL_REPORTING_ENABLED'
          : 'PAYROLL_REPORTING_DISABLED'
        : 'PAYROLL_SETTINGS_UPDATED'
      await logAudit({
        userId: auth.user.id,
        businessId,
        action,
        entityType: 'PayrollSettings',
        entityId: settings.id,
        oldValues: toAuditJson(current),
        newValues: toAuditJson(settings),
      })
    }

    return NextResponse.json({ settings })
  } catch (error) {
    return handleApiError(error, 'PATCH /api/dashboard/payroll/settings')
  }
}
