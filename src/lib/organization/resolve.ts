/**
 * Resolving an organization from the session, never from the request (Priority 2).
 *
 * The directive is explicit: an organization id supplied by the browser is not proof of
 * access. So this module's only input is a user id that came from the server-side session,
 * and it answers with the organization that user actually belongs to plus the locations
 * they may act on. A caller that needs a location checks the returned list; it never trusts
 * a location id it was handed.
 */

import { prisma } from '@/lib/prisma'
import { withOrganization } from '@/lib/tenant-context'
import type { Prisma } from '@prisma/client'
import { normaliseRole, type Capability, type OrgRole, can } from './capabilities'

export interface OrgContext {
  organizationId: string
  organizationName: string
  membershipId: string
  role: OrgRole
  /** Regions this member may act on. Empty means every region. */
  regions: string[]
  allRegions: boolean
  /** The locations this person may act on, resolved from membership and assignment. */
  locationBusinessIds: string[]
  /** The location a location-level member primarily works at, when known. */
  homeBusinessId: string | null
}

export type OrgContextFailure = 'no-membership' | 'suspended' | 'unrecognised-role' | 'read-failed'

/**
 * A single shape rather than a discriminated union: this repository compiles with
 * strictNullChecks off, where literal-type narrowing does not survive, and a shape that
 * cannot be narrowed is a bug waiting to happen. `context` is null exactly when `ok` is
 * false, and every caller must check both.
 */
export interface OrgContextResult {
  ok: boolean
  context: OrgContext | null
  reason: OrgContextFailure | null
  message: string | null
}

const FAILURE_MESSAGE: Record<OrgContextFailure, string> = {
  'no-membership': 'You are not a member of an organization. A single shop works without one.',
  suspended: 'Your organization membership is not active. Ask the organization owner to restore it.',
  'unrecognised-role': 'Your organization role is not recognised, so no organization access is granted.',
  'read-failed': 'Your organization details could not be read just now. Nothing was changed.',
}

export interface LocationAssignmentScope {
  businessId: string
  effectiveFrom: Date
  effectiveTo: Date | null
}

/** Merge the session-derived home scope with assignments that are effective at this instant. */
export function locationsWithEffectiveAssignments(
  locations: Array<{ businessId: string; status: string }>,
  baseBusinessIds: string[],
  assignments: LocationAssignmentScope[],
  at: Date,
): string[] {
  const visibleIds = new Set(baseBusinessIds)
  for (const assignment of assignments) {
    if (assignment.effectiveFrom <= at && (!assignment.effectiveTo || assignment.effectiveTo > at)) {
      visibleIds.add(assignment.businessId)
    }
  }
  return locations
    .filter((location) => location.status !== 'closed' && visibleIds.has(location.businessId))
    .map((location) => location.businessId)
}

/**
 * How the first membership is discovered.
 *
 * With RLS enforced, `organizationMember.findMany({ where: { userId } })` returns nothing: the
 * caller has no organization context yet, and the policy refuses to invent one. The staged
 * `app_organization_memberships(userId)` function answers exactly one question, for exactly one
 * user id, and returns organization ids and membership columns only. The full membership row,
 * with its regions, allRegions flag and organization name, is then read inside that
 * organization's transaction.
 *
 * `prisma` (default) keeps today's single read, which is what every deployment without RLS uses.
 */
function organizationResolverMode(): 'prisma' | 'function' {
  const configured = process.env.TENANT_RESOLVER?.trim().toLowerCase()
  if (configured === 'function') return 'function'
  return 'prisma'
}

/** Candidate organization ids for a user, from the narrow bootstrap function. */
async function bootstrapOrganizationIds(userId: string): Promise<string[]> {
  const rows = await prisma
    .$queryRaw<Array<{ organizationId: string }>>`SELECT "organizationId" FROM app_organization_memberships(${userId})`
    .catch(() => [] as Array<{ organizationId: string }>)
  return rows.map((row) => row.organizationId)
}

/**
 * Load the full membership inside the organization it belongs to, so the row is read under the
 * boundary the policy expects. The earliest active membership wins, as it does in the direct read.
 */
async function firstActiveMembership(
  userId: string,
  organizationIds: string[],
): Promise<Prisma.OrganizationMemberGetPayload<{ include: { organization: true } }> | null> {
  const loaded: Array<Prisma.OrganizationMemberGetPayload<{ include: { organization: true } }>> = []
  for (const organizationId of organizationIds) {
    const membership = await withOrganization(organizationId, (tx) => tx.organizationMember.findFirst({
      where: { userId, organizationId, status: 'ACTIVE' },
      include: { organization: true },
      orderBy: { createdAt: 'asc' },
    })).catch(() => null)
    if (membership && membership.organization.deactivatedAt === null) loaded.push(membership)
  }
  loaded.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  return loaded[0] ?? null
}

