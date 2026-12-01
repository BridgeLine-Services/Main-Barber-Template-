/**
 * Announcement delivery: who gets an email, who gets a text, and why.
 *
 * These run against a real database because the questions are about rows: an ended
 * assignment, a suspended membership, a withdrawn consent. A test that stubs those out
 * proves nothing about what an employee actually receives.
 */
import { prisma } from '../src/lib/prisma'
import { resolveAnnouncementRecipients, queueAnnouncementDelivery } from '../src/lib/organization/announcement-channels'
import { grantStaffConsent, withdrawStaffConsent } from '../src/lib/organization/staff-sms-consent'
import { processDueNotifications } from '../src/lib/notification-worker'

// The worker refuses to send from a placeholder sender when APP_MODE is production
// (which is how CI validates this suite). That guard is a real production safeguard, so
// the suite supplies a sender address instead of disabling it.
process.env.SMTP_FROM = process.env.SMTP_FROM || 'announcements@example.test'

let passed = 0
const failures: string[] = []
const ok = (name: string, condition: boolean, detail = '') => {
  if (condition) { passed++; console.log(`  PASS ${name}`) }
  else { failures.push(name); console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}
const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

async function main() {
  const org = await prisma.organization.create({
    data: { name: `Delivery org ${stamp}`, slug: `delivery-org-${stamp}` },
  })
  const otherOrg = await prisma.organization.create({
    data: { name: `Other delivery org ${stamp}`, slug: `other-delivery-${stamp}` },
  })
  const shopA = await prisma.business.create({ data: { name: `Shop A ${stamp}`, slug: `shop-a-${stamp}` } })
  const shopB = await prisma.business.create({ data: { name: `Shop B ${stamp}`, slug: `shop-b-${stamp}` } })
  const otherShop = await prisma.business.create({ data: { name: `Other shop ${stamp}`, slug: `other-${stamp}` } })

  for (const [organizationId, businessId] of [
    [org.id, shopA.id],
    [org.id, shopB.id],
    [otherOrg.id, otherShop.id],
  ] as const) {
    await prisma.organizationLocation.create({ data: { organizationId, businessId } })
  }

  const mkUser = async (label: string) =>
    prisma.user.create({
      data: { email: `${label}-${stamp}@example.test`, name: label, passwordHash: 'x' },
    })

  const active = await mkUser('active-with-consent')
  const noConsent = await mkUser('active-no-consent')
  const withdrawn = await mkUser('withdrawn')
  const suspended = await mkUser('suspended')
  const unassigned = await mkUser('unassigned')
  const outsider = await mkUser('outsider')

  for (const user of [active, noConsent, withdrawn, suspended, unassigned]) {
    await prisma.organizationMember.create({
      data: {
        organizationId: org.id,
        userId: user.id,
        role: 'FRANCHISE_OWNER',
        status: user.id === suspended.id ? 'SUSPENDED' : 'ACTIVE',
        regions: [],
      },
    })
  }
  await prisma.organizationMember.create({
    data: { organizationId: otherOrg.id, userId: outsider.id, role: 'FRANCHISE_OWNER', status: 'ACTIVE', regions: [] },
  })

  // Everyone is assigned to shop A except the deliberately unassigned person.
  for (const user of [active, noConsent, withdrawn, suspended]) {
    await prisma.staffLocationAssignment.create({
      data: { organizationId: org.id, userId: user.id, businessId: shopA.id, role: 'BARBER', effectiveFrom: new Date(Date.now() - 86400000) },
    })
  }
  await prisma.staffLocationAssignment.create({
    data: { organizationId: otherOrg.id, userId: outsider.id, businessId: otherShop.id, role: 'BARBER', effectiveFrom: new Date(Date.now() - 86400000) },
  })

  // An assignment that ended yesterday: this person worked here, but does not now.
  const ended = await mkUser('ended-assignment')
  await prisma.organizationMember.create({
    data: { organizationId: org.id, userId: ended.id, role: 'FRANCHISE_OWNER', status: 'ACTIVE', regions: [] },
  })
  await prisma.staffLocationAssignment.create({
    data: {
      organizationId: org.id,
      userId: ended.id,
      businessId: shopA.id,
      role: 'BARBER',
      effectiveFrom: new Date(Date.now() - 10 * 86400000),
      effectiveTo: new Date(Date.now() - 86400000),
    },
  })

  const disclosure = 'I agree to receive work announcements from my organization by text message on this number.'
  await grantStaffConsent({ businessId: shopA.id, organizationId: org.id, staffUserId: active.id, phone: '+15550000001', disclosure, source: 'staff-portal' })
  await grantStaffConsent({ businessId: shopA.id, organizationId: org.id, staffUserId: withdrawn.id, phone: '+15550000003', disclosure, source: 'staff-portal' })
  await withdrawStaffConsent({ businessId: shopA.id, organizationId: org.id, staffUserId: withdrawn.id, phone: '+15550000003', disclosure, source: 'staff-portal' })

  // --- SMS off: nobody is texted, and the reason is stated ---------------------------
  const off = await resolveAnnouncementRecipients({ organizationId: org.id, businessIds: [shopA.id], smsEnabled: false })
  ok('with texting off nobody is in the SMS list', off.sms.length === 0, String(off.sms.length))
  ok('with texting off email still resolves', off.email.length > 0, String(off.email.length))
  ok('the sender is told texting is off', off.smsEnabled === false)

  // --- SMS on: only the person who granted consent ----------------------------------
  const on = await resolveAnnouncementRecipients({ organizationId: org.id, businessIds: [shopA.id], smsEnabled: true })
  ok('only the consented person is in the SMS list', on.sms.length === 1, on.sms.map((r) => r.name).join(','))
  ok('the consented person is the right one', on.sms[0]?.userId === active.id)
  ok('the consented phone is the number recorded with consent', on.sms[0]?.phone === '+15550000001', on.sms[0]?.phone ?? '')
  ok('a withdrawn consent is not texted', !on.sms.some((r) => r.userId === withdrawn.id))
  ok('a person with no consent record is not texted', !on.sms.some((r) => r.userId === noConsent.id))

  // --- exclusions are explained, not silently dropped -------------------------------
  const reasons = new Map(on.excluded.map((row) => [row.userId, row.reason]))
  ok('the suspended member is excluded as inactive', reasons.get(suspended.id) === 'membership-not-active', reasons.get(suspended.id) ?? 'none')
  ok('the withdrawn member is excluded for consent', reasons.get(withdrawn.id) === 'no-sms-consent', reasons.get(withdrawn.id) ?? 'none')
  ok('the never-consented member is excluded for consent', reasons.get(noConsent.id) === 'no-sms-consent')
  ok('an ended assignment excludes the person', reasons.get(ended.id) === 'no-current-location', reasons.get(ended.id) ?? 'none')
  ok('a person in another organization never appears', !on.email.some((r) => r.userId === outsider.id) && !on.sms.some((r) => r.userId === outsider.id))
  ok('every exclusion carries a plain sentence', on.excluded.every((row) => row.explanation.length > 10))

  // --- a different location resolves a different audience ---------------------------
  const otherLocation = await resolveAnnouncementRecipients({ organizationId: org.id, businessIds: [shopB.id], smsEnabled: true })
  ok('a location with nobody assigned resolves nobody', otherLocation.email.length === 0, String(otherLocation.email.length))

  // --- queueing ---------------------------------------------------------------------
  const announcement = await prisma.organizationAnnouncement.create({
    data: {
      organizationId: org.id,
      title: 'Holiday hours',
      body: 'We close at 4pm on Friday.',
      audienceType: 'location',
      audienceValues: [shopA.id],
      resolvedBusinessIds: [shopA.id],
      authorId: active.id,
      publishedAt: new Date(),
    },
  })

  const queued = await queueAnnouncementDelivery({
    announcementId: announcement.id,
    organizationId: org.id,
    businessId: shopA.id,
    title: announcement.title,
    body: announcement.body,
    recipients: on,
  })
  ok('queueing reports no error', queued.error === null, queued.error ?? '')
  ok('one email per eligible person is queued', queued.queued === on.email.length + on.sms.length, String(queued.queued))

  const rows = await prisma.notificationLog.findMany({
    where: { idempotencyKey: { startsWith: `announcement:${announcement.id}:` } },
  })
  ok('a row exists for each queued message', rows.length === queued.queued, String(rows.length))
  ok('every queued row is still pending, never marked sent', rows.every((row) => row.status === 'PENDING'))
  ok('the SMS row carries the consented number', rows.filter((r) => r.channel === 'SMS').every((r) => r.recipient === '+15550000001'))
  ok('no SMS row exists for anyone without consent', rows.filter((r) => r.channel === 'SMS').length === 1)

  const activeEmailRow = rows.find((row) => row.channel === 'EMAIL' && row.recipient === active.email)
  if (activeEmailRow) {
    let deliveredEmail: string | null = null
    const delivery = await processDueNotifications(10, {
      notificationType: 'ORGANIZATION_ANNOUNCEMENT',
      notificationIds: [activeEmailRow.id],
      sendEmail: async (message) => {
        deliveredEmail = message.to
        return { messageId: 'test-announcement-email' }
      },
    })
    const deliveredRow = await prisma.notificationLog.findUnique({
      where: { id: activeEmailRow.id },
      select: { status: true, failureReason: true, errorMessage: true },
    })
    ok(
      'the existing worker revalidates the current staff email before delivery',
      delivery.sent === 1 && deliveredEmail === active.email && deliveredRow?.status === 'SENT',
      `sent=${delivery.sent} to=${deliveredEmail ?? 'none'} status=${deliveredRow?.status ?? 'missing'} reason=${deliveredRow?.failureReason ?? deliveredRow?.errorMessage ?? 'none'}`,
    )
  } else {
    ok('the existing worker revalidates the current staff email before delivery', false)
  }

  const smsRow = rows.find((row) => row.channel === 'SMS')
  if (smsRow) {
    let deliveredPhone: string | null = null
    const delivery = await processDueNotifications(10, {
      notificationType: 'ORGANIZATION_ANNOUNCEMENT',
      notificationIds: [smsRow.id],
      sendSms: async (phone) => {
        deliveredPhone = phone
        return { success: true, messageId: 'test-announcement-sms' }
      },
    })
    const deliveredRow = await prisma.notificationLog.findUnique({ where: { id: smsRow.id }, select: { status: true } })
    ok(
      'the existing worker delivers consented staff SMS without requiring a Customer row',
      delivery.sent === 1 && deliveredPhone === '+15550000001' && deliveredRow?.status === 'SENT',
    )
  } else {
    ok('the existing worker delivers consented staff SMS without requiring a Customer row', false)
  }

  const withdrawalRaceAnnouncement = await prisma.organizationAnnouncement.create({
    data: {
      organizationId: org.id,
      title: 'Schedule update',
      body: 'The Saturday opening time has changed.',
      audienceType: 'location',
      audienceValues: [shopA.id],
      resolvedBusinessIds: [shopA.id],
      authorId: active.id,
      publishedAt: new Date(),
    },
  })
  await queueAnnouncementDelivery({
    announcementId: withdrawalRaceAnnouncement.id,
    organizationId: org.id,
    businessId: shopA.id,
    title: withdrawalRaceAnnouncement.title,
    body: withdrawalRaceAnnouncement.body,
    recipients: on,
  })
  const withdrawalRaceSms = await prisma.notificationLog.findFirst({
    where: { idempotencyKey: `announcement:${withdrawalRaceAnnouncement.id}:${active.id}:SMS` },
    select: { id: true },
  })

  // --- publishing twice cannot double-send ------------------------------------------
  const again = await queueAnnouncementDelivery({
    announcementId: announcement.id,
    organizationId: org.id,
    businessId: shopA.id,
    title: announcement.title,
    body: announcement.body,
    recipients: on,
  })
  ok('a repeat queue attempt sends nothing new', again.queued === 0, String(again.queued))
  ok('the repeat is counted as skipped', again.skipped === queued.queued, String(again.skipped))
  const afterRepeat = await prisma.notificationLog.count({
    where: { idempotencyKey: { startsWith: `announcement:${announcement.id}:` } },
  })
  ok('the row count did not grow', afterRepeat === rows.length, String(afterRepeat))

  // --- withdrawal after queueing does not retroactively text anyone -----------------
  await withdrawStaffConsent({ businessId: shopA.id, organizationId: org.id, staffUserId: active.id, phone: '+15550000001', disclosure, source: 'staff-portal' })
  const afterWithdrawal = await resolveAnnouncementRecipients({ organizationId: org.id, businessIds: [shopA.id], smsEnabled: true })
  ok('after withdrawal the person is no longer textable', afterWithdrawal.sms.length === 0, String(afterWithdrawal.sms.length))
  if (withdrawalRaceSms) {
    let deliveryAttempts = 0
    const blocked = await processDueNotifications(10, {
      notificationType: 'ORGANIZATION_ANNOUNCEMENT',
      notificationIds: [withdrawalRaceSms.id],
      sendSms: async () => {
        deliveryAttempts += 1
        return { success: true, messageId: 'must-not-send' }
      },
    })
    const blockedRow = await prisma.notificationLog.findUnique({ where: { id: withdrawalRaceSms.id }, select: { status: true } })
    ok(
      'consent withdrawn after queueing blocks the provider call',
      blocked.failed === 1 && deliveryAttempts === 0 && blockedRow?.status === 'FAILED',
    )
  } else {
    ok('consent withdrawn after queueing blocks the provider call', false)
  }

  // --- cleanup ----------------------------------------------------------------------
  await prisma.notificationLog.deleteMany({
    where: { idempotencyKey: { startsWith: `announcement:${announcement.id}:` } },
  })
  await prisma.notificationLog.deleteMany({
    where: { idempotencyKey: { startsWith: `announcement:${withdrawalRaceAnnouncement.id}:` } },
  })
  await prisma.organizationAnnouncement.deleteMany({ where: { id: { in: [announcement.id, withdrawalRaceAnnouncement.id] } } })
  await prisma.staffSmsConsent.deleteMany({ where: { businessId: shopA.id } })
  await prisma.staffLocationAssignment.deleteMany({ where: { organizationId: { in: [org.id, otherOrg.id] } } })
  await prisma.organizationMember.deleteMany({ where: { organizationId: { in: [org.id, otherOrg.id] } } })
  await prisma.organizationLocation.deleteMany({ where: { organizationId: { in: [org.id, otherOrg.id] } } })
  await prisma.user.deleteMany({ where: { id: { in: [active.id, noConsent.id, withdrawn.id, suspended.id, unassigned.id, outsider.id, ended.id] } } })
  await prisma.business.deleteMany({ where: { id: { in: [shopA.id, shopB.id, otherShop.id] } } })
  await prisma.organization.deleteMany({ where: { id: { in: [org.id, otherOrg.id] } } })
}

main()
  .then(async () => {
    await prisma.$disconnect()
    if (failures.length > 0) {
      console.error(`\nAnnouncement channels: ${passed} passed, ${failures.length} failed`)
      for (const failure of failures) console.error('  FAIL ' + failure)
      process.exit(1)
    }
    console.log(`Announcement channels: ${passed} passed, 0 failed`)
    process.exit(0)
  })
  .catch(async (error) => {
    await prisma.$disconnect()
    console.error('Announcement channels crashed:', error)
    process.exit(1)
  })
