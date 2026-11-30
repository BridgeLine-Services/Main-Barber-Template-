/**
 * Reading and writing organization announcements (Priority 3, part E: delivery).
 *
 * Every query here is scoped by an OrgContext that came from resolveOrganizationContext.
 * No function accepts an organization id, a recipient list or a business id from a
 * request, so the browser cannot choose an audience or a reader.
 *
 * In-app visibility and the immutable recipient snapshot are recorded here. Eligible
 * email is queued through the existing notification worker; SMS stays disabled by default.
 */

import { createHash } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import type { AnnouncementDraft, LocationRef } from './announcements'
import { resolveActiveEmployeeGroup } from './employee-groups'
import { resolveAnnouncementRecipients, queueAnnouncementDelivery } from './announcement-channels'
import { isTwilioConfigured } from '@/lib/twilio'
import {
  announcementReaches,
  buildInbox,
  markReadVerdict,
  planDelivery,
  type AnnouncementRecord,
  type InboxItem,
  type ViewerScope,
} from './announcement-inbox'
import { buildConfigAuditEntry } from './config-audit'
import type { OrgContext } from './resolve'

const INBOX_LIMIT = 50

function viewerFrom(context: OrgContext, userId: string): ViewerScope {
  return {
    userId,
    organizationId: context.organizationId,
    role: context.role,
    businessIds: context.locationBusinessIds,
  }
}

export function unreadAnnouncementCountWhere(
  organizationId: string,
  userId: string,
  visibleBusinessIds: string[],
) {
  return {
    organizationId,
    publishedAt: { not: null },
    OR: [
      {
        AND: [
          { audienceType: { not: 'group' } },
          { resolvedBusinessIds: { hasSome: visibleBusinessIds } },
        ],
      },
      { audienceType: 'group', recipientUserIds: { has: userId } },
    ],
    reads: { none: { organizationId, userId } },
  }
}

/** One scoped aggregate query; null means the count could not be verified. */
export async function countUnreadAnnouncementInbox(
  organizationId: string,
  userId: string,
  visibleBusinessIds: string[],
): Promise<number | null> {
  if (visibleBusinessIds.length === 0) return 0
  try {
    return await prisma.organizationAnnouncement.count({
      where: unreadAnnouncementCountWhere(organizationId, userId, visibleBusinessIds),
    })
  } catch {
    return null
  }
}

/** Location references for the organization, used to resolve an audience at send time. */
export async function loadOrganizationLocationRefs(organizationId: string): Promise<LocationRef[]> {
  const rows = await prisma.organizationLocation.findMany({
    where: { organizationId },
    select: { businessId: true, region: true, status: true },
  })
  return rows.map((row) => ({ businessId: row.businessId, region: row.region, status: row.status }))
}

interface InboxRow {
  id: string
  organizationId: string
  title: string
  body: string
  audienceType: string
  audienceValues: string[]
  resolvedBusinessIds: string[]
  recipientUserIds: string[]
  authorId: string
  publishedAt: Date | null
  createdAt: Date
}

export interface InboxResult {
  items: InboxItem[]
  unread: number
  /** How many sent announcements exist in the organization, for the empty state. */
  deliveredToOrganization: number
  readFailed: boolean
}

/**
 * The announcements this person may see, with their own read state.
 *
 * Announcements are read for the resolved organization only, receipts are read with a
 * userId filter, and visibility is decided by announcementReaches rather than by the
 * query, so a row that reached another location can never appear here even if the query
 * were widened by mistake.
 */