export async function resolveOrganizationContext(userId: string | null | undefined): Promise<OrgContextResult> {
  if (!userId) return { ok: false, context: null, reason: 'no-membership', message: FAILURE_MESSAGE['no-membership'] }

  const resolver = organizationResolverMode()
  type MembershipWithOrganization = Prisma.OrganizationMemberGetPayload<{ include: { organization: true } }>
  let active: MembershipWithOrganization | null = null
  try {
    if (resolver === 'function') {
      const organizationIds = await bootstrapOrganizationIds(userId)
      if (organizationIds.length === 0) {
        return { ok: false, context: null, reason: 'no-membership', message: FAILURE_MESSAGE['no-membership'] }
      }
      active = await firstActiveMembership(userId, organizationIds)
    } else {
      const memberships = await prisma.organizationMember.findMany({
        where: { userId },
        include: { organization: true },
        orderBy: { createdAt: 'asc' },
      })
      if (memberships.length === 0) {
        return { ok: false, context: null, reason: 'no-membership', message: FAILURE_MESSAGE['no-membership'] }
      }
      active = memberships.find((m) => m.status === 'ACTIVE' && m.organization.deactivatedAt === null) ?? null
    }
  } catch {
    return { ok: false, context: null, reason: 'read-failed', message: FAILURE_MESSAGE['read-failed'] }
  }

  if (!active) return { ok: false, context: null, reason: 'suspended', message: FAILURE_MESSAGE.suspended }

  const role = normaliseRole(active.role)
  if (!role) return { ok: false, context: null, reason: 'unrecognised-role', message: FAILURE_MESSAGE['unrecognised-role'] }

  // The membership lookup above was guarded; these three lookups were not, so a
  // database error here could hand a caller a partially resolved context. Every
  // failure now returns the same controlled, fail-closed result.
  const loadScope = async (db: Prisma.TransactionClient | typeof prisma) => {
    let visible: Array<{ businessId: string; region: string | null; status: string }>
    const locations = await db.organizationLocation.findMany({
      where: { organizationId: active.organizationId },
      select: { businessId: true, region: true, status: true },
    })

    const user = await db.user.findUnique({ where: { id: userId }, select: { businessId: true } })
    const homeBusinessId: string | null = user?.businessId ?? null

    visible = locations.filter((l) => l.status !== 'closed')
    if (role === 'REGIONAL_MANAGER') {
      // Fail closed. An empty region list used to skip this filter entirely, so a
      // regional manager whose regions were never set could see every location in
      // the organization. All-region access is now an explicit, auditable grant;
      // without it, a manager sees the regions they were given and nothing else.
      // Explicit per-location assignments are added below, as before.
      visible = active.allRegions
        ? visible
        : visible.filter((l) => l.region !== null && active.regions.includes(l.region))
    }
    if (role === 'FRANCHISE_OWNER' || role === 'LOCATION_MANAGER' || role === 'BARBER') {
      // A location-level role sees only the location it belongs to.
      visible = visible.filter((l) => l.businessId === homeBusinessId)
    }

    // Explicit, currently effective assignments authorize additional locations. Franchise
    // owners may operate several assigned franchises; their home shop is not the whole scope.
    if (role === 'FRANCHISE_OWNER' || role === 'REGIONAL_MANAGER' || role === 'BARBER' || role === 'LOCATION_MANAGER') {
      const now = new Date()
      const assignments = await db.staffLocationAssignment.findMany({
        where: { organizationId: active.organizationId, userId },
        select: { businessId: true, effectiveFrom: true, effectiveTo: true },
      })
      visible = locations.filter((location) =>
        visible.some((item) => item.businessId === location.businessId),
      )
      visible = locationsWithEffectiveAssignments(locations, visible.map((location) => location.businessId), assignments, now)
        .map((businessId) => locations.find((location) => location.businessId === businessId)!)
    }
    return { visible, homeBusinessId }
  }

  let visible: Array<{ businessId: string; region: string | null; status: string }> = []
  let homeBusinessId: string | null = null
  try {
    // Organization rows are read under the organization boundary the membership established, so
    // the same code works with policies enforced. The direct path is kept for deployments that
    // have not switched the resolver on.
    const scope = resolver === 'function'
      ? await withOrganization(active.organizationId, loadScope)
      : await loadScope(prisma)
    visible = scope.visible
    homeBusinessId = scope.homeBusinessId
  } catch {
    return { ok: false, context: null, reason: 'read-failed', message: FAILURE_MESSAGE['read-failed'] }
  }

  return {
    ok: true,
    reason: null,
    message: null,
    context: {
      organizationId: active.organizationId,
      organizationName: active.organization.name,
      membershipId: active.id,
      role,
      regions: active.regions,
      allRegions: active.allRegions,
      locationBusinessIds: visible.map((l) => l.businessId),
      homeBusinessId,
    },
  }
}

/** Does this context include the location? Never called with an id from the browser alone. */
export function hasLocationAccess(context: OrgContext, businessId: string): boolean {
  return context.locationBusinessIds.includes(businessId)
}

/** Capability check that also proves the location, when one is involved. */
export function authoriseLocationAction(
  context: OrgContext,
  businessId: string,
  capability: Capability,
): { allowed: boolean; reason: string } {
  if (!can(context.role, capability)) {
    return { allowed: false, reason: 'Your role does not include this action.' }
  }
  if (!hasLocationAccess(context, businessId)) {
    return { allowed: false, reason: 'That location is not one you are assigned to.' }
  }
  return { allowed: true, reason: 'Allowed for this location.' }
}
