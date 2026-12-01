/**
 * Staff SMS consent for organization announcements.
 *
 * These run against the database because the rules are about stored state: which event is
 * newest, what a withdrawal does to an existing grant, and what START must not do. Reading
 * the source would prove none of that.
 */
import { prisma } from '../src/lib/prisma'
import {
  ANNOUNCEMENT_SMS_DISCLOSURE,
  StaffConsentError,
  applyCarrierKeyword,
  canReceiveAnnouncementSms,
  grantStaffConsent,
  normalizeStaffPhone,
  staffConsentState,
  withdrawStaffConsent,
} from '../src/lib/organization/staff-sms-consent'

let passed = 0
const failures: string[] = []
const ok = (name: string, condition: boolean, detail = '') => {
  if (condition) { passed++; console.log(`  PASS ${name}`) }
  else { failures.push(name); console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`) }
}
const throws = async (name: string, fn: () => Promise<unknown>, match?: RegExp) => {
  try {
    await fn()
    failures.push(name); console.log(`  FAIL ${name} — did not throw`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (match && !match.test(message)) {
      failures.push(name); console.log(`  FAIL ${name} — wrong message: ${message}`)
    } else { passed++; console.log(`  PASS ${name}`) }
  }
}

const stamp = Date.now().toString(36)

async function main() {
  const org = await prisma.organization.create({ data: { name: `Consent org ${stamp}`, slug: `consent-org-${stamp}` } })
  const otherOrg = await prisma.organization.create({ data: { name: `Other ${stamp}`, slug: `other-${stamp}` } })
  const business = await prisma.business.create({
    data: { name: `Consent shop ${stamp}`, slug: `consent-shop-${stamp}` },
  })
  const otherBusiness = await prisma.business.create({
    data: { name: `Other shop ${stamp}`, slug: `other-shop-${stamp}` },
  })
  await prisma.organizationLocation.create({
    data: { organizationId: org.id, businessId: business.id, region: null },
  })
  await prisma.organizationLocation.create({
    data: { organizationId: otherOrg.id, businessId: otherBusiness.id, region: null },
  })

  const staff = await prisma.user.create({
    data: {
      email: `staff-${stamp}@example.com`,
      name: 'Consent Staff',
      role: 'BARBER',
      businessId: business.id,
      passwordHash: 'x',
    },
  })
  const outsider = await prisma.user.create({
    data: {
      email: `outsider-${stamp}@example.com`,
      name: 'Other Staff',
      role: 'BARBER',
      businessId: otherBusiness.id,
      passwordHash: 'x',
    },
  })
  await prisma.organizationMember.create({
    data: { organizationId: org.id, userId: staff.id, role: 'FRANCHISE_OWNER', status: 'ACTIVE' },
  })
  await prisma.organizationMember.create({
    data: { organizationId: otherOrg.id, userId: outsider.id, role: 'FRANCHISE_OWNER', status: 'ACTIVE' },
  })
  // A current location assignment is part of "may we text this person": the gate that
  // hardened announcement delivery requires it, and a fixture without one made the
  // consent assertions fail for a reason that had nothing to do with consent.
  const assignment = await prisma.staffLocationAssignment.create({
    data: { organizationId: org.id, businessId: business.id, userId: staff.id, role: 'BARBER' },
  })

  // --- phone normalisation ---------------------------------------------------
  ok('a plain number is accepted', normalizeStaffPhone('+15551234567') === '+15551234567')
  ok('spaces and brackets are stripped', normalizeStaffPhone('+1 (555) 123-4567') === '+15551234567')
  await throws('a number without digits is refused', async () => normalizeStaffPhone('nope'), /does not look right/)

  // --- nothing is assumed before consent ------------------------------------
  ok('a person with no events has never consented', (await staffConsentState(staff.id)) === 'never_given')

  const notYet = await canReceiveAnnouncementSms({ businessId: business.id, staffUserId: staff.id, phone: '+15551234567' })
  ok('no consent means no SMS', notYet.allowed === false)
  ok('the refusal says why, in plain words', /consent/i.test(notYet.reason), notYet.reason)

  // --- granting --------------------------------------------------------------
  await throws(
    'consent cannot be recorded without the disclosure text',
    async () =>
      grantStaffConsent({
        businessId: business.id,
        staffUserId: staff.id,
        phone: '+15551234567',
        disclosure: 'ok',
        source: 'dashboard',
      }),
    /exact words/,
  )

  await grantStaffConsent({
    businessId: business.id,
    organizationId: org.id,
    staffUserId: staff.id,
    phone: '+1 (555) 123-4567',
    disclosure: ANNOUNCEMENT_SMS_DISCLOSURE,
    source: 'dashboard',
  })
  ok('an explicit grant makes consent current', (await staffConsentState(staff.id)) === 'granted')
  const allowed = await canReceiveAnnouncementSms({ businessId: business.id, staffUserId: staff.id, phone: '+15551234567' })
  ok('consent plus active membership plus a phone allows SMS', allowed.allowed === true, allowed.reason)

  // --- the assignment is required, and it expires ----------------------------
  await prisma.staffLocationAssignment.update({
    where: { id: assignment.id },
    data: { effectiveTo: new Date(Date.now() - 60_000) },
  })
  const lapsed = await canReceiveAnnouncementSms({ businessId: business.id, staffUserId: staff.id, phone: '+15551234567' })
  ok('an ended location assignment blocks the message', lapsed.allowed === false, lapsed.reason)
  ok('the refusal names the assignment, not the consent', /assigned/i.test(lapsed.reason), lapsed.reason)
  await prisma.staffLocationAssignment.update({
    where: { id: assignment.id },
    data: { effectiveTo: null },
  })

  // --- membership and phone still matter ------------------------------------
  const noPhone = await canReceiveAnnouncementSms({ businessId: business.id, staffUserId: staff.id, phone: '' })
  ok('a missing phone number still blocks the message', noPhone.allowed === false)

  const wrongShop = await canReceiveAnnouncementSms({
    businessId: otherBusiness.id,
    staffUserId: staff.id,
    phone: '+15551234567',
  })
  ok('consent in one organization does not carry into another', wrongShop.allowed === false)

  // --- withdrawal ------------------------------------------------------------
  await withdrawStaffConsent({
    businessId: business.id,
    staffUserId: staff.id,
    phone: '+15551234567',
    source: 'dashboard',
  })
  ok('withdrawal takes effect', (await staffConsentState(staff.id)) === 'withdrawn')
  const afterWithdrawal = await canReceiveAnnouncementSms({
    businessId: business.id,
    staffUserId: staff.id,
    phone: '+15551234567',
  })
  ok('no SMS after withdrawal', afterWithdrawal.allowed === false)

  // --- carrier keywords ------------------------------------------------------
  await grantStaffConsent({
    businessId: business.id,
    staffUserId: staff.id,
    phone: '+15551234567',
    disclosure: ANNOUNCEMENT_SMS_DISCLOSURE,
    source: 'dashboard',
  })
  await applyCarrierKeyword({
    businessId: business.id,
    staffUserId: staff.id,
    phone: '+15551234567',
    keyword: 'STOP',
    providerEventId: `stop-${stamp}`,
  })
  ok('STOP withdraws consent', (await staffConsentState(staff.id)) === 'withdrawn')

  const afterStart = await applyCarrierKeyword({
    businessId: business.id,
    staffUserId: staff.id,
    phone: '+15551234567',
    keyword: 'START',
    providerEventId: `start-${stamp}`,
  })
  ok('START does not recreate consent that was withdrawn', (await staffConsentState(staff.id)) === 'withdrawn')
  ok('START reports that nothing was granted', afterStart.granted === false)

  const never = await prisma.user.create({
    data: {
      email: `never-${stamp}@example.com`,
      name: 'Never Consented',
      role: 'BARBER',
      businessId: business.id,
      passwordHash: 'x',
    },
  })
  await prisma.organizationMember.create({
    data: { organizationId: org.id, userId: never.id, role: 'FRANCHISE_OWNER', status: 'ACTIVE' },
  })
  await applyCarrierKeyword({
    businessId: business.id,
    staffUserId: never.id,
    phone: '+15559998888',
    keyword: 'START',
    providerEventId: `start-never-${stamp}`,
  })
  ok('START alone never creates consent', (await staffConsentState(never.id)) === 'never_given')
  const neverSms = await canReceiveAnnouncementSms({
    businessId: business.id,
    staffUserId: never.id,
    phone: '+15559998888',
  })
  ok('someone who only ever replied START receives no SMS', neverSms.allowed === false)

  // --- suspended membership --------------------------------------------------
  await grantStaffConsent({
    businessId: business.id,
    staffUserId: never.id,
    phone: '+15559998888',
    disclosure: ANNOUNCEMENT_SMS_DISCLOSURE,
    source: 'dashboard',
  })
  await prisma.organizationMember.updateMany({
    where: { organizationId: org.id, userId: never.id },
    data: { status: 'SUSPENDED' },
  })
  const suspended = await canReceiveAnnouncementSms({
    businessId: business.id,
    staffUserId: never.id,
    phone: '+15559998888',
  })
  ok('a suspended member is not messaged even with consent', suspended.allowed === false)
  ok('the reason names the membership, not the consent', /not active/i.test(suspended.reason), suspended.reason)

  // --- the audit trail -------------------------------------------------------
  const events = await prisma.staffSmsConsent.findMany({
    where: { staffUserId: staff.id },
    orderBy: { createdAt: 'asc' },
    select: { action: true, disclosure: true, phone: true, businessId: true },
  })
  ok('every consent action is kept, not overwritten', events.length >= 4, String(events.length))
  ok('each event stores the disclosure words', events.every((e) => (e.disclosure ?? '').length > 10))
  ok('the stored phone is normalised', events.every((e) => e.phone === '+15551234567'))
  ok('every event is stamped with the shop it belongs to', events.every((e) => e.businessId === business.id))

  // --- cleanup ---------------------------------------------------------------
  await prisma.staffSmsConsent.deleteMany({ where: { staffUserId: { in: [staff.id, never.id, outsider.id] } } })
  await prisma.organizationMember.deleteMany({ where: { organizationId: { in: [org.id, otherOrg.id] } } })
  await prisma.organizationLocation.deleteMany({ where: { businessId: { in: [business.id, otherBusiness.id] } } })
  await prisma.user.deleteMany({ where: { id: { in: [staff.id, never.id, outsider.id] } } })
  await prisma.business.deleteMany({ where: { id: { in: [business.id, otherBusiness.id] } } })
  await prisma.organization.deleteMany({ where: { id: { in: [org.id, otherOrg.id] } } })

  if (failures.length > 0) {
    console.error(`\nStaff SMS consent: ${passed} passed, ${failures.length} failed`)
    for (const failure of failures) console.error('  FAIL ' + failure)
    process.exit(1)
  }
  console.log(`Staff SMS consent: ${passed} passed, 0 failed`)
}

main()
  .catch((error) => {
    console.error('Staff SMS consent crashed:', error instanceof StaffConsentError ? error.message : error)
    process.exit(1)
  })
  .finally(() => prisma.$disconnect())
