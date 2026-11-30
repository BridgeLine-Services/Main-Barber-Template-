import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAuth } from '@/lib/auth-helpers'
import { resolveOrganizationContext } from '@/lib/organization/resolve'
import { transferFranchiseOwner } from '@/lib/organization/franchise-ownership'

export const dynamic = 'force-dynamic'

const transferSchema = z.object({
  assignmentId: z.string().trim().min(1).max(191),
  nextOwnerId: z.string().trim().min(1).max(191),
  effectiveFrom: z.string().datetime(),
  reason: z.string().trim().min(10).max(1000),
  confirmed: z.literal(true),
}).strict()

export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessId: string }> },
) {
  const auth = await requireAuth()
  if (!auth.success) return auth.response
  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) {
    return NextResponse.json({ error: 'You are not an active member of an organization.' }, { status: 403 })
  }
  const parsed = transferSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: 'Confirm the transfer, choose an eligible new owner and effective date, and provide a reason.' }, { status: 400 })
  }
  const { businessId } = await params
  const result = await transferFranchiseOwner(resolved.context, auth.user.id, { ...parsed.data, businessId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ success: true, assignment: result.value })
}
