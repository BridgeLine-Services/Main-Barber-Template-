import { prisma } from '@/lib/prisma'
import type { OrgContext } from './resolve'
import { can } from './capabilities'
import { buildConfigAuditEntry } from './config-audit'

export type EmployeeGroupView = {
  id: string
  name: string
  description: string | null
  active: boolean
  memberIds: string[]
  members: Array<{ id: string; name: string; active: boolean; eligible: boolean }>
}

export function canManageEmployeeGroups(context: OrgContext): boolean {
  return can(context.role, 'employee-groups.manage')
}

async function eligibleMemberIds(context: OrgContext, userIds: string[]) {
  const ids = [...new Set(userIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))]
  if (ids.length === 0) return []
  const now = new Date()
  const [members, assignments, locations] = await Promise.all([
    prisma.organizationMember.findMany({
      where: { organizationId: context.organizationId, userId: { in: ids }, status: 'ACTIVE' },
      select: { userId: true },
    }),
    prisma.staffLocationAssignment.findMany({
      where: {
        organizationId: context.organizationId,
        userId: { in: ids },
        businessId: { in: context.locationBusinessIds },
        effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      },
      select: { userId: true, businessId: true },
    }),
    prisma.organizationLocation.findMany({
      where: { organizationId: context.organizationId, businessId: { in: context.locationBusinessIds }, status: { not: 'closed' } },
      select: { businessId: true },
    }),
  ])
  const activeMemberIds = new Set(members.map((member) => member.userId))
  const openLocationIds = new Set(locations.map((location) => location.businessId))
  const assignedIds = new Set(assignments.filter((assignment) => openLocationIds.has(assignment.businessId)).map((row) => row.userId))
  return ids.filter((id) => activeMemberIds.has(id) && assignedIds.has(id))
}

export async function listEligibleEmployees(context: OrgContext) {
  if (!canManageEmployeeGroups(context)) return []
  const memberships = await prisma.organizationMember.findMany({
    where: { organizationId: context.organizationId, status: 'ACTIVE' },
    select: { userId: true },
  })
  const ids = await eligibleMemberIds(context, memberships.map((member) => member.userId))
  const users = ids.length
    ? await prisma.user.findMany({ where: { id: { in: ids }, isActive: true }, select: { id: true, name: true } })
    : []
  return users.sort((a, b) => a.name.localeCompare(b.name))
}

export async function listEmployeeGroups(context: OrgContext, includeInactive = false): Promise<EmployeeGroupView[]> {
  const groups = await prisma.organizationEmployeeGroup.findMany({
    where: { organizationId: context.organizationId, ...(includeInactive ? {} : { active: true }) },
    orderBy: [{ active: 'desc' }, { name: 'asc' }],
    include: { members: { select: { userId: true } } },
  })
  const userIds = [...new Set(groups.flatMap((group) => group.members.map((member) => member.userId)))]
  const users = userIds.length
    ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, businessId: true, isActive: true } })
    : []
  const now = new Date()
  const scopedAssignments = userIds.length && context.locationBusinessIds.length
    ? await prisma.staffLocationAssignment.findMany({
        where: {
          organizationId: context.organizationId,
          userId: { in: userIds },
          businessId: { in: context.locationBusinessIds },
          effectiveFrom: { lte: now },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        },
        select: { userId: true },
      })
    : []
  const activeMemberships = await prisma.organizationMember.findMany({
    where: { organizationId: context.organizationId, status: 'ACTIVE', userId: { in: userIds } },
    select: { userId: true },
  })
  const activeIds = new Set(activeMemberships.map((membership) => membership.userId))
  const assignedIds = new Set(scopedAssignments.map((assignment) => assignment.userId))
  const userById = new Map(users.map((user) => [user.id, user]))
  return groups.map((group) => {
    const members = group.members.map(({ userId }) => {
      const user = userById.get(userId)
      const active = Boolean(user?.isActive && activeIds.has(userId))
      return {
        id: userId,
        name: user?.name ?? 'Former team member',
        active,
        eligible: active && assignedIds.has(userId),
      }
    })
    return { id: group.id, name: group.name, description: group.description, active: group.active, memberIds: group.members.map((member) => member.userId), members }
  })
}

export async function createEmployeeGroup(context: OrgContext, actorId: string, input: { name: string; description?: string | null; memberIds?: string[] }) {
  if (!canManageEmployeeGroups(context)) return { ok: false as const, status: 403, error: 'Your role cannot manage employee groups.' }
  const name = input.name.trim()
  const description = input.description?.trim() || null
  if (!name || name.length > 80 || (description?.length ?? 0) > 500) {
    return { ok: false as const, status: 400, error: 'Enter a group name up to 80 characters and a description up to 500 characters.' }
  }
  let memberIds: string[]
  try {
    memberIds = await eligibleMemberIds(context, input.memberIds ?? [])
  } catch {
    return { ok: false as const, status: 500, error: 'Employee eligibility could not be checked. Nothing was saved.' }
  }
  if (memberIds.length !== new Set(input.memberIds ?? []).size) {
    return { ok: false as const, status: 400, error: 'Every selected person must have active organization access and an open location assignment.' }
  }
  try {
    const group = await prisma.$transaction(async (tx) => {
      const created = await tx.organizationEmployeeGroup.create({
        data: { organizationId: context.organizationId, name, description, createdById: actorId },
      })
      if (memberIds.length) {
        await tx.organizationEmployeeGroupMember.createMany({
          data: memberIds.map((userId) => ({ organizationId: context.organizationId, groupId: created.id, userId })),
        })
      }
      await tx.organizationConfigAudit.create({
        data: buildConfigAuditEntry({
          organizationId: context.organizationId,
          actorId,
          action: 'employee-group.create',
          entity: 'OrganizationEmployeeGroup',
          entityId: created.id,
          summary: `Created employee group “${name}” with ${memberIds.length} member${memberIds.length === 1 ? '' : 's'}.`,
          newValue: { name, description, memberCount: memberIds.length },
          at: new Date().toISOString(),
        }),
      })
      return created
    })
    return { ok: true as const, groupId: group.id }
  } catch {
    return { ok: false as const, status: 409, error: 'A group with that name may already exist, or the change could not be saved.' }
  }
}

