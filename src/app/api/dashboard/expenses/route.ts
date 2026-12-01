import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireOwner, toAuditJson } from '@/lib/auth-helpers'
import { expenseInputSchema, expensesToCsv, parseAmountMinor, parseDateOnly } from '@/lib/expenses'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const auth = await requireOwner()
  if (!auth.success) return auth.response
  const businessId = auth.user.businessId
  if (!businessId) return NextResponse.json({ error: 'This account is not linked to a shop.' }, { status: 403 })

  const { searchParams } = new URL(request.url)
  const isCsv = searchParams.get('format') === 'csv'
  const fromRaw = searchParams.get('from')
  const toRaw = searchParams.get('to')
  const from = fromRaw ? parseDateOnly(fromRaw) : null
  const to = toRaw ? parseDateOnly(toRaw) : null
  if ((fromRaw && !from) || (toRaw && !to) || (from && to && from > to)) {
    return NextResponse.json({ error: 'Choose a valid date range.' }, { status: 400 })
  }
  if (isCsv && (!from || !to)) return NextResponse.json({ error: 'Choose both a start and end date to export.' }, { status: 400 })
  if (from && to && to.getTime() - from.getTime() > 400 * 86_400_000) {
    return NextResponse.json({ error: 'Date ranges are limited to 400 days.' }, { status: 400 })
  }

  const where = {
    businessId,
    archivedAt: null,
    ...(from || to ? { expenseDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    ...(searchParams.get('category') ? { category: searchParams.get('category')! } : {}),
    ...(searchParams.get('locationId') ? { locationId: searchParams.get('locationId')! } : {}),
  }
  const [settings, expenses, groupedTotals] = await Promise.all([
    prisma.businessExpenseSettings.findUnique({ where: { businessId } }),
    prisma.businessExpense.findMany({
      where,
      orderBy: [{ expenseDate: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
      ...(isCsv ? {} : { take: 500 }),
    }),
    prisma.businessExpense.groupBy({ by: ['currency'], where, _sum: { amountMinor: true } }),
  ])

  if (isCsv) {
    return new Response(expensesToCsv(expenses), {
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="business-expenses.csv"',
        'cache-control': 'private, no-store',
      },
    })
  }

  const locations = await prisma.organizationLocation.findMany({
    where: { businessId },
    select: { id: true, region: true, status: true, business: { select: { name: true } } },
  })
  const coverageEnd = to ?? new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()))
  const coverageComplete = settings?.enabled === true && Boolean(settings.completeThrough && settings.completeThrough >= coverageEnd)
  return NextResponse.json({
    enabled: settings?.enabled ?? false,
    completeThrough: settings?.completeThrough?.toISOString().slice(0, 10) ?? null,
    coverageComplete,
    expenses,
    totals: groupedTotals.map((group) => ({ currency: group.currency, amountMinor: group._sum.amountMinor ?? 0 })),
    locations: locations.map((location) => ({ id: location.id, label: location.business.name, region: location.region, status: location.status })),
    truncated: !isCsv && expenses.length === 500,
  }, { headers: { 'cache-control': 'private, no-store' } })
}

