/**
 * Payroll report manual adjustment API (owner-only).
 *
 * POST /api/dashboard/payroll/reports/[id]/adjustments
 *   { barberId, amount (nonzero), reason (required) }
 *
 * The audit mechanism for changing a report's effective numbers —
 * including AFTER finalization. Rows append to an immutable trail
 * (who, when, amount, reason); the frozen line values are never
 * rewritten, so a finalized report's history stays provable.
 */
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { handleApiError } from '@/lib/api-errors'
import { requireOwner, logAudit, toAuditJson } from '@/lib/auth-helpers'
import { addPayrollAdjustment, PayrollError } from '@/lib/payroll'

const adjustmentSchema = z.object({
  barberId: z.string().trim().min(1).max(191),
  amount: z.number().finite().refine((amount) => amount !== 0 && Math.abs(amount) <= 1_000_000 && Number.isInteger(amount * 100), 'Use a nonzero amount with at most two decimal places'),
  reason: z.string().trim().min(1).max(1000),
}).strict()

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireOwner()
    if (!auth.success) return auth.response
    const { id } = await params
    const businessId = auth.user.businessId!

    const parsedBody = adjustmentSchema.safeParse(await request.json().catch(() => null))
    if (!parsedBody.success) {
      return NextResponse.json({ error: 'Provide a barber, a nonzero amount with at most two decimal places, and a reason (up to 1000 characters).' }, { status: 400 })
    }
    const { barberId, amount, reason } = parsedBody.data

    try {
      const { adjustment } = await addPayrollAdjustment(businessId, id, {
        barberId,
        amount,
        reason,
        createdByUserId: auth.user.id,
      })
      await logAudit({
        userId: auth.user.id,
        businessId,
        action: 'PAYROLL_REPORT_ADJUSTMENT',
        entityType: 'PayrollReport',
        entityId: id,
        newValues: toAuditJson({
          ...adjustment,
          description: `Manual payroll adjustment: ${adjustment.amount > 0 ? '+' : ''}${adjustment.amount} — ${adjustment.reason}`,
        }),
      })
      return NextResponse.json({ adjustment }, { status: 201 })
    } catch (e) {
      if (e instanceof PayrollError) {
        const status = e.code === 'NOT_FOUND' ? 404 : 400
        return NextResponse.json({ error: e.message, code: e.code }, { status })
      }
      throw e
    }
  } catch (error) {
    return handleApiError(error, 'POST /api/dashboard/payroll/reports/[id]/adjustments')
  }
}
