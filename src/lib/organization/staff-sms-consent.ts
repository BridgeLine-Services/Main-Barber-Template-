/**
 * Staff SMS consent for organization announcements.
 *
 * This is deliberately not `SmsConsentLog`. That table records a customer agreeing to hear
 * from a business; this one records a member of staff agreeing to receive announcements on
 * their own phone. An employee is not a customer, and treating a customer consent row as
 * employee consent is exactly how a shop texts someone who never opted in.
 *
 * The rules, in one place so every caller shares them:
 *
 *   - Consent exists only when the most recent event for (staffUserId, category) is a grant.
 *   - Withdrawal is a new event, never an edit, so the history stays intact and auditable.
 *   - A STOP from the carrier withdraws consent for every category.
 *   - START does not create consent. It restores what the carrier suppressed, which is only
 *     meaningful for consent that already existed. An employee who never opted in is still
 *     not opted in after replying START.
 *   - A disclosure string is required. Consent to something unnamed is not consent.
 */
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

export type StaffConsentCategory = 'ORGANIZATION_ANNOUNCEMENT'
export type StaffConsentState = 'granted' | 'withdrawn' | 'never_given'

/** The words an owner must show before an employee can agree. Kept here so the screen, the
 *  API and the audit trail all quote the same sentence. */
export const ANNOUNCEMENT_SMS_DISCLOSURE =
  'I agree to receive work announcements from my organization by text message on this number. ' +
  'Message frequency varies. Reply STOP to stop, START to resume. Consent is optional and is ' +
  'not a condition of employment.'

export interface RecordConsentInput {
  businessId: string
  organizationId?: string | null
  staffUserId: string
  phone: string
  category?: StaffConsentCategory
  disclosure: string
  source: string
  ipAddress?: string | null
  providerEventId?: string | null
}

export class StaffConsentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StaffConsentError'
  }
}

const PHONE = /^\+?[1-9]\d{6,15}$/

/** Normalises to digits with an optional leading +, because "555 1234" and "+15551234"
 *  are the same phone and must not produce two consent histories. */
export function normalizeStaffPhone(raw: string | null | undefined): string {
  const digits = String(raw ?? '').replace(/[\s().-]/g, '')
  if (!PHONE.test(digits)) throw new StaffConsentError('That phone number does not look right.')
  return digits
}

function requireDisclosure(disclosure: string | null | undefined): string {
  const value = String(disclosure ?? '').trim()
  if (value.length < 20) {
    throw new StaffConsentError('Consent must record the exact words the person agreed to.')
  }
  return value
}

/**
 * The current state, read from the newest event. Ordered by createdAt then id so two events
 * written in the same millisecond still resolve deterministically.
 */
/**
 * The consent state and, when consent is current, the number it was given with.
 *
 * The number comes from the consent record rather than the account because the account has
 * no phone field: the number someone typed when they agreed is the number they agreed to
 * be reached on. A withdrawal leaves no usable number, which is the point.
 */
export async function staffConsentDetail(
  staffUserId: string,
  category: StaffConsentCategory = 'ORGANIZATION_ANNOUNCEMENT',
  client: Prisma.TransactionClient | typeof prisma = prisma,
  businessId?: string,
): Promise<{ state: StaffConsentState; phone: string | null }> {
  const state = await staffConsentState(staffUserId, category, client, businessId)
  if (state !== 'granted') return { state, phone: null }
  const granted = await client.staffSmsConsent.findFirst({
    where: { staffUserId, category, ...(businessId ? { businessId } : {}), action: { in: ['GRANTED', 'RE_GRANTED'] } },
    orderBy: { createdAt: 'desc' },
    select: { phone: true },
  })
  const phone = granted?.phone?.trim() || null
  return { state: phone ? state : 'never_given', phone }
}

export async function staffConsentState(
  staffUserId: string,
  category: StaffConsentCategory = 'ORGANIZATION_ANNOUNCEMENT',
  client: Prisma.TransactionClient | typeof prisma = prisma,
  businessId?: string,
): Promise<StaffConsentState> {
  const latest = await client.staffSmsConsent.findFirst({
    where: { staffUserId, category, ...(businessId ? { businessId } : {}) },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { action: true },
  })
  if (!latest) return 'never_given'
  if (latest.action === 'GRANTED' || latest.action === 'RE_GRANTED') return 'granted'

  // A non-grant is only a withdrawal if there was something to withdraw. Someone who has
  // only ever replied START has never consented, and calling that "withdrawn" would imply
  // they once agreed. The distinction matters because it is what the audit trail is for.
  const everGranted = await client.staffSmsConsent.count({
    where: { staffUserId, category, ...(businessId ? { businessId } : {}), action: { in: ['GRANTED', 'RE_GRANTED'] } },
  })
  return everGranted > 0 ? 'withdrawn' : 'never_given'
}

/** An explicit, affirmative grant. Anything less is refused rather than coerced. */
export async function grantStaffConsent(input: RecordConsentInput) {
  const disclosure = requireDisclosure(input.disclosure)
  const phone = normalizeStaffPhone(input.phone)
  const category = input.category ?? 'ORGANIZATION_ANNOUNCEMENT'

  const previous = await staffConsentState(input.staffUserId, category, prisma, input.businessId)
  const action = previous === 'withdrawn' ? 'RE_GRANTED' : 'GRANTED'

  return prisma.staffSmsConsent.create({
    data: {
      businessId: input.businessId,
      organizationId: input.organizationId ?? null,
      staffUserId: input.staffUserId,
      phone,
      category,
      action,
      disclosure,
      source: input.source,
      ipAddress: input.ipAddress ?? null,
      providerEventId: input.providerEventId ?? null,
    },
  })
}