export async function loadAnnouncementInbox(context: OrgContext, userId: string): Promise<InboxResult> {
  const viewer = viewerFrom(context, userId)

  let rows: InboxRow[] = []
  try {
    rows = await prisma.organizationAnnouncement.findMany({
      where: { organizationId: context.organizationId, publishedAt: { not: null } },
      orderBy: { publishedAt: 'desc' },
      take: INBOX_LIMIT,
      select: {
        id: true,
        organizationId: true,
        title: true,
        body: true,
        audienceType: true,
        audienceValues: true,
        resolvedBusinessIds: true,
        recipientUserIds: true,
        authorId: true,
        publishedAt: true,
        createdAt: true,
      },
    })
  } catch {
    return { items: [], unread: 0, deliveredToOrganization: 0, readFailed: true }
  }

  const ids = rows.map((row) => row.id)
  const authorIds = Array.from(new Set(rows.map((row) => row.authorId)))

  let receipts: Array<{ announcementId: string; readAt: Date }> = []
  let authors: Array<{ id: string; name: string | null }> = []
  let businessNames: Array<{ id: string; name: string }> = []
  let readFailed = false

  try {
    receipts = ids.length
      ? await prisma.organizationAnnouncementRead.findMany({
          // userId comes from the session. Another person's receipt is never selected.
          where: { userId, organizationId: context.organizationId, announcementId: { in: ids } },
          select: { announcementId: true, readAt: true },
        })
      : []
  } catch {
    // A failed read of receipts shows announcements as new rather than claiming they were seen.
    readFailed = true
  }

  try {
    authors = authorIds.length
      ? await prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, name: true } })
      : []
    businessNames = context.locationBusinessIds.length
      ? await prisma.business.findMany({
          where: { id: { in: context.locationBusinessIds } },
          select: { id: true, name: true },
        })
      : []
  } catch {
    authors = []
    businessNames = []
  }

  const nameById = new Map(authors.map((author) => [author.id, author.name]))
  const locationNames: Record<string, string> = {}
  for (const business of businessNames) locationNames[business.id] = business.name

  const readMap: Record<string, string> = {}
  for (const receipt of receipts) readMap[receipt.announcementId] = receipt.readAt.toISOString()

  const records: AnnouncementRecord[] = rows.map((row) => ({
    id: row.id,
    organizationId: row.organizationId,
    title: row.title,
    body: row.body,
    audienceType: row.audienceType,
    audienceValues: row.audienceValues,
    resolvedBusinessIds: row.resolvedBusinessIds,
    recipientUserIds: row.recipientUserIds,
    authorId: row.authorId,
    authorName: nameById.get(row.authorId) ?? null,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
  }))

  const built = buildInbox(records, readMap, viewer, locationNames)
  return {
    items: built.items,
    unread: built.unread,
    deliveredToOrganization: records.length,
    readFailed,
  }
}

export interface AnnouncementPreview {
  ok: boolean
  reason: string | null
  error: string | null
  fingerprint: string | null
  businessIds: string[]
  audienceLabel: string
  explanation: string
  counts: { inApp: number; email: number; sms: number }
  smsEnabled: boolean
  exclusions: Array<{ reason: string; count: number; explanation: string }>
  recipientUserIds: string[]
  emailRecipients: Awaited<ReturnType<typeof resolveAnnouncementRecipients>>['email']
  smsRecipients: Awaited<ReturnType<typeof resolveAnnouncementRecipients>>['sms']
  audienceValues: string[]
}