export async function updateEmployeeGroup(context: OrgContext, actorId: string, groupId: string, input: { name?: string; description?: string | null; active?: boolean; memberIds?: string[] }) {
  if (!canManageEmployeeGroups(context)) return { ok: false as const, status: 403, error: 'Your role cannot manage employee groups.' }
  let current
  try {
    current = await prisma.organizationEmployeeGroup.findFirst({
      where: { id: groupId, organizationId: context.organizationId },
      include: { members: { select: { userId: true } } },
    })
  } catch {
    return { ok: false as const, status: 500, error: 'The group could not be checked just now.' }
  }
  if (!current) return { ok: false as const, status: 404, error: 'That group could not be found.' }
  const name = input.name === undefined ? current.name : input.name.trim()
  const description = input.description === undefined ? current.description : input.description?.trim() || null
  if (!name || name.length > 80 || (description?.length ?? 0) > 500) {
    return { ok: false as const, status: 400, error: 'Enter a group name up to 80 characters and a description up to 500 characters.' }
  }
  let memberIds = current.members.map((member) => member.userId)
  if (input.memberIds !== undefined) {
    const requestedIds = [...new Set(input.memberIds.map((id) => id.trim()).filter(Boolean))]
    let eligibleIds: Set<string>
    try {
      eligibleIds = new Set(await eligibleMemberIds(context, requestedIds))
    } catch {
      return { ok: false as const, status: 500, error: 'Employee eligibility could not be checked. Nothing was changed.' }
    }
    const existingIds = new Set(current.members.map((member) => member.userId))
    if (requestedIds.some((id) => !eligibleIds.has(id) && !existingIds.has(id))) {
      return { ok: false as const, status: 400, error: 'New group members must have active organization access and an open location assignment.' }
    }
    memberIds = requestedIds
  }
  try {
    await prisma.$transaction(async (tx) => {
      await tx.organizationEmployeeGroup.update({ where: { id: current.id }, data: { name, description, ...(input.active === undefined ? {} : { active: input.active }) } })
      if (input.memberIds !== undefined) {
        await tx.organizationEmployeeGroupMember.deleteMany({ where: { groupId: current.id, organizationId: context.organizationId } })
        if (memberIds.length) await tx.organizationEmployeeGroupMember.createMany({ data: memberIds.map((userId) => ({ organizationId: context.organizationId, groupId: current.id, userId })) })
      }
      await tx.organizationConfigAudit.create({
        data: buildConfigAuditEntry({
          organizationId: context.organizationId,
          actorId,
          action: input.active === false ? 'employee-group.deactivate' : input.active === true ? 'employee-group.reactivate' : 'employee-group.update',
          entity: 'OrganizationEmployeeGroup',
          entityId: current.id,
          summary: `${input.active === false ? 'Deactivated' : input.active === true ? 'Reactivated' : 'Updated'} employee group “${name}”.`,
          previousValue: { name: current.name, description: current.description, active: current.active, memberCount: current.members.length },
          newValue: { name, description, active: input.active ?? current.active, memberCount: memberIds.length },
          at: new Date().toISOString(),
        }),
      })
    })
    return { ok: true as const, groupId: current.id }
  } catch {
    return { ok: false as const, status: 409, error: 'The group could not be updated. Check its name and try again.' }
  }
}

export async function resolveActiveEmployeeGroup(context: OrgContext, groupId: string) {
  const group = await prisma.organizationEmployeeGroup.findFirst({
    where: { id: groupId, organizationId: context.organizationId, active: true },
    include: { members: { select: { userId: true } } },
  })
  if (!group) return null
  const eligible = await eligibleMemberIds(context, group.members.map((member) => member.userId))
  const now = new Date()
  const assignments = eligible.length
    ? await prisma.staffLocationAssignment.findMany({
        where: {
          organizationId: context.organizationId,
          userId: { in: eligible },
          businessId: { in: context.locationBusinessIds },
          effectiveFrom: { lte: now },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
        },
        select: { userId: true, businessId: true },
      })
    : []
  const locations = await prisma.organizationLocation.findMany({
    where: { organizationId: context.organizationId, businessId: { in: context.locationBusinessIds }, status: { not: 'closed' } },
    select: { businessId: true },
  })
  const open = new Set(locations.map((location) => location.businessId))
  const validAssignments = assignments.filter((assignment) => open.has(assignment.businessId))
  return { id: group.id, name: group.name, userIds: eligible, businessIds: [...new Set(validAssignments.map((row) => row.businessId))] }
}
