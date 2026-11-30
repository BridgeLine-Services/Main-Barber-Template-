/**
 * Announcement delivery beyond the inbox: email and staff SMS.
 *
 * The inbox already works and is untouched by this file. What this adds is the queued
 * outbound side, with three rules that are not negotiable:
 *
 *  1. The recipient set is resolved here, on the server, from membership and assignment
 *     rows. Nothing in the request can name a recipient.
 *  2. Email is queued for anyone with an active membership, an active assignment to one
 *     of the resolved locations, and an address on their account.
 *  3. SMS is queued only when the shop has switched announcement texting on AND that
 *     person holds a current grant in StaffSmsConsent. No consent record means no SMS,
 *     and there is no fallback to the customer consent log: a customer agreeing to hear
 *     from a shop says nothing about an employee agreeing to hear from their employer.
 *
 * A message is never reported as sent here. A queued row is queued; the existing worker
 * claims it, and only the provider's acceptance moves it to SENT.
 */
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { staffConsentDetail } from '@/lib/organization/staff-sms-consent'
import { isFeatureEnabled } from '@/lib/features'

export type AnnouncementChannel = 'EMAIL' | 'SMS'

export interface EligibleRecipient {
  userId: string
  name: string
  email: string | null
  phone: string | null
  businessId: string
}

export interface ExcludedRecipient {
  userId: string
  name: string
  reason: 'membership-not-active' | 'account-inactive' | 'no-current-location' | 'no-email' | 'email-disabled' | 'no-sms-consent' | 'sms-disabled'
  explanation: string
}

export interface RecipientResolution {
  inAppUserIds: string[]
  email: EligibleRecipient[]
  sms: EligibleRecipient[]
  excluded: ExcludedRecipient[]
  smsEnabled: boolean
}

export interface ResolveInput {
  organizationId: string
  businessIds: string[]
  /** Whether the shop has switched announcement texting on. Off unless set. */
  smsEnabled: boolean
  /** Optional server-resolved employee group members. */
  userIds?: string[]
  /** Injectable for tests; defaults to now. */
  at?: Date
}

const SMS_OFF_EXPLANATION =
  'Text messages are switched off for announcements, so nobody is texted.'

/**
 * Who would actually receive this announcement, and why anyone was left out.
 *
 * The exclusions are returned rather than silently dropped, because the sender is shown
 * "12 people, 3 without a text opt-in" before confirming, and a number nobody can explain
 * is worse than no number.
 */
export async function resolveAnnouncementRecipients(input: ResolveInput): Promise<RecipientResolution> {
  const at = input.at ?? new Date()
  const businessIds = [...new Set(input.businessIds.filter(Boolean))]
  if (businessIds.length === 0) {
    return { inAppUserIds: [], email: [], sms: [], excluded: [], smsEnabled: input.smsEnabled }
  }

  const members = await prisma.organizationMember.findMany({
    where: {
      organizationId: input.organizationId,
      ...(input.userIds ? { userId: { in: input.userIds } } : {}),
    },
    select: { userId: true, status: true },
  })

  // Membership rows hold a userId; the name and address live on the account.
  const accounts = await prisma.user.findMany({
    where: { id: { in: members.map((member) => member.userId) } },
    select: { id: true, name: true, email: true, isActive: true },
  })
  const accountById = new Map(accounts.map((account) => [account.id, account]))

  // Only assignments that are in force now count. An assignment that ended last week is
  // not a reason to text someone about this week's announcement.
  const [assignments, businesses] = await Promise.all([
    prisma.staffLocationAssignment.findMany({
      where: {
        organizationId: input.organizationId,
        businessId: { in: businessIds },
        effectiveFrom: { lte: at },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: at } }],
      },
      select: { userId: true, businessId: true },
    }),
    prisma.business.findMany({ where: { id: { in: businessIds } }, select: { id: true, featureOverrides: true } }),
  ])
  const businessById = new Map(businesses.map((business) => [business.id, business]))
  const assignedByUser = new Map<string, string[]>()
  for (const assignment of assignments) {
    const existing = assignedByUser.get(assignment.userId) ?? []
    existing.push(assignment.businessId)
    assignedByUser.set(assignment.userId, existing)
  }

  const inAppUserIds: string[] = []
  const email: EligibleRecipient[] = []
  const sms: EligibleRecipient[] = []
  const excluded: ExcludedRecipient[] = []

  for (const member of members) {
    const account = accountById.get(member.userId)
    const name = account?.name ?? 'Team member'
    if (member.status !== 'ACTIVE') {
      excluded.push({ userId: member.userId, name, reason: 'membership-not-active', explanation: 'Their organization access is not active, so nothing is sent to them.' })
      continue
    }
    if (!account?.isActive) {
      excluded.push({ userId: member.userId, name, reason: 'account-inactive', explanation: 'Their staff account is inactive, so nothing is sent to them.' })
      continue
    }
    const assignedBusinessIds = assignedByUser.get(member.userId) ?? []
    if (assignedBusinessIds.length === 0) {
      excluded.push({ userId: member.userId, name, reason: 'no-current-location', explanation: 'They are not currently assigned to any of the chosen locations.' })
      continue
    }

    inAppUserIds.push(member.userId)
    const address = account.email?.trim() || null
    const emailBusinessId = assignedBusinessIds.find((id) => {
      const business = businessById.get(id)
      return business && isFeatureEnabled(business, 'emailNotifications')
    })
    if (!address) excluded.push({ userId: member.userId, name, reason: 'no-email', explanation: 'There is no email address on their account.' })
    else if (emailBusinessId) email.push({ userId: member.userId, name, email: address, phone: null, businessId: emailBusinessId })
    else excluded.push({ userId: member.userId, name, reason: 'email-disabled', explanation: 'Email notifications are switched off for their chosen location.' })

    const smsBusinessId = assignedBusinessIds.find((id) => {
      const business = businessById.get(id)
      return business && isFeatureEnabled(business, 'smsNotifications')
    })
    if (!input.smsEnabled || !smsBusinessId) {
      excluded.push({ userId: member.userId, name, reason: 'sms-disabled', explanation: SMS_OFF_EXPLANATION })
      continue
    }
    const consent = await staffConsentDetail(
      member.userId,
      'ORGANIZATION_ANNOUNCEMENT',
      prisma,
      smsBusinessId,
    )
    if (consent.state !== 'granted' || !consent.phone) {
      excluded.push({ userId: member.userId, name, reason: 'no-sms-consent', explanation: 'They have not agreed to receive work announcements by text at this location.' })
      continue
    }
    sms.push({ userId: member.userId, name, email: address, phone: consent.phone, businessId: smsBusinessId })
  }

  return { inAppUserIds, email, sms, excluded, smsEnabled: input.smsEnabled }
}

