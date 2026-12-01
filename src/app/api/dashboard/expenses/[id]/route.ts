import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireOwner, toAuditJson } from '@/lib/auth-helpers'
import { expenseInputSchema, parseAmountMinor, parseDateOnly } from '@/lib/expenses'

interface RouteContext { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: RouteContext) {
  const auth = await requireOwner()
  if (!auth.success) return auth.response
  if (!auth.user.businessId) return NextResponse.json({ error: 'This account is not linked to a shop.' }, { status: 403 })
  const { id } = await params
  const expense = await prisma.businessExpense.findFirst({ where: { id, businessId: auth.user.businessId, archivedAt: null } })
  if (!expense) return NextResponse.json({ error: 'Expense not found.' }, { status: 404 })
  return NextResponse.json({ expense }, { headers: { 'cache-control': 'private, no-store' } })
}

export async function PATCH(request: Request, { params }: RouteContext) {
  const auth = await requireOwner()
  if (!auth.success) return auth.response
  const businessId = auth.user.businessId
  if (!businessId) return NextResponse.json({ error: 'This account is not linked to a shop.' }, { status: 403 })
  const { id } = await params
  const current = await prisma.businessExpense.findFirst({ where: { id, businessId, archivedAt: null } })
  if (!current) return NextResponse.json({ error: 'Expense not found.' }, { status: 404 })

  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Number.isInteger((body as { version?: unknown }).version)) {
    return NextResponse.json({ error: 'Reload the expense and try again.' }, { status: 400 })
  }
  const { version, ...inputBody } = body as Record<string, unknown> & { version: number }
  const parsed = expenseInputSchema.safeParse(inputBody)
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? 'Check the expense details.' }, { status: 400 })
  if (current.version !== version) return NextResponse.json({ error: 'This expense changed elsewhere. Reload it before saving.' }, { status: 409 })

  const input = parsed.data
  if (input.locationId) {
    const location = await prisma.organizationLocation.findFirst({ where: { id: input.locationId, businessId }, select: { id: true } })
    if (!location) return NextResponse.json({ error: 'That location does not belong to this shop.' }, { status: 400 })
  }
  const amountMinor = parseAmountMinor(input.amount, input.currency)
  if (amountMinor === null) return NextResponse.json({ error: 'Enter a valid positive amount.' }, { status: 400 })

  const outcome = await prisma.$transaction(async (tx) => {
    const changed = await tx.businessExpense.updateMany({
      where: { id, businessId, archivedAt: null, version },
      data: {
        locationId: input.locationId || null,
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
        version: { increment: 1 },
      },
    })
    if (changed.count !== 1) return null
    const updated = await tx.businessExpense.findFirstOrThrow({ where: { id, businessId } })
    await tx.auditLog.create({ data: {
      businessId, userId: auth.user.id, action: 'BUSINESS_EXPENSE_UPDATED',
      entityType: 'BusinessExpense', entityId: id,
      oldValues: toAuditJson({ category: current.category, description: current.description, amountMinor: current.amountMinor, currency: current.currency, expenseDate: current.expenseDate, locationId: current.locationId, vendor: current.vendor, paymentMethod: current.paymentMethod, referenceNumber: current.referenceNumber, notes: current.notes }),
      newValues: toAuditJson({ category: updated.category, description: updated.description, amountMinor: updated.amountMinor, currency: updated.currency, expenseDate: updated.expenseDate, locationId: updated.locationId, vendor: updated.vendor, paymentMethod: updated.paymentMethod, referenceNumber: updated.referenceNumber, notes: updated.notes }),
    } })
    const settings = await tx.businessExpenseSettings.findUnique({ where: { businessId } })
    if (settings?.completeThrough) {
      await tx.businessExpenseSettings.update({ where: { businessId }, data: { completeThrough: null, updatedById: auth.user.id } })
      await tx.auditLog.create({ data: {
        businessId, userId: auth.user.id, action: 'BUSINESS_EXPENSE_SETTINGS_UPDATED', entityType: 'BusinessExpenseSettings', entityId: settings.id,
        oldValues: toAuditJson({ completeThrough: settings.completeThrough }), newValues: toAuditJson({ completeThrough: null, reason: 'Expense ledger changed; owner must confirm coverage again.' }),
      } })
    }
    return updated
  })
  if (!outcome) return NextResponse.json({ error: 'This expense changed elsewhere. Reload it before saving.' }, { status: 409 })
  return NextResponse.json({ expense: outcome }, { headers: { 'cache-control': 'private, no-store' } })
}

export async function DELETE(request: Request, { params }: RouteContext) {
  const auth = await requireOwner()
  if (!auth.success) return auth.response
  const businessId = auth.user.businessId
  if (!businessId) return NextResponse.json({ error: 'This account is not linked to a shop.' }, { status: 403 })
  const { id } = await params
  const body = await request.json().catch(() => null)
  const version = body && typeof body === 'object' && Number.isInteger((body as { version?: unknown }).version)
    ? (body as { version: number }).version
    : null
  if (version === null) return NextResponse.json({ error: 'Reload the expense and try again.' }, { status: 400 })
  const current = await prisma.businessExpense.findFirst({ where: { id, businessId, archivedAt: null } })
  if (!current) return NextResponse.json({ error: 'Expense not found.' }, { status: 404 })
  if (current.version !== version) return NextResponse.json({ error: 'This expense changed elsewhere. Reload it before archiving.' }, { status: 409 })

  const changed = await prisma.$transaction(async (tx) => {
    const result = await tx.businessExpense.updateMany({
      where: { id, businessId, archivedAt: null, version },
      data: { archivedAt: new Date(), updatedById: auth.user.id, version: { increment: 1 } },
    })
    if (result.count !== 1) return false
    await tx.auditLog.create({ data: {
      businessId, userId: auth.user.id, action: 'BUSINESS_EXPENSE_ARCHIVED',
      entityType: 'BusinessExpense', entityId: id,
      oldValues: toAuditJson({ category: current.category, description: current.description, amountMinor: current.amountMinor, currency: current.currency, expenseDate: current.expenseDate, locationId: current.locationId, vendor: current.vendor, paymentMethod: current.paymentMethod, referenceNumber: current.referenceNumber, notes: current.notes }),
      newValues: toAuditJson({ archivedAt: new Date().toISOString(), version: version + 1 }),
    } })
    const settings = await tx.businessExpenseSettings.findUnique({ where: { businessId } })
    if (settings?.completeThrough) {
      await tx.businessExpenseSettings.update({ where: { businessId }, data: { completeThrough: null, updatedById: auth.user.id } })
      await tx.auditLog.create({ data: {
        businessId, userId: auth.user.id, action: 'BUSINESS_EXPENSE_SETTINGS_UPDATED', entityType: 'BusinessExpenseSettings', entityId: settings.id,
        oldValues: toAuditJson({ completeThrough: settings.completeThrough }), newValues: toAuditJson({ completeThrough: null, reason: 'Expense ledger changed; owner must confirm coverage again.' }),
      } })
    }
    return true
  })
  if (!changed) return NextResponse.json({ error: 'This expense changed elsewhere. Reload it before archiving.' }, { status: 409 })
  return NextResponse.json({ archived: true })
}