/** A withdrawal. Recorded even if consent was never granted, because "they said stop" is a
 *  fact worth keeping. */
export async function withdrawStaffConsent(
  input: Omit<RecordConsentInput, 'disclosure'> & { disclosure?: string; action?: 'WITHDRAWN' | 'STOP' },
) {
  const disclosure = String(input.disclosure ?? '').trim() || 'Withdrawn by the staff member.'
  const phone = normalizeStaffPhone(input.phone)
  const category = input.category ?? 'ORGANIZATION_ANNOUNCEMENT'

  return prisma.staffSmsConsent.create({
    data: {
      businessId: input.businessId,
      organizationId: input.organizationId ?? null,
      staffUserId: input.staffUserId,
      phone,
      category,
      action: input.action ?? 'WITHDRAWN',
      disclosure,
      source: input.source,
      ipAddress: input.ipAddress ?? null,
      providerEventId: input.providerEventId ?? null,
    },
  })
}

/**
 * The carrier's view. STOP withdraws; START restores nothing by itself.
 *
 * START is recorded as an event so the audit trail shows the person asked to resume, but it
 * never produces consent: if no grant exists, the state stays `never_given` and no message
 * will be sent.
 */
export async function applyCarrierKeyword(input: {
  businessId: string
  staffUserId: string
  phone: string
  keyword: 'STOP' | 'START'
  providerEventId?: string | null
  source?: string
}) {
  const category: StaffConsentCategory = 'ORGANIZATION_ANNOUNCEMENT'
  const phone = normalizeStaffPhone(input.phone)

  if (input.keyword === 'STOP') {
    await withdrawStaffConsent({
      businessId: input.businessId,
      staffUserId: input.staffUserId,
      phone,
      category,
      source: input.source ?? 'carrier-keyword',
      providerEventId: input.providerEventId ?? null,
      action: 'STOP',
    })
    return { state: 'withdrawn' as const, granted: false }
  }

  const state = await staffConsentState(input.staffUserId, category, prisma, input.businessId)
  // Recorded, but the resulting state is whatever it already was: START cannot create consent.
  await prisma.staffSmsConsent.create({
    data: {
      businessId: input.businessId,
      staffUserId: input.staffUserId,
      phone,
      category,
      action: 'START',
      disclosure: 'Staff member replied START. This does not create consent on its own.',
      source: input.source ?? 'carrier-keyword',
      providerEventId: input.providerEventId ?? null,
    },
  })
  return { state, granted: state === 'granted' }
}

/**
 * Whether an announcement may be texted to this person. Every condition is required, and a
 * missing one answers no rather than being assumed.
 */
async function currentAnnouncementStaff(input: {
  businessId: string
  staffUserId: string
}): Promise<{ allowed: boolean; reason: string; email: string | null }> {
  const location = await prisma.organizationLocation.findUnique({
    where: { businessId: input.businessId },
    select: { organizationId: true, status: true },
  })
  if (!location?.organizationId || location.status === 'closed') {
    return { allowed: false, reason: 'This shop is not an active organization location.', email: null }
  }

  const [member, account] = await Promise.all([
    prisma.organizationMember.findFirst({
      where: { userId: input.staffUserId, organizationId: location.organizationId },
      select: { id: true, status: true },
    }),
    prisma.user.findUnique({ where: { id: input.staffUserId }, select: { email: true, isActive: true } }),
  ])
  if (!member || member.status !== 'ACTIVE') {
    return { allowed: false, reason: 'Organization membership is not active.', email: null }
  }
  if (!account?.isActive) return { allowed: false, reason: 'The staff account is not active.', email: null }

  const now = new Date()
  const assignment = await prisma.staffLocationAssignment.findFirst({
    where: {
      organizationId: location.organizationId,
      businessId: input.businessId,
      userId: input.staffUserId,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    },
    select: { id: true },
  })
  if (!assignment) {
    return { allowed: false, reason: 'The staff member is no longer assigned to this shop.', email: null }
  }

  return { allowed: true, reason: 'Staff membership and location assignment are current.', email: account.email }
}

export async function canReceiveAnnouncementEmail(input: {
  businessId: string
  staffUserId: string
  email: string
}): Promise<{ allowed: boolean; reason: string }> {
  const staff = await currentAnnouncementStaff(input)
  if (!staff.allowed) return staff
  if (!staff.email || staff.email.trim().toLowerCase() !== input.email.trim().toLowerCase()) {
    return { allowed: false, reason: 'The staff email changed after the announcement was queued.' }
  }
  return { allowed: true, reason: 'The staff email, membership and location assignment are current.' }
}

export async function canReceiveAnnouncementSms(input: {
  businessId: string
  staffUserId: string
  phone?: string | null
}): Promise<{ allowed: boolean; reason: string }> {
  const consent = await staffConsentDetail(
    input.staffUserId,
    'ORGANIZATION_ANNOUNCEMENT',
    prisma,
    input.businessId,
  )
  if (consent.state !== 'granted' || !consent.phone) {
    return { allowed: false, reason: 'No current SMS consent for this shop.' }
  }

  let phone: string
  try {
    phone = normalizeStaffPhone(input.phone)
    if (normalizeStaffPhone(consent.phone) !== phone) {
      return { allowed: false, reason: 'The phone number changed after consent was recorded.' }
    }
  } catch {
    return { allowed: false, reason: 'The phone number on file is not usable.' }
  }

  const staff = await currentAnnouncementStaff(input)
  if (!staff.allowed) return staff
  return { allowed: true, reason: 'Consent, assignment, membership and phone number all check out.' }
}