export interface QueueResult {
  queued: number
  skipped: number
  error: string | null
}

export const MAX_ANNOUNCEMENT_DELIVERY_ATTEMPTS = 4

/** Exponential backoff for provider failures; policy/configuration failures are terminal. */
export function announcementDeliveryRetry(attemptCount: number, now = new Date()) {
  const attempts = Number.isFinite(attemptCount) ? Math.floor(attemptCount) : 0
  if (attempts < 1 || attempts >= MAX_ANNOUNCEMENT_DELIVERY_ATTEMPTS) {
    return { retryAt: null, message: 'The announcement could not be delivered by the provider.' }
  }
  const delayMinutes = Math.min(15, 2 ** (attempts - 1))
  return {
    retryAt: new Date(now.getTime() + delayMinutes * 60_000),
    message: 'The announcement could not be delivered by the provider.',
  }
}

/**
 * Queue one message per recipient per channel.
 *
 * The idempotency key is the announcement, the person and the channel, so publishing the
 * same announcement twice, or a retried request, cannot send anyone two texts. The unique
 * constraint does the work; a duplicate is counted as skipped, not as a failure.
 */
export async function queueAnnouncementDelivery(input: {
  announcementId: string
  organizationId: string
  /** The shop whose channel switches apply to these messages. */
  businessId: string
  title: string
  body: string
  recipients: RecipientResolution
  client?: Prisma.TransactionClient | typeof prisma
}): Promise<QueueResult> {
  const database = input.client ?? prisma
  const rows: {
    channel: 'EMAIL' | 'SMS'
    recipient: string
    userId: string
    businessId: string
  }[] = []

  for (const person of input.recipients.email) {
    if (person.email) rows.push({ channel: 'EMAIL', recipient: person.email, userId: person.userId, businessId: person.businessId })
  }
  for (const person of input.recipients.sms) {
    if (person.phone) rows.push({ channel: 'SMS', recipient: person.phone, userId: person.userId, businessId: person.businessId })
  }

  let queued = 0
  let skipped = 0
  for (const row of rows) {
    try {
      await database.notificationLog.create({
        data: {
          type: 'ORGANIZATION_ANNOUNCEMENT',
          // Set so the shop's own email and text switches are honoured by the worker
          // rather than bypassed by a row with no tenant.
          businessId: row.businessId || input.businessId,
          recipientUserId: row.userId,
          channel: row.channel,
          recipient: row.recipient,
          subject: input.title,
          content: input.body,
          status: 'PENDING',
          scheduledAt: new Date(),
          idempotencyKey: `announcement:${input.announcementId}:${row.userId}:${row.channel}`,
        },
      })
      queued += 1
    } catch (error) {
      // A unique-key collision means this message already exists: nothing is wrong, and
      // the person must not be sent a second copy.
      if (typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002') {
        skipped += 1
        continue
      }
      return { queued, skipped, error: 'Some messages could not be queued. Check the delivery status before retrying.' }
    }
  }

  return { queued, skipped, error: null }
}

/** The sentence the sender sees for an audience with no texts going out. */
export function smsDisabledExplanation(smsEnabled: boolean): string | null {
  return smsEnabled ? null : SMS_OFF_EXPLANATION
}