export async function previewAnnouncement(context: OrgContext, draft: Partial<AnnouncementDraft>): Promise<AnnouncementPreview> {
  const fail = (reason: string, error: string, audienceLabel = ''): AnnouncementPreview => ({
    ok: false, reason, error, fingerprint: null, businessIds: [], audienceLabel, explanation: '',
    counts: { inApp: 0, email: 0, sms: 0 }, smsEnabled: false, exclusions: [], recipientUserIds: [], emailRecipients: [], smsRecipients: [], audienceValues: [],
  })
  let locations: LocationRef[]
  try {
    locations = await loadOrganizationLocationRefs(context.organizationId)
  } catch {
    return fail('read-failed', 'Locations could not be checked just now. Nothing was sent.')
  }
  const isGroup = draft.audience?.type === 'group'
  const groupId = isGroup ? draft.audience?.values?.[0] : undefined
  let group: Awaited<ReturnType<typeof resolveActiveEmployeeGroup>> = null
  try {
    group = groupId ? await resolveActiveEmployeeGroup(context, groupId) : null
  } catch {
    return fail('read-failed', 'The employee group could not be checked. Nothing was sent.')
  }
  const plan = planDelivery({
    draft,
    senderRole: context.role,
    senderBusinessIds: context.locationBusinessIds,
    locations,
    group: group ? { ...group } : null,
  })
  if (!plan.ok) {
    const forbidden = plan.errors.some((error) => /role cannot send/i.test(error))
    return fail(forbidden ? 'not-permitted' : 'invalid', plan.errors.join(' '), plan.audienceLabel)
  }
  try {
    const recipients = await resolveAnnouncementRecipients({
      organizationId: context.organizationId,
      businessIds: plan.businessIds,
      smsEnabled: isTwilioConfigured(),
      ...(group ? { userIds: group.userIds } : {}),
    })
    const audienceValues = group ? [group.id, group.name] : plan.audience?.values ?? []
    const fingerprint = createHash('sha256').update(JSON.stringify({
      title: (draft.title ?? '').trim(), body: (draft.body ?? '').trim(), audienceValues,
      businessIds: plan.businessIds,
      inApp: recipients.inAppUserIds,
      email: recipients.email.map((row) => [row.userId, row.email, row.businessId]),
      sms: recipients.sms.map((row) => [row.userId, row.phone, row.businessId]),
      exclusions: recipients.excluded.map(({ userId, reason }) => [userId, reason]),
      smsEnabled: recipients.smsEnabled,
    })).digest('hex')
    const reasons = new Map<string, { count: number; explanation: string }>()
    for (const item of recipients.excluded) {
      const existing = reasons.get(item.reason)
      reasons.set(item.reason, { count: (existing?.count ?? 0) + 1, explanation: item.explanation })
    }
    return {
      ok: true, reason: null, error: null, fingerprint, businessIds: plan.businessIds,
      audienceLabel: plan.audienceLabel, explanation: plan.explanation,
      counts: { inApp: recipients.inAppUserIds.length, email: recipients.email.length, sms: recipients.sms.length },
      smsEnabled: recipients.smsEnabled,
      exclusions: [...reasons].map(([reason, value]) => ({ reason, ...value })),
      recipientUserIds: recipients.inAppUserIds,
      emailRecipients: recipients.email,
      smsRecipients: recipients.sms,
      audienceValues,
    }
  } catch {
    return fail('read-failed', 'The recipient list could not be checked. Nothing was sent.', plan.audienceLabel)
  }
}

export interface PublishResult {
  ok: boolean
  reason: string | null
  error: string | null
  id: string | null
  businessIds: string[]
  audienceLabel: string
  explanation: string
  queued?: number
  preview?: AnnouncementPreview
}

