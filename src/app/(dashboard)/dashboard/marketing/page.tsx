import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { redirect } from 'next/navigation'
import { assertTenantId, withTenant } from '@/lib/tenant-context'
import { MarketingClient } from './MarketingClient'

export default async function MarketingPage() {
  const session = await getServerSession(authOptions)
  if (!session?.user) redirect('/login')

  const user = session.user
  const businessId = assertTenantId(user.businessId)

  const [campaigns, barbers, services] = await Promise.all([
    withTenant(businessId, (tx) => tx.marketingCampaign.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
    })),
    withTenant(businessId, (tx) => tx.barber.findMany({
      where: { businessId, isActive: true },
      select: { id: true, name: true },
    })),
    withTenant(businessId, (tx) => tx.service.findMany({
      where: { businessId, isActive: true },
      select: { id: true, name: true },
    })),
  ])

  // Serialize dates to strings for the client component
  const serializedCampaigns = campaigns.map(c => ({
    ...c,
    sentAt: c.sentAt ? c.sentAt.toISOString() : null,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  }))

  return (
    <MarketingClient
      initialCampaigns={serializedCampaigns}
      barbers={barbers}
      services={services}
      isOwner={user.role === 'OWNER'}
    />
  )
}
