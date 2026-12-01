import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth } from '@/lib/auth-helpers'
import { can } from '@/lib/organization/capabilities'
import { buildConfigAuditEntry } from '@/lib/organization/config-audit'
import { resolveOrganizationContext } from '@/lib/organization/resolve'
import { withTenantAndOrganization } from '@/lib/tenant-context'
import { agreementStatusAt, validateAgreementInput } from '@/lib/organization/franchise-agreements'

export const dynamic = 'force-dynamic'

export async function GET() {
  const auth = await requireAuth()
  if (!auth.success) return auth.response

  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) return NextResponse.json({ error: 'You are not a member of an organization.' }, { status: 403 })
  const context = resolved.context
  if (!can(context.role, 'franchise.agreement.read')) return NextResponse.json({ error: 'Your role cannot view franchise agreements.' }, { status: 403 })

  try {
    const rowsByLocation = await Promise.all(context.locationBusinessIds.map((businessId) =>
      withTenantAndOrganization(businessId, context.organizationId, (tx) => tx.franchiseAgreement.findMany({
        where: { organizationId: context.organizationId, businessId },
        include: {
          location: { select: { business: { select: { name: true } } } },
          versions: { orderBy: { versionNumber: 'desc' }, take: 1, select: { versionNumber: true, approvalStatus: true, uploadedAt: true } },
          _count: { select: { documents: { where: { deletedAt: null } } } },
        },
        orderBy: [{ expirationDate: 'asc' }, { updatedAt: 'desc' }],
        take: 200,
      })),
    ))
    const agreements = rowsByLocation.flat().sort((a, b) => (a.expirationDate?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.expirationDate?.getTime() ?? Number.MAX_SAFE_INTEGER)).slice(0, 200)
    return NextResponse.json({
      agreements: agreements.map(({ id, agreementNumber, title, agreementType, status, effectiveDate, expirationDate, renewalDate, signedAt, terminatedAt, terminationReason, createdAt, updatedAt, location, versions, _count }) => ({
        id,
        agreementNumber,
        title,
        agreementType,
        status: agreementStatusAt(status, expirationDate),
        effectiveDate,
        expirationDate,
        renewalDate,
        signedAt,
        terminatedAt,
        terminationReason,
        createdAt,
        updatedAt,
        locationName: location.business.name,
        latestVersion: versions[0] ?? null,
        documentCount: _count.documents,
      })),
      canCreate: can(context.role, 'franchise.agreement.create'),
      canApprove: can(context.role, 'franchise.agreement.approve'),
    })
  } catch (error) {
    console.error('Failed to load franchise agreements:', error)
    return NextResponse.json({ error: 'Agreements could not be loaded.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth()
  if (!auth.success) return auth.response

  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) return NextResponse.json({ error: 'You are not a member of an organization.' }, { status: 403 })
  const context = resolved.context
  if (!can(context.role, 'franchise.agreement.create')) return NextResponse.json({ error: 'Your role cannot create franchise agreements.' }, { status: 403 })

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'The request could not be read.' }, { status: 400 })
  }
  const businessId = typeof body.businessId === 'string' ? body.businessId : ''
  const input = {
    agreementNumber: typeof body.agreementNumber === 'string' ? body.agreementNumber : '',
    title: typeof body.title === 'string' ? body.title : '',
    agreementType: typeof body.agreementType === 'string' ? body.agreementType : '',
    effectiveDate: typeof body.effectiveDate === 'string' ? body.effectiveDate : '',
    expirationDate: typeof body.expirationDate === 'string' ? body.expirationDate : null,
    renewalDate: typeof body.renewalDate === 'string' ? body.renewalDate : null,
  }
  const validation = validateAgreementInput(input)
  if (!validation.ok || !validation.dates) return NextResponse.json({ error: validation.error }, { status: 400 })
  if (!context.locationBusinessIds.includes(businessId)) return NextResponse.json({ error: 'That location is outside your assigned scope.' }, { status: 403 })

  try {
    const created = await prisma.$transaction(async (tx) => withTenantAndOrganization(businessId, context.organizationId, async (scopedTx) => {
      const location = await scopedTx.organizationLocation.findFirst({
        where: { organizationId: context.organizationId, businessId, status: { not: 'closed' } },
        select: { business: { select: { name: true } } },
      })
      if (!location) throw new Error('AGREEMENT_LOCATION_UNAVAILABLE')

      const overlap = await scopedTx.franchiseAgreement.findFirst({
        where: {
          organizationId: context.organizationId,
          businessId,
          status: { in: ['PENDING_APPROVAL', 'APPROVED', 'ACTIVE', 'EXPIRING', 'RENEWAL_PENDING'] },
          effectiveDate: { lte: validation.dates!.expirationDate ?? new Date('9999-12-31T00:00:00.000Z') },
          OR: [
            { expirationDate: null },
            { expirationDate: { gte: validation.dates!.effectiveDate } },
          ],
        },
        select: { id: true },
      })
      if (overlap) throw new Error('AGREEMENT_PERIOD_OVERLAP')

      const agreement = await scopedTx.franchiseAgreement.create({
        data: {
          organizationId: context.organizationId,
          businessId,
          agreementNumber: input.agreementNumber.trim(),
          title: input.title.trim(),
          agreementType: input.agreementType.trim(),
          status: 'DRAFT',
          effectiveDate: validation.dates!.effectiveDate,
          expirationDate: validation.dates!.expirationDate,
          renewalDate: validation.dates!.renewalDate,
          createdById: auth.user.id,
          updatedById: auth.user.id,
        },
        select: { id: true, agreementNumber: true, title: true },
      })
      await scopedTx.organizationConfigAudit.create({
        data: buildConfigAuditEntry({
          organizationId: context.organizationId,
          actorId: auth.user.id,
          action: 'franchise.agreement.created',
          entity: 'FranchiseAgreement',
          entityId: agreement.id,
          summary: `Created draft agreement ${agreement.agreementNumber} for ${location.business.name}.`,
          newValue: { agreementNumber: agreement.agreementNumber, title: agreement.title, businessId },
          at: new Date().toISOString(),
        }),
      })
      return agreement
    }, tx), { isolationLevel: 'Serializable' })
    return NextResponse.json({ agreement: created }, { status: 201 })
  } catch (error) {
    if (error instanceof Error && error.message === 'AGREEMENT_LOCATION_UNAVAILABLE') {
      return NextResponse.json({ error: 'That location is not available for a new agreement.' }, { status: 409 })
    }
    if (error instanceof Error && error.message === 'AGREEMENT_PERIOD_OVERLAP') {
      return NextResponse.json({ error: 'An existing agreement overlaps this agreement period.' }, { status: 409 })
    }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      return NextResponse.json({ error: 'That agreement number is already in use for this organization.' }, { status: 409 })
    }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
      return NextResponse.json({ error: 'Another agreement changed at the same time. Refresh and try again.' }, { status: 409 })
    }
    console.error('Failed to create franchise agreement:', error)
    return NextResponse.json({ error: 'The agreement could not be created.' }, { status: 500 })
  }
}
