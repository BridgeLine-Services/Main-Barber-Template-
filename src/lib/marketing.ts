import type { CampaignAudience } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { withTenant } from '@/lib/tenant-context'
import { campaignPostalAddress, createUnsubscribeUrl } from '@/lib/email-marketing'
import { inZone } from '@/lib/calendar-tz'
import { DEFAULT_BUSINESS_TIMEZONE } from '@/lib/timezone'
import {
  describeBirthdayAudience,
  matchesBirthdayAudience,
  type Birthday,
  type BirthdayAudience,
  type ShopDate,
} from '@/lib/marketing/birthday'

// ============================================================================
// Marketing Automation Engine
// Owner creates targeted campaigns based on customer segments.
// Audiences: inactive 30/45/60/90 days, not rebooked, cancelled, no-showed,
// birthday month, haven't visited a barber, used a specific service.
// ============================================================================

export interface CampaignTarget {
  customerId: string
  firstName: string
  lastName: string
  phone: string
  email: string
  emailOptOut?: boolean
  marketingSmsConsent?: boolean
  reason: string // why they matched this audience
}

/**
 * Minimal customer shape needed for pure audience matching. Dates may be
 * Date objects or ISO strings; appointments are pre-sorted newest-first.
 */
export interface AudienceCustomer {
  id: string
  firstName: string
  lastName: string
  phone: string
  email: string
  /** Month and day only; null means the customer never gave a birthday. */
  birthdayMonth?: number | null
  birthdayDay?: number | null
  appointments: Array<{
    status: string
    startTime: Date | string
    barber?: { id: string; name: string } | null
    service?: { id: string; name: string } | null
  }>
}

/**
 * Resolve a campaign audience to a list of targeted customers.
 */
export async function resolveCampaignAudience(
  businessId: string,
  audience: string,
  audienceConfig?: {
    barberId?: string
    serviceId?: string
  }
): Promise<CampaignTarget[]> {
  const now = new Date()

  // Resolve display names once per campaign — not once per customer.
  let barberName: string | undefined
  let serviceName: string | undefined
  if (audience === 'NOT_VISITED_BARBER' && audienceConfig?.barberId) {
    const barber = await prisma.barber.findUnique({ where: { id: audienceConfig.barberId }, select: { name: true } })
    barberName = barber?.name
  }
  if (audience === 'USED_SERVICE' && audienceConfig?.serviceId) {
    const service = await prisma.service.findUnique({ where: { id: audienceConfig.serviceId }, select: { name: true } })
    serviceName = service?.name
  }

  // Base query: all customers for this business
  const customers = await prisma.customer.findMany({
    where: { businessId },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      phone: true,
      email: true,
      smsConsent: true,
      marketingSmsConsent: true,
      emailOptOut: true,
      appointments: {
        include: {
          barber: { select: { id: true, name: true } },
          service: { select: { id: true, name: true } },
        },
        orderBy: { startTime: 'desc' },
      },
    },
  })

  const targets: CampaignTarget[] = []
  for (const customer of customers) {
    const { matches, reason } = matchAudienceCustomer(
      customer as unknown as AudienceCustomer,
      audience,
      now,
      { ...audienceConfig, barberName, serviceName }
    )
    if (matches) {
      if (customer.emailOptOut === false || customer.smsConsent) {
        targets.push({
          customerId: customer.id,
          firstName: customer.firstName,
          lastName: customer.lastName,
          phone: customer.phone,
          email: customer.email,
          emailOptOut: customer.emailOptOut,
          marketingSmsConsent: customer.marketingSmsConsent,
          reason,
        })
      }
    }
  }

  return targets
}

/**
 * Pure audience-matching predicate for one customer.
 *
 * Exported for testing — no database access. The caller pre-resolves
 * barber/service display names (once per campaign, not per customer) so
 * this stays synchronous.
 */
