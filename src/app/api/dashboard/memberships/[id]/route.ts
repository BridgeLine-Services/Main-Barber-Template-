import { NextResponse } from 'next/server'
import { requireBusinessAdmin } from '@/lib/auth-helpers'
import { can } from '@/lib/permissions'
import { handleApiError } from '@/lib/api-errors'
import { prisma } from '@/lib/prisma'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireBusinessAdmin()
    if (!auth.success) return auth.response
    const { user } = auth
    if (!user.businessId) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!can(user.role, 'business.manage-settings')) {
      return NextResponse.json({ error: 'Only owners and permitted business administrators can view membership history' }, { status: 403 })
    }

    const { id } = await params
    const membership = await prisma.membership.findFirst({
      where: { id, businessId: user.businessId },
      include: {
        plan: true,
        customer: { select: { firstName: true, lastName: true, email: true } },
      },
    })
    if (!membership) return NextResponse.json({ error: 'Membership not found' }, { status: 404 })

    const [payments, usage] = await Promise.all([
      prisma.payment.findMany({
        where: {
          businessId: user.businessId,
          customerId: membership.customerId,
          metadata: { path: ['membershipId'], equals: id },
        },
        select: { id: true, amount: true, status: true, method: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
      prisma.membershipUsage.findMany({
        where: { businessId: user.businessId, membershipId: id },
        select: { id: true, benefitType: true, amount: true, usedAt: true },
        orderBy: { usedAt: 'desc' },
        take: 50,
      }),
    ])

    return NextResponse.json({
      membership: {
        id: membership.id,
        status: membership.status,
        autoRenew: membership.autoRenew,
        startedAt: membership.startedAt,
        currentPeriodStart: membership.currentPeriodStart,
        currentPeriodEnd: membership.currentPeriodEnd,
        canceledAt: membership.canceledAt,
        endedAt: membership.endedAt,
        cancelReason: membership.cancelReason,
        customerName: `${membership.customer.firstName} ${membership.customer.lastName}`,
        customerEmail: membership.customer.email,
        plan: {
          id: membership.plan.id,
          name: membership.plan.name,
          description: membership.plan.description,
          price: membership.plan.price,
          currency: membership.plan.currency,
          billingInterval: membership.plan.billingInterval,
          serviceDiscountPercent: membership.plan.serviceDiscountPercent,
          includedVisitsPerPeriod: membership.plan.includedVisitsPerPeriod,
        },
      },
      payments,
      usage,
    })
  } catch (error) {
    return handleApiError(error, 'GET /api/dashboard/memberships/[id]')
  }
}
