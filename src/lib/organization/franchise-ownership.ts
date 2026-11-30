import { prisma } from '@/lib/prisma'
import type { Prisma } from '@prisma/client'
import { can } from './capabilities'
import type { OrgContext } from './resolve'
import { buildConfigAuditEntry } from './config-audit'

export interface FranchiseOperationResult {
  ok: boolean
  status: number
  error?: string
  value?: { id: string; previousAssignmentId?: string }
}

export function franchisePeriodVerdict(startValue: string, endValue?: string | null): { ok: boolean; start: Date | null; end: Date | null; error?: string } {
  const start = new Date(startValue)
  const end = endValue ? new Date(endValue) : null
  if (Number.isNaN(start.getTime())) return { ok: false, start: null, end, error: 'Choose a valid start date.' }
  if (end && Number.isNaN(end.getTime())) return { ok: false, start, end: null, error: 'Choose a valid end date.' }
  if (end && end <= start) return { ok: false, start, end, error: 'The end date must be after the start date.' }
  return { ok: true, start, end }
}

function authorized(context: OrgContext, businessId: string): boolean {
  return can(context.role, 'franchise.manage') && context.locationBusinessIds.includes(businessId)
}

function overlaps(start: Date, end: Date | null, existingStart: Date, existingEnd: Date | null): boolean {
  return start < (existingEnd ?? new Date(8640000000000000)) && existingStart < (end ?? new Date(8640000000000000))
}

export function parseFranchiseTransferDate(value: string, now = new Date()): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const transferAt = new Date(`${value}T00:00:00.000Z`)
  if (Number.isNaN(transferAt.getTime()) || transferAt.toISOString().slice(0, 10) !== value) return null
  const today = new Date(now)
  today.setUTCHours(0, 0, 0, 0)
  return transferAt >= today ? transferAt : null
}

async function eligibleFranchiseOwner(
  organizationId: string,
  userId: string,
  tx: Pick<Prisma.TransactionClient, 'organizationMember'> = prisma,
) {
  return tx.organizationMember.findFirst({
    where: { organizationId, userId, role: 'FRANCHISE_OWNER', status: 'ACTIVE' },
    select: { id: true },
  })
}

export async function assignFranchiseOwner(
  context: OrgContext,
  actorId: string,
  input: { userId: string; businessId: string; effectiveFrom: string; effectiveTo?: string | null },
): Promise<FranchiseOperationResult> {
  if (!authorized(context, input.businessId)) return { ok: false, status: 403, error: 'Your role or location access does not allow this franchise change.' }
  if (!input.userId || input.userId === actorId) return { ok: false, status: 400, error: 'Choose an eligible franchise owner.' }
  const period = franchisePeriodVerdict(input.effectiveFrom, input.effectiveTo)
  if (!period.ok || !period.start) return { ok: false, status: 400, error: period.error }

  try {
    const [owner, location] = await Promise.all([
      eligibleFranchiseOwner(context.organizationId, input.userId),
      prisma.organizationLocation.findFirst({
        where: { organizationId: context.organizationId, businessId: input.businessId },
        select: { status: true, business: { select: { name: true } } },
      }),
    ])
    if (!owner) return { ok: false, status: 400, error: 'This person must first accept an active franchise-owner invitation.' }
    if (!location || location.status === 'closed' || location.status === 'closing') {
      return { ok: false, status: 409, error: 'That location is not available for a new franchise-owner assignment.' }
    }

    const created = await prisma.$transaction(async (tx) => {
      const member = await eligibleFranchiseOwner(context.organizationId, input.userId, tx)
      const currentLocation = await tx.organizationLocation.findFirst({
        where: { organizationId: context.organizationId, businessId: input.businessId },
        select: { status: true, business: { select: { name: true } } },
      })
      if (!member || !currentLocation || currentLocation.status === 'closed' || currentLocation.status === 'closing') {
        throw new Error('FRANCHISE_ELIGIBILITY_CHANGED')
      }
      const existing = await tx.staffLocationAssignment.findMany({
        where: { organizationId: context.organizationId, businessId: input.businessId, role: 'FRANCHISE_OWNER' },
        select: { effectiveFrom: true, effectiveTo: true },
      })
      if (existing.some((assignment) => overlaps(period.start!, period.end, assignment.effectiveFrom, assignment.effectiveTo))) {
        throw new Error('FRANCHISE_OWNER_OVERLAP')
      }
      const assignment = await tx.staffLocationAssignment.create({
        data: {
          organizationId: context.organizationId,
          userId: input.userId,
          businessId: input.businessId,
          role: 'FRANCHISE_OWNER',
          effectiveFrom: period.start!,
          effectiveTo: period.end,
          createdById: actorId,
        },
        select: { id: true },
      })
      await tx.organizationConfigAudit.create({
        data: buildConfigAuditEntry({
          organizationId: context.organizationId,
          actorId,
          action: 'franchise.owner.assigned',
          entity: 'StaffLocationAssignment',
          entityId: assignment.id,
          summary: `Assigned a franchise owner to ${currentLocation.business.name}.`,
          newValue: { userId: input.userId, businessId: input.businessId, effectiveFrom: period.start!.toISOString(), effectiveTo: period.end?.toISOString() ?? null },
          at: new Date().toISOString(),
        }),
      })
      return assignment
    }, { isolationLevel: 'Serializable' })
    return { ok: true, status: 201, value: created }
  } catch (error) {
    if (error instanceof Error && error.message === 'FRANCHISE_OWNER_OVERLAP') {
      return { ok: false, status: 409, error: 'Another franchise owner is assigned to this location during those dates.' }
    }
    if (error instanceof Error && error.message === 'FRANCHISE_ELIGIBILITY_CHANGED') {
      return { ok: false, status: 409, error: 'The franchise owner or location changed while saving. Refresh and try again.' }
    }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
      return { ok: false, status: 409, error: 'Another owner change was saved at the same time. Refresh and review the current assignment.' }
    }
    console.error('assignFranchiseOwner failed:', error)
    return { ok: false, status: 500, error: 'The franchise owner could not be assigned. Nothing was changed.' }
  }
}

