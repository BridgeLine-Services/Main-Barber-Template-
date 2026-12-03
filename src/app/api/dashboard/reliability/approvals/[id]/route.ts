import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireOwner } from '@/lib/auth-helpers'
import { handleApiError } from '@/lib/api-errors'
import { prisma } from '@/lib/prisma'
import { runApprovedRepair, type ApprovedActionRow } from '@/lib/platform-reliability/repair-execution-runner'

const decisionSchema = z.object({ decision: z.enum(['approve', 'reject']) }).strict()

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireOwner()
    if (!auth.success) return auth.response
    const businessId = auth.user.businessId
    if (!businessId) return NextResponse.json({ error: 'Business access required' }, { status: 403 })

    const parsed = decisionSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return NextResponse.json({ error: 'Choose approve or reject.' }, { status: 400 })
    const { id } = await params
    const now = new Date()

    const result = await prisma.$transaction(async (tx) => {
      const action = await tx.maintenanceAction.findFirst({ where: { id, businessId } })
      if (!action) return { ok: false as const, status: 404, error: 'That maintenance action could not be found.' }
      if (action.approvalState !== 'proposed') {
        return { ok: false as const, status: 409, error: 'This action has already been decided.' }
      }
      if (parsed.data.decision === 'approve' && action.repairClass === 'manual') {
        return { ok: false as const, status: 409, error: 'This action needs a qualified specialist. Approval cannot authorize it to run.' }
      }
      if (parsed.data.decision === 'approve' && !action.reviewDetails) {
        return { ok: false as const, status: 409, error: 'This action is missing its required review details and cannot be approved.' }
      }
      if (parsed.data.decision === 'approve' && action.requestedById === auth.user.id) {
        return { ok: false as const, status: 403, error: 'The person who requested this change cannot approve it.' }
      }

      const inserted = await tx.maintenanceActionApproval.createMany({
        data: [{ maintenanceActionId: action.id, approverId: auth.user.id, decision: parsed.data.decision }],
        skipDuplicates: true,
      })
      if (inserted.count === 0) {
        return { ok: false as const, status: 409, error: 'You have already recorded a decision for this action.' }
      }

      let approvalCount = 0
      let state: 'proposed' | 'approved' | 'rejected' = 'proposed'
      if (parsed.data.decision === 'reject') {
        await tx.maintenanceAction.updateMany({
          where: { id: action.id, businessId, approvalState: 'proposed' },
          data: { approvalState: 'rejected' },
        })
        state = 'rejected'
      } else {
        approvalCount = await tx.maintenanceActionApproval.count({
          where: { maintenanceActionId: action.id, decision: 'approve' },
        })
        const requiredApprovals = action.requiresSecondApproval ? 2 : 1
        if (approvalCount >= requiredApprovals) {
          const changed = await tx.maintenanceAction.updateMany({
            where: { id: action.id, businessId, approvalState: 'proposed' },
            data: { approvalState: 'approved', approvedById: auth.user.id, approvedAt: now },
          })
          if (changed.count !== 1) throw new Error('APPROVAL_STATE_CONFLICT')
          state = 'approved'
        }
      }

      await tx.auditLog.create({
        data: {
          businessId,
          userId: auth.user.id,
          action: parsed.data.decision === 'approve' ? 'MAINTENANCE_ACTION_APPROVED' : 'MAINTENANCE_ACTION_REJECTED',
          entityType: 'MaintenanceAction',
          entityId: action.id,
          description: parsed.data.decision === 'reject'
            ? 'Rejected a proposed maintenance action. It will not be executed.'
            : state === 'approved'
              ? 'Recorded the final required approval for a maintenance action. Nothing was deployed or executed.'
              : 'Recorded an approval for a maintenance action. A second independent approval is still required.',
          oldValues: { approvalState: 'proposed' },
          newValues: { decision: parsed.data.decision, approvalCount, state },
        },
      })
      return {
        ok: true as const, state, approvalCount,
        requiredApprovals: action.requiresSecondApproval ? 2 : 1,
        // Execution starts only after the approval is committed, and only for the final approval.
        action: state === 'approved' ? (action as ApprovedActionRow) : null,
      }
    }, { isolationLevel: 'Serializable' })

    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

    // An approval is not a repair. When the final approval lands, the prepared change is handed to
    // the executor, and its outcome is reported separately from the approval that allowed it.
    const execution = result.state === 'approved' && result.action
      ? await runApprovedRepair(result.action, businessId).catch(() => ({
          attempted: false,
          state: 'failed',
          message: 'The approved repair could not be started. Nothing was changed.',
        }))
      : null

    return NextResponse.json({
      execution,
      success: true,
      state: result.state,
      approvalCount: result.approvalCount,
      requiredApprovals: result.requiredApprovals,
      message: result.state === 'approved'
        ? execution?.attempted
          ? 'Approval recorded, and the change was prepared for review. Nothing was merged or deployed.'
          : `Approval recorded. ${execution?.message ?? 'This does not run, merge, or deploy the change.'}`
        : result.state === 'rejected'
          ? 'Rejection recorded. This action will not be executed.'
          : 'Your approval is recorded. A second eligible person must approve before this action is marked approved.',
    })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
      return NextResponse.json({ error: 'Another decision was recorded at the same time. Refresh the page and try again if a decision is still needed.' }, { status: 409 })
    }
    if (error instanceof Error && error.message === 'APPROVAL_STATE_CONFLICT') {
      return NextResponse.json({ error: 'Another decision changed this action. Refresh the page to see its current status.' }, { status: 409 })
    }
    return handleApiError(error, 'POST /api/dashboard/reliability/approvals/[id]')
  }
}
