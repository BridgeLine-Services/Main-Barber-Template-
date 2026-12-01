import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth } from '@/lib/auth-helpers'
import { can } from '@/lib/organization/capabilities'
import { buildConfigAuditEntry } from '@/lib/organization/config-audit'
import { resolveOrganizationContext } from '@/lib/organization/resolve'
import { withTenantAndOrganization } from '@/lib/tenant-context'
import { agreementTransition, type AgreementAction, type AgreementStatus } from '@/lib/organization/franchise-agreements'

export const dynamic = 'force-dynamic'

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (!auth.success) return auth.response
  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) return NextResponse.json({ error: 'You are not a member of an organization.' }, { status: 403 })
  const context = resolved.context
  if (!can(context.role, 'franchise.agreement.read')) return NextResponse.json({ error: 'Your role cannot view franchise agreements.' }, { status: 403 })
  const { id } = await params

  let agreement = null
  try {
    for (const businessId of context.locationBusinessIds) {
      agreement = await withTenantAndOrganization(businessId, context.organizationId, (tx) => tx.franchiseAgreement.findFirst({
        where: { id, organizationId: context.organizationId, businessId },
        select: {
          id: true,
          agreementNumber: true,
          title: true,
          agreementType: true,
          status: true,
          effectiveDate: true,
          expirationDate: true,
          renewalDate: true,
          signedAt: true,
          terminatedAt: true,
          terminationReason: true,
          createdAt: true,
          updatedAt: true,
          location: { select: { business: { select: { name: true } } } },
          versions: { orderBy: { versionNumber: 'desc' }, select: { id: true, versionNumber: true, checksum: true, uploadedAt: true, approvalStatus: true, approvedAt: true, effectiveDate: true, changeDescription: true } },
        },
      }))
      if (agreement) break
    }
  } catch (error) {
    console.error('Failed to load franchise agreement:', error)
    return NextResponse.json({ error: 'Agreement could not be loaded.' }, { status: 500 })
  }
  if (!agreement) return NextResponse.json({ error: 'Agreement not found.' }, { status: 404 })
  const { location, ...safeAgreement } = agreement
  return NextResponse.json({ agreement: { ...safeAgreement, locationName: location.business.name } })
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (!auth.success) return auth.response
  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) return NextResponse.json({ error: 'You are not a member of an organization.' }, { status: 403 })
  const context = resolved.context
  const { id } = await params

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'The request could not be read.' }, { status: 400 })
  }
  const action = typeof body.action === 'string' ? body.action as AgreementAction : null
  if (!action || !['submit', 'approve', 'activate', 'renew', 'terminate', 'archive'].includes(action)) {
    return NextResponse.json({ error: 'Choose a supported agreement action.' }, { status: 400 })
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (action === 'terminate' && (reason.length < 10 || reason.length > 1000)) {
    return NextResponse.json({ error: 'Provide a termination reason of 10 to 1000 characters.' }, { status: 400 })
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      for (const businessId of context.locationBusinessIds) {
        const changed = await withTenantAndOrganization(businessId, context.organizationId, async (scopedTx) => {
          const agreement = await scopedTx.franchiseAgreement.findFirst({
            where: { id, organizationId: context.organizationId, businessId },
            select: { id: true, organizationId: true, businessId: true, status: true, agreementNumber: true, updatedAt: true },
          })
          if (!agreement) return null
          const permission = agreementTransition(context, agreement.businessId, agreement.status as AgreementStatus, action)
          if ('error' in permission) throw new Error(permission.error)

          const now = new Date()
          const updated = await scopedTx.franchiseAgreement.updateMany({
            where: { id: agreement.id, organizationId: context.organizationId, businessId, updatedAt: agreement.updatedAt },
            data: {
              status: permission.status,
              updatedById: auth.user.id,
              updatedAt: now,
              signedAt: action === 'activate' ? now : undefined,
              terminatedAt: action === 'terminate' ? now : undefined,
              terminationReason: action === 'terminate' ? reason : undefined,
            },
          })
          if (updated.count !== 1) throw new Error('AGREEMENT_CONCURRENT_UPDATE')
          const actionLabel: Record<AgreementAction, string> = {
            submit: 'submitted', approve: 'approved', activate: 'activated', renew: 'renewal started', terminate: 'terminated', archive: 'archived',
          }
          await scopedTx.organizationConfigAudit.create({
            data: buildConfigAuditEntry({
              organizationId: context.organizationId,
              actorId: auth.user.id,
              action: `franchise.agreement.${action}`,
              entity: 'FranchiseAgreement',
              entityId: agreement.id,
              summary: `${actionLabel[action]} agreement ${agreement.agreementNumber}.${action === 'terminate' ? ` Reason: ${reason}` : ''}`,
              previousValue: { status: agreement.status },
              newValue: { status: permission.status, reason: action === 'terminate' ? reason : undefined },
              at: now.toISOString(),
            }),
          })
          return { id: agreement.id, status: permission.status }
        }, tx)
        if (changed) return changed
      }
      throw new Error('AGREEMENT_NOT_FOUND')
    }, { isolationLevel: 'Serializable' })
    return NextResponse.json({ agreement: result })
  } catch (error) {
    if (error instanceof Error && error.message === 'AGREEMENT_NOT_FOUND') return NextResponse.json({ error: 'Agreement not found.' }, { status: 404 })
    if (error instanceof Error && error.message === 'AGREEMENT_CONCURRENT_UPDATE') return NextResponse.json({ error: 'This agreement changed while you were acting. Refresh and review it.' }, { status: 409 })
    if (error instanceof Error && (error.message.includes('cannot') || error.message.includes('outside your assigned scope'))) {
      return NextResponse.json({ error: error.message }, { status: 403 })
    }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
      return NextResponse.json({ error: 'Another agreement change was saved at the same time. Refresh and try again.' }, { status: 409 })
    }
    console.error('Failed to update franchise agreement:', error)
    return NextResponse.json({ error: 'The agreement could not be updated.' }, { status: 500 })
  }
}