export async function POST(request: Request) {
  const auth = await requireOwner()
  if (!auth.success) return auth.response
  const businessId = auth.user.businessId
  if (!businessId) return NextResponse.json({ error: 'This account is not linked to a shop.' }, { status: 403 })

  const body = await request.json().catch(() => null)
  const parsed = expenseInputSchema.safeParse(body)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Check the expense details.' }, { status: 400 })

  const settings = await prisma.businessExpenseSettings.findUnique({ where: { businessId } })
  if (!settings?.enabled) return NextResponse.json({ error: 'Turn on optional expense tracking before recording an expense.' }, { status: 409 })

  const input = parsed.data
  if (input.locationId) {
    const location = await prisma.organizationLocation.findFirst({ where: { id: input.locationId, businessId }, select: { id: true } })
    if (!location) return NextResponse.json({ error: 'That location does not belong to this shop.' }, { status: 400 })
  }
  const amountMinor = parseAmountMinor(input.amount, input.currency)
  if (amountMinor === null) return NextResponse.json({ error: 'Enter a valid positive amount.' }, { status: 400 })

  const expense = await prisma.$transaction(async (tx) => {
    const created = await tx.businessExpense.create({ data: {
      businessId,
      locationId: input.locationId || null,
      createdById: auth.user.id,
      updatedById: auth.user.id,
      category: input.category,
      description: input.description,
      amountMinor,
      currency: input.currency,
      expenseDate: parseDateOnly(input.expenseDate)!,
      vendor: input.vendor || null,
      paymentMethod: input.paymentMethod || null,
      referenceNumber: input.referenceNumber || null,
      notes: input.notes || null,
    } })
    await tx.auditLog.create({ data: {
      businessId, userId: auth.user.id, action: 'BUSINESS_EXPENSE_CREATED',
      entityType: 'BusinessExpense', entityId: created.id,
      newValues: toAuditJson({ category: created.category, description: created.description, amountMinor: created.amountMinor, currency: created.currency, expenseDate: created.expenseDate, locationId: created.locationId, vendor: created.vendor, paymentMethod: created.paymentMethod, referenceNumber: created.referenceNumber, notes: created.notes }),
    } })
    if (settings.completeThrough) {
      const invalidated = await tx.businessExpenseSettings.updateMany({ where: { businessId, enabled: true, completeThrough: { not: null } }, data: { completeThrough: null, updatedById: auth.user.id } })
      if (invalidated.count) await tx.auditLog.create({ data: {
        businessId, userId: auth.user.id, action: 'BUSINESS_EXPENSE_SETTINGS_UPDATED', entityType: 'BusinessExpenseSettings', entityId: settings.id,
        oldValues: toAuditJson({ completeThrough: settings.completeThrough }), newValues: toAuditJson({ completeThrough: null, reason: 'Expense ledger changed; owner must confirm coverage again.' }),
      } })
    }
    return created
  })
  return NextResponse.json({ expense }, { status: 201, headers: { 'cache-control': 'private, no-store' } })
}

export async function PUT(request: Request) {
  const auth = await requireOwner()
  if (!auth.success) return auth.response
  const businessId = auth.user.businessId
  if (!businessId) return NextResponse.json({ error: 'This account is not linked to a shop.' }, { status: 403 })

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !['enabled', 'completeThrough'].includes(key))) {
    return NextResponse.json({ error: 'Invalid expense settings.' }, { status: 400 })
  }
  const { enabled, completeThrough } = body as { enabled?: unknown; completeThrough?: unknown }
  if (enabled !== undefined && typeof enabled !== 'boolean') return NextResponse.json({ error: 'Expense tracking must be on or off.' }, { status: 400 })
  if (completeThrough !== undefined && completeThrough !== null && (typeof completeThrough !== 'string' || !parseDateOnly(completeThrough))) {
    return NextResponse.json({ error: 'Choose a valid date for expense coverage.' }, { status: 400 })
  }
  const enabledValue = typeof enabled === 'boolean' ? enabled : undefined
  const completeThroughValue = typeof completeThrough === 'string' ? completeThrough : null
  if (completeThroughValue && parseDateOnly(completeThroughValue)!.getTime() > Date.now()) return NextResponse.json({ error: 'Expense coverage cannot extend into the future.' }, { status: 400 })

  const before = await prisma.businessExpenseSettings.findUnique({ where: { businessId } })
  const nextEnabled = enabledValue ?? before?.enabled ?? false
  const nextComplete = !nextEnabled
    ? null
    : completeThrough === undefined
      ? before?.enabled ? before.completeThrough : null
      : completeThroughValue ? parseDateOnly(completeThroughValue) : null

  const settings = await prisma.$transaction(async (tx) => {
    const updated = await tx.businessExpenseSettings.upsert({
      where: { businessId },
      create: { businessId, enabled: nextEnabled, completeThrough: nextComplete, updatedById: auth.user.id },
      update: { enabled: nextEnabled, completeThrough: nextComplete, updatedById: auth.user.id },
    })
    await tx.auditLog.create({ data: {
      businessId, userId: auth.user.id, action: 'BUSINESS_EXPENSE_SETTINGS_UPDATED',
      entityType: 'BusinessExpenseSettings', entityId: updated.id,
      oldValues: before ? toAuditJson({ enabled: before.enabled, completeThrough: before.completeThrough }) : undefined,
      newValues: toAuditJson({ enabled: updated.enabled, completeThrough: updated.completeThrough }),
    } })
    return updated
  })
  return NextResponse.json({ enabled: settings.enabled, completeThrough: settings.completeThrough?.toISOString().slice(0, 10) ?? null }, { headers: { 'cache-control': 'private, no-store' } })
}
