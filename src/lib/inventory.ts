import { prisma } from '@/lib/prisma'
import { withTenant } from '@/lib/tenant-context'
import { InventoryItem } from '@prisma/client'

// ─── Types ──────────────────────────────────────────────────────────────────

export interface InventoryWithBarber extends InventoryItem {
  barber?: { name: string } | null
}

export interface LowStockItem {
  id: string
  name: string
  stock: number
  threshold: number
  unit: string
  barberName?: string | null
  deficit: number
}

// ─── Functions ───────────────────────────────────────────────────────────────

export async function getInventory(
  businessId: string,
  filter?: 'all' | 'low_stock' | 'out_of_stock'
): Promise<InventoryWithBarber[]> {
  const items = await withTenant(businessId, (tx) => tx.inventoryItem.findMany({
    where: { businessId },
    include: {
      barber: { select: { name: true } },
    },
    orderBy: { name: 'asc' },
  }))

  if (filter === 'low_stock') {
    return items.filter(i => i.stock <= i.threshold && i.stock > 0)
  }
  if (filter === 'out_of_stock') {
    return items.filter(i => i.stock <= 0)
  }
  return items
}

export async function getLowStockItems(businessId: string): Promise<LowStockItem[]> {
  const items = await withTenant(businessId, (tx) => tx.inventoryItem.findMany({
    where: { businessId },
    include: { barber: { select: { name: true } } },
  }))

  return items
    .filter(i => i.stock <= i.threshold)
    .map(i => ({
      id: i.id,
      name: i.name,
      stock: i.stock,
      threshold: i.threshold,
      unit: i.unit,
      barberName: i.barber?.name || null,
      deficit: i.threshold - i.stock,
    }))
    .sort((a, b) => b.deficit - a.deficit)
}

export async function updateStock(
  itemId: string,
  businessId: string,
  newStock: number,
): Promise<InventoryItem> {
  // The read and the write belong together: two stock adjustments landing at once must not
  // overwrite each other, and the row is a tenant row either way.
  return withTenant(businessId, async (tx) => {
    const item = await tx.inventoryItem.findFirst({
      where: { id: itemId, businessId },
    })

    if (!item) {
      throw new Error('Inventory item not found')
    }

    return tx.inventoryItem.update({
      where: { id: itemId },
      data: { stock: newStock },
    })
  })
}

export async function adjustStock(
  itemId: string,
  businessId: string,
  adjustment: number,
): Promise<InventoryItem> {
  // Same reason as updateStock, with more at stake: an adjustment is computed from the value that
  // was read, so the two steps must share a transaction or a concurrent sale can be lost.
  return withTenant(businessId, async (tx) => {
    const item = await tx.inventoryItem.findFirst({
      where: { id: itemId, businessId },
    })

    if (!item) {
      throw new Error('Inventory item not found')
    }

    const newStock = Math.max(0, item.stock + adjustment)
    return tx.inventoryItem.update({
      where: { id: itemId },
      data: { stock: newStock },
    })
  })
}