/** Re-resolve the audience at confirmation and publish only the reviewed snapshot. */
export async function publishAnnouncement(
  context: OrgContext,
  userId: string,
  draft: Partial<AnnouncementDraft>,
  expectedFingerprint: string,
  idempotencyKey: string,
): Promise<PublishResult> {
  const prior = await prisma.organizationAnnouncement.findFirst({
    where: { organizationId: context.organizationId, authorId: userId, idempotencyKey },
    select: { id: true, resolvedBusinessIds: true, audienceValues: true, audienceType: true },
  })
  if (prior) return { ok: true, reason: null, error: null, id: prior.id, businessIds: prior.resolvedBusinessIds, audienceLabel: prior.audienceType === 'group' ? `Employee group: ${prior.audienceValues[1] ?? 'selected group'}` : '', explanation: 'This announcement was already published.', queued: 0 }

  const preview = await previewAnnouncement(context, draft)
  if (!preview.ok) return { ok: false, reason: preview.reason, error: preview.error, id: null, businessIds: [], audienceLabel: preview.audienceLabel, explanation: preview.explanation }
  if (preview.fingerprint !== expectedFingerprint) {
    return { ok: false, reason: 'preview-changed', error: 'The audience changed since you reviewed it. Review the updated recipient summary before sending.', id: null, businessIds: preview.businessIds, audienceLabel: preview.audienceLabel, explanation: preview.explanation, preview }
  }

  const audienceType = draft.audience?.type ?? 'all'
  const title = (draft.title ?? '').trim()
  const body = (draft.body ?? '').trim()
  let created
  try {
    created = await prisma.$transaction(async (tx) => {
      const announcement = await tx.organizationAnnouncement.create({
        data: {
          organizationId: context.organizationId,
          title,
          body,
          audienceType,
          audienceValues: preview.audienceValues,
          resolvedBusinessIds: preview.businessIds,
          recipientUserIds: preview.recipientUserIds,
          idempotencyKey,
          authorId: userId,
          publishedAt: new Date(),
        },
        select: { id: true },
      })
      await tx.organizationConfigAudit.create({
        data: buildConfigAuditEntry({
          organizationId: context.organizationId,
          actorId: userId,
          action: 'announcement.publish',
          entity: 'OrganizationAnnouncement',
          entityId: announcement.id,
          summary: `Published “${title}” to ${preview.counts.inApp} eligible people (${preview.audienceLabel}).`,
          newValue: { title, audienceType, audienceValues: preview.audienceValues, resolvedBusinessIds: preview.businessIds, recipientCount: preview.recipientUserIds.length },
          at: new Date().toISOString(),
        }),
      })
      return { id: announcement.id }
    })
  } catch {
    const duplicate = await prisma.organizationAnnouncement.findFirst({
      where: { organizationId: context.organizationId, authorId: userId, idempotencyKey },
      select: { id: true, resolvedBusinessIds: true },
    }).catch(() => null)
    if (duplicate) return { ok: true, reason: null, error: null, id: duplicate.id, businessIds: duplicate.resolvedBusinessIds, audienceLabel: preview.audienceLabel, explanation: 'This announcement was already published.' }
    return { ok: false, reason: 'write-failed', error: 'The announcement could not be saved. Nothing was sent.', id: null, businessIds: [], audienceLabel: preview.audienceLabel, explanation: preview.explanation }
  }

  let queued = 0
  let deliveryWarning: string | null = null
  const deliveryBusinessId = preview.businessIds[0]
  if (!deliveryBusinessId) {
    deliveryWarning = 'The announcement is available in-app, but no open location remained for outbound delivery.'
  } else {
    try {
      const queue = await queueAnnouncementDelivery({
        announcementId: created.id,
        organizationId: context.organizationId,
        businessId: deliveryBusinessId,
        title,
        body,
        recipients: {
          inAppUserIds: preview.recipientUserIds,
          email: preview.emailRecipients,
          sms: preview.smsRecipients,
          excluded: [],
          smsEnabled: preview.smsEnabled,
        },
      })
      queued = queue.queued
      deliveryWarning = queue.error
    } catch {
      deliveryWarning = 'The announcement is available in-app, but outbound notifications could not be queued. Review delivery status before retrying.'
    }
  }

  return {
    ok: true,
    reason: null,
    error: deliveryWarning,
    id: created.id,
    businessIds: preview.businessIds,
    audienceLabel: preview.audienceLabel,
    explanation: preview.explanation,
    queued,
  }
}

export interface MarkReadResult {
  ok: boolean
  status: number
  error: string | null
  readAt: string | null
}

/**
 * Mark one announcement read for the signed-in person.
 *
 * The lookup is scoped to the resolved organization, and the row is then checked against
 * the reader's own locations. A row from another organization answers 404 rather than
 * 403, so its existence is not confirmed.
 */
export async function markAnnouncementRead(
  context: OrgContext,
  userId: string,
  announcementId: string,
): Promise<MarkReadResult> {
  if (typeof announcementId !== 'string' || announcementId.trim().length === 0) {
    return { ok: false, status: 400, error: 'That announcement could not be identified.', readAt: null }
  }

  let row
  try {
    row = await prisma.organizationAnnouncement.findFirst({
      where: { id: announcementId, organizationId: context.organizationId },
      select: {
        id: true,
        organizationId: true,
        title: true,
        body: true,
        audienceType: true,
        audienceValues: true,
        resolvedBusinessIds: true,
        recipientUserIds: true,
        authorId: true,
        publishedAt: true,
        createdAt: true,
      },
    })
  } catch {
    return { ok: false, status: 500, error: 'The announcement could not be read just now. Nothing was changed.', readAt: null }
  }

  if (!row) {
    return { ok: false, status: 404, error: 'That announcement could not be found.', readAt: null }
  }

  const verdict = markReadVerdict(row as AnnouncementRecord, viewerFrom(context, userId))
  if (!verdict.visible) {
    return { ok: false, status: 403, error: verdict.reason, readAt: null }
  }

  try {
    const receipt = await prisma.organizationAnnouncementRead.upsert({
      where: { announcementId_userId: { announcementId: row.id, userId } },
      create: { announcementId: row.id, organizationId: context.organizationId, userId },
      update: {},
      select: { readAt: true },
    })
    return { ok: true, status: 200, error: null, readAt: receipt.readAt.toISOString() }
  } catch {
    return { ok: false, status: 500, error: 'That could not be saved just now. It is still marked as new.', readAt: null }
  }
}

export { announcementReaches }
