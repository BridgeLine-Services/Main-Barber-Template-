import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth-helpers'
import { resolveOrganizationContext } from '@/lib/organization/resolve'
import { can } from '@/lib/organization/capabilities'
import { canManageEmployeeGroups, createEmployeeGroup, listEmployeeGroups } from '@/lib/organization/employee-groups'

export const dynamic = 'force-dynamic'

export async function GET() {
  const auth = await requireAuth()
  if (!auth.success) return auth.response
  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) return NextResponse.json({ error: 'You are not a member of an organization.' }, { status: 403 })
  if (!can(resolved.context.role, 'announcements.send')) return NextResponse.json({ error: 'Your role cannot send announcements.' }, { status: 403 })
  try {
    const groups = await listEmployeeGroups(resolved.context, canManageEmployeeGroups(resolved.context))
    return NextResponse.json({ groups: groups.map(({ id, name, description, active, memberIds, members }) => ({
      id, name, description, active,
      ...(canManageEmployeeGroups(resolved.context!) ? { memberIds, members } : {}),
    })) })
  } catch {
    return NextResponse.json({ error: 'Employee groups could not be loaded just now.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth()
  if (!auth.success) return auth.response
  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) return NextResponse.json({ error: 'You are not a member of an organization.' }, { status: 403 })
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Check the group details and try again.' }, { status: 400 })
  const input = body as { name?: unknown; description?: unknown; memberIds?: unknown }
  if (typeof input.name !== 'string' || (input.description != null && typeof input.description !== 'string') ||
      (input.memberIds != null && (!Array.isArray(input.memberIds) || input.memberIds.some((id) => typeof id !== 'string')))) {
    return NextResponse.json({ error: 'Check the group details and selected people.' }, { status: 400 })
  }
  const result = await createEmployeeGroup(resolved.context, auth.user.id, {
    name: input.name,
    description: typeof input.description === 'string' ? input.description : null,
    memberIds: Array.isArray(input.memberIds) ? input.memberIds as string[] : [],
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ success: true, id: result.groupId }, { status: 201 })
}
