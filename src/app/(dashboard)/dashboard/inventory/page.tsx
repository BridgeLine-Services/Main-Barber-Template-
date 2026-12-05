import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { redirect } from 'next/navigation'
import { withTenant } from '@/lib/tenant-context'
import { canManageBusiness } from '@/lib/permissions'
import { InventoryClient } from './InventoryClient'
import type { Prisma } from '@prisma/client'

export default async function InventoryPage() {
  const session = await getServerSession(authOptions)

  if (!session?.user) {
    redirect('/login')
  }

  const user = session.user
  if (!canManageBusiness(user.role)) {
    redirect('/dashboard')
  }

  let items: Prisma.InventoryItemGetPayload<{ include: { barber: { select: { name: true } } } }>[] = []
  let barbers: Prisma.BarberGetPayload<{ select: { id: true; name: true } }>[] = []

  try {
    items = await withTenant(user.businessId, (tx) =>
      tx.inventoryItem.findMany({
        where: { businessId: user.businessId },
        include: { barber: { select: { name: true } } },
        orderBy: { name: 'asc' },
      }),
    )

    barbers = await withTenant(user.businessId, (tx) =>
      tx.barber.findMany({
        where: { businessId: user.businessId, isActive: true },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
    )
  } catch (error) {
    console.error('Failed to load inventory:', error)
  }

  const serializedItems = items.map(i => ({
    ...i,
    archivedAt: i.archivedAt ? i.archivedAt.toISOString() : null,
    createdAt: i.createdAt.toISOString(),
    updatedAt: i.updatedAt.toISOString(),
  }))

  return <InventoryClient initialItems={serializedItems} barbers={barbers} />
}