export function matchAudienceCustomer(
  customer: AudienceCustomer,
  audience: string,
  now: Date,
  audienceConfig?: {
    barberId?: string
    serviceId?: string
    barberName?: string
    serviceName?: string
    /** The shop's IANA zone. Omitted means the deployment default, never the viewer's clock. */
    timezone?: string
  }
): { matches: boolean; reason: string } {
  const appts = customer.appointments ?? []
  const completedAppts = appts.filter(a => a.status === 'COMPLETED')
  const lastAppt = completedAppts[0]
  const lastApptDate = lastAppt ? new Date(lastAppt.startTime) : null
  const daysSinceLast = lastApptDate
    ? Math.floor((now.getTime() - lastApptDate.getTime()) / (1000 * 60 * 60 * 24))
    : null

  switch (audience) {
    case 'INACTIVE_30':
    case 'INACTIVE_45':
    case 'INACTIVE_60':
    case 'INACTIVE_90': {
      const threshold = Number(audience.slice('INACTIVE_'.length))
      const matches = daysSinceLast !== null && daysSinceLast >= threshold
      return { matches, reason: matches ? `Inactive for ${daysSinceLast} days` : '' }
    }

    case 'NOT_REBOOKED': {
      // Has completed appointments but no pending/confirmed future ones
      const matches =
        completedAppts.length > 0 &&
        !appts.some(
          a => ['PENDING', 'CONFIRMED'].includes(a.status) && new Date(a.startTime) > now
        )
      return { matches, reason: matches ? 'Has not rebooked after last visit' : '' }
    }

    case 'CANCELLED': {
      const matches = appts.some(a => a.status === 'CANCELLED')
      return { matches, reason: matches ? 'Has cancelled an appointment' : '' }
    }

    case 'NO_SHOWED': {
      const matches = appts.some(a => a.status === 'NO_SHOW')
      return { matches, reason: matches ? 'Has no-showed an appointment' : '' }
    }

    case 'BIRTHDAY_TODAY':
    case 'BIRTHDAY_WEEK':
    case 'BIRTHDAY_MONTH': {
      // The shop's own calendar day decides this, never the server's: an 11pm Pacific
      // birthday is still today for the shop even when UTC has already moved on.
      const birthday: Birthday | null =
        typeof customer.birthdayMonth === 'number' && typeof customer.birthdayDay === 'number'
          ? { month: customer.birthdayMonth, day: customer.birthdayDay }
          : null
      const local = inZone(now.toISOString(), audienceConfig?.timezone || DEFAULT_BUSINESS_TIMEZONE)
      const today: ShopDate = { year: local.year, month: local.month, day: local.day }
      const matches = matchesBirthdayAudience(audience as BirthdayAudience, birthday, today)
      return { matches, reason: matches ? describeBirthdayAudience(audience as BirthdayAudience) : '' }
    }

    case 'NOT_VISITED_BARBER': {
      const barberId = audienceConfig?.barberId
      if (!barberId) return { matches: false, reason: '' }
      const matches =
        completedAppts.length > 0 && !completedAppts.some(a => a.barber?.id === barberId)
      return {
        matches,
        reason: matches ? `Hasn't visited ${audienceConfig?.barberName || 'this barber'}` : '',
      }
    }

    case 'USED_SERVICE': {
      const serviceId = audienceConfig?.serviceId
      if (!serviceId) return { matches: false, reason: '' }
      const matches = completedAppts.some(a => a.service?.id === serviceId)
      return {
        matches,
        reason: matches ? `Has used ${audienceConfig?.serviceName || 'this service'}` : '',
      }
    }

    case 'ALL_CUSTOMERS':
      return { matches: true, reason: 'All customers' }

    default:
      return { matches: false, reason: '' }
  }
}

/**
 * Create a marketing campaign record.
 */
export async function createCampaign(businessId: string, data: {
  name: string
  subject: string
  body: string
  audience: CampaignAudience
  audienceConfig?: { barberId?: string; serviceId?: string }
  createdBy?: string
}) {
  const campaign = await prisma.marketingCampaign.create({
    data: {
      businessId,
      name: data.name,
      subject: data.subject,
      body: data.body,
      audience: data.audience,
      audienceConfig: data.audienceConfig || undefined,
      status: 'DRAFT',
    },
  })

  // Audit log
  try {
    await prisma.auditLog.create({
      data: {
        businessId,
        userId: data.createdBy,
        action: 'CAMPAIGN_CREATED',
        entityType: 'MarketingCampaign',
        entityId: campaign.id,
        newValues: { name: data.name, audience: data.audience },
      },
    })
  } catch (_e) {
    // Non-critical
  }

  return campaign
}

/**
 * Send a campaign to all matching customers.
 */
export async function sendCampaign(businessId: string, campaignId: string) {
  return withTenant(businessId, async (tx) => {
    const campaign = await tx.marketingCampaign.findFirst({
      where: { id: campaignId, businessId },
    })

    if (!campaign) throw new Error('Campaign not found')

    const business = await tx.business.findUnique({
      where: { id: businessId },
      select: { name: true, address: true, city: true, state: true, zipCode: true },
    })
    const postalAddress = business ? campaignPostalAddress(business) : null
    if (!postalAddress) throw new Error('Campaign sending is blocked until the business postal address is configured.')

    const cfg = campaign.audienceConfig
    const audienceConfig =
      cfg && typeof cfg === 'object' && !Array.isArray(cfg)
        ? { barberId: (cfg as { barberId?: string }).barberId, serviceId: (cfg as { serviceId?: string }).serviceId }
        : undefined
    const targets = await resolveCampaignAudience(businessId, campaign.audience, audienceConfig)

    const data = targets.flatMap((target) => {
      const rows = []
        if (target.email && target.emailOptOut !== true) {
        rows.push({ appointmentId: null, customerId: target.customerId, channel: 'EMAIL' as const, type: 'MARKETING_CAMPAIGN' as const, recipient: target.email, subject: campaign.subject, content: `${campaign.body}\n\n---\n${business?.name || 'This business'}\n${postalAddress}\nUnsubscribe: ${createUnsubscribeUrl(businessId, target.customerId)}`, status: 'PENDING' as const, businessId })
      }
      if (target.phone && target.marketingSmsConsent === true) rows.push({ appointmentId: null, customerId: target.customerId, channel: 'SMS' as const, type: 'MARKETING_CAMPAIGN' as const, recipient: target.phone, subject: campaign.subject, content: `${campaign.subject}\n\n${campaign.body}`, status: 'PENDING' as const, businessId })
      return rows
    })
    if (data.length > 0) {
      await tx.notificationLog.createMany({ data })
    }

    // Update campaign status
    await tx.marketingCampaign.update({
      where: { id: campaignId },
      data: {
        status: 'SENT',
        sentAt: new Date(),
        recipientCount: targets.length,
      },
    })

    // Audit log
    try {
      await tx.auditLog.create({
        data: {
          businessId,
          action: 'CAMPAIGN_SENT',
          entityType: 'MarketingCampaign',
          entityId: campaignId,
          newValues: { recipientCount: targets.length },
        },
      })
    } catch (_e) {
      // Non-critical
    }

    return { sent: targets.length }
  })
}
