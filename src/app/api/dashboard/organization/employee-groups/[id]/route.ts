import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth-helpers'
import { resolveOrganizationContext } from '@/lib/organization/resolve'
import { updateEmployeeGroup } from '@/lib/organization/employee-groups'

export const dynamic = 'force-dynamic'

type RouteContext = { params: Promise<{ id: string }> }

export async function PATCH(request: NextRequest, route: RouteContext) {
  const auth = await requireAuth()
  if (!auth.success) return auth.response
  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) return NextResponse.json({ error: 'You are not a member of an organization.' }, { status: 403 })
  const { id } = await route.params
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Check the group details and try again.' }, { status: 400 })
  const input = body as { name?: unknown; description?: unknown; active?: unknown; memberIds?: unknown }
  if ((input.name !== undefined && typeof input.name !== 'string') ||
      (input.description !== undefined && input.description !== null && typeof input.description !== 'string') ||
      (input.active !== undefined && typeof input.active !== 'boolean') ||
      (input.memberIds !== undefined && (!Array.isArray(input.memberIds) || input.memberIds.some((memberId) => typeof memberId !== 'string')))) {
    return NextResponse.json({ error: 'Check the group details and selected people.' }, { status: 400 })
  }
  const result = await updateEmployeeGroup(resolved.context, auth.user.id, id, {
    ...(typeof input.name === 'string' ? { name: input.name } : {}),
    ...(input.description !== undefined ? { description: typeof input.description === 'string' ? input.description : null } : {}),
    ...(typeof input.active === 'boolean' ? { active: input.active } : {}),
    ...(Array.isArray(input.memberIds) ? { memberIds: input.memberIds as string[] } : {}),
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ success: true, id: result.groupId })
}