export async function transferFranchiseOwner(
  context: OrgContext,
  actorId: string,
  input: { assignmentId: string; businessId: string; nextOwnerId: string; effectiveFrom: string; reason: string; confirmed: boolean },
): Promise<FranchiseOperationResult> {
  if (!authorized(context, input.businessId)) return { ok: false, status: 403, error: 'Your role or location access does not allow this ownership transfer.' }
  if (input.confirmed !== true) return { ok: false, status: 400, error: 'Confirm that you understand this changes who controls the franchise location.' }
  const reason = input.reason.trim()
  if (reason.length < 10 || reason.length > 1000) return { ok: false, status: 400, error: 'Write a reason of at least 10 characters for the ownership transfer.' }
  if (!input.nextOwnerId || input.nextOwnerId === actorId) return { ok: false, status: 400, error: 'Choose a different eligible franchise owner.' }
  const transferAt = parseFranchiseTransferDate(input.effectiveFrom)
  if (!transferAt) return { ok: false, status: 400, error: 'Choose a valid transfer date that is not in the past.' }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const current = await tx.staffLocationAssignment.findFirst({
        where: { id: input.assignmentId, organizationId: context.organizationId, businessId: input.businessId, role: 'FRANCHISE_OWNER' },
        select: { id: true, userId: true, effectiveFrom: true, effectiveTo: true },
      })
      if (!current) throw new Error('FRANCHISE_ASSIGNMENT_NOT_FOUND')
      if (input.nextOwnerId === current.userId) throw new Error('FRANCHISE_OWNER_UNCHANGED')
      if (transferAt <= current.effectiveFrom || (current.effectiveTo && transferAt >= current.effectiveTo)) {
        throw new Error('FRANCHISE_TRANSFER_DATE')
      }
      const location = await tx.organizationLocation.findFirst({
        where: { organizationId: context.organizationId, businessId: input.businessId },
        select: { status: true, business: { select: { name: true } } },
      })
      if (!location || location.status === 'closed' || location.status === 'closing') throw new Error('FRANCHISE_LOCATION_UNAVAILABLE')
      if (!await eligibleFranchiseOwner(context.organizationId, input.nextOwnerId, tx)) throw new Error('FRANCHISE_TARGET_INELIGIBLE')
      const otherOwners = await tx.staffLocationAssignment.findMany({
        where: { organizationId: context.organizationId, businessId: input.businessId, role: 'FRANCHISE_OWNER', id: { not: current.id } },
        select: { effectiveFrom: true, effectiveTo: true },
      })
      if (otherOwners.some((assignment) => overlaps(transferAt, null, assignment.effectiveFrom, assignment.effectiveTo))) {
        throw new Error('FRANCHISE_OWNER_OVERLAP')
      }

      await tx.staffLocationAssignment.update({ where: { id: current.id }, data: { effectiveTo: transferAt } })
      const next = await tx.staffLocationAssignment.create({
        data: {
          organizationId: context.organizationId,
          userId: input.nextOwnerId,
          businessId: input.businessId,
          role: 'FRANCHISE_OWNER',
          effectiveFrom: transferAt,
          createdById: actorId,
        },
        select: { id: true },
      })
      await tx.organizationConfigAudit.create({
        data: buildConfigAuditEntry({
          organizationId: context.organizationId,
          actorId,
          action: 'franchise.owner.transferred',
          entity: 'StaffLocationAssignment',
          entityId: next.id,
          summary: `Transferred franchise ownership for ${location.business.name}. Reason: ${reason}`,
          previousValue: { userId: current.userId, effectiveTo: current.effectiveTo?.toISOString() ?? null },
          newValue: { userId: input.nextOwnerId, effectiveFrom: transferAt.toISOString(), previousAssignmentId: current.id },
          at: new Date().toISOString(),
        }),
      })
      return next
    }, { isolationLevel: 'Serializable' })
    return { ok: true, status: 200, value: { id: result.id, previousAssignmentId: input.assignmentId } }
  } catch (error) {
    const failures: Record<string, { status: number; error: string }> = {
      FRANCHISE_ASSIGNMENT_NOT_FOUND: { status: 404, error: 'The current franchise owner assignment could not be found.' },
      FRANCHISE_OWNER_UNCHANGED: { status: 400, error: 'Choose a different franchise owner.' },
      FRANCHISE_TRANSFER_DATE: { status: 400, error: 'The transfer date must fall within the current owner assignment and after it began.' },
      FRANCHISE_LOCATION_UNAVAILABLE: { status: 409, error: 'This location is closing or closed and cannot be transferred.' },
      FRANCHISE_TARGET_INELIGIBLE: { status: 400, error: 'The new person must have an active franchise-owner membership in this organization.' },
      FRANCHISE_OWNER_OVERLAP: { status: 409, error: 'Another ownership assignment overlaps this transfer date.' },
    }
    const failure = error instanceof Error ? failures[error.message] : undefined
    if (failure) return { ok: false, ...failure }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
      return { ok: false, status: 409, error: 'Another ownership change was saved at the same time. Refresh and review the current assignment.' }
    }
    console.error('transferFranchiseOwner failed:', error)
    return { ok: false, status: 500, error: 'The ownership transfer could not be saved. The previous owner remains in place.' }
  }
}
