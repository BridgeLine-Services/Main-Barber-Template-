import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { can } from '../src/lib/permissions'

let passed = 0
let failed = 0
function check(name: string, condition: boolean) {
  if (condition) {
    passed += 1
    console.log(`PASS ${name}`)
  } else {
    failed += 1
    console.error(`FAIL ${name}`)
  }
}

const root = join(__dirname, '..')
const read = (path: string) => readFileSync(join(root, path), 'utf8')
const listRoute = read('src/app/api/dashboard/memberships/route.ts')
const plansRoute = read('src/app/api/dashboard/memberships/plans/route.ts')
const settingsRoute = read('src/app/api/dashboard/memberships/settings/route.ts')
const cancelRoute = read('src/app/api/dashboard/memberships/[id]/cancel/route.ts')
const detailRoute = read('src/app/api/dashboard/memberships/[id]/route.ts')
const page = read('src/app/(dashboard)/dashboard/memberships/page.tsx')
const screen = read('src/app/(dashboard)/dashboard/memberships/MembershipsClient.tsx')
const sidebar = read('src/components/dashboard/Sidebar.tsx')
const mobileNav = read('src/components/dashboard/MobileBottomNav.tsx')
const library = read('src/lib/memberships.ts')
const existingMembershipTests = read('tests/memberships.test.ts')
const renewalTests = read('tests/memberships-renewals.test.ts')

console.log('\n--- permissions and tenant boundaries ---')
check('owners can manage membership settings', can('OWNER', 'business.manage-settings'))
check('explicit business administrators can manage membership settings', can('BUSINESS_ADMIN', 'business.manage-settings'))
check('barbers cannot manage membership settings', !can('BARBER', 'business.manage-settings'))
check('customers cannot manage membership settings', !can('CUSTOMER', 'business.manage-settings'))
check('membership data routes use owner/admin guards', [listRoute, plansRoute, settingsRoute, cancelRoute, detailRoute].every((route) => route.includes('requireBusinessAdmin')))
check('list and enrollment resolve business from the session', /const businessId = user\.businessId/.test(listRoute) && /businessId,\s*customerId: parsed\.data\.customerId/.test(listRoute))
check('membership history scopes the record and ledger to the session business', /where: \{ id, businessId: user\.businessId \}/.test(detailRoute) && /businessId: user\.businessId/.test(detailRoute))
check('no membership management route accepts a browser-supplied business id', ![listRoute, plansRoute, settingsRoute, cancelRoute, detailRoute].some((route) => /businessId:\s*(body|payload|params|query|searchParams|input)\./.test(route)))
check('membership page is restricted to owner/admin accounts', /\['OWNER', 'BUSINESS_ADMIN'\]/.test(page))

console.log('\n--- plan and member actions ---')
check('plans support create, edit, and deactivate operations', /export async function POST/.test(plansRoute) && /export async function PATCH/.test(plansRoute) && /export async function DELETE/.test(plansRoute))
check('plan deactivation preserves history instead of deleting', /data: \{ active: false \}/.test(plansRoute) && !/membershipPlan\.delete/.test(plansRoute))
check('agreement-affecting plan changes are blocked when history exists', /changesMemberTerms/.test(plansRoute) && /Create a new plan and deactivate this one/.test(plansRoute))
check('customer enrollment is business-scoped and starts through the existing membership engine', /enrollCustomer\(/.test(listRoute) && /where: \{ id: parsed\.data\.customerId, businessId \}/.test(listRoute))
check('owners can view payment and benefit history for a membership', /payments/.test(detailRoute) && /membershipUsage\.findMany/.test(detailRoute))
check('membership cancellation remains tenant-scoped', /user\.businessId/.test(cancelRoute) && /cancelMembership\(/.test(cancelRoute))
check('members and history remain viewable when the feature flag is off', /featureEnabled/.test(listRoute) && /memberships: memberships\.map/.test(listRoute))

console.log('\n--- owner experience and existing lifecycle coverage ---')
check('dashboard navigation includes memberships on desktop and mobile', sidebar.includes("href: '/dashboard/memberships'") && mobileNav.includes("href: '/dashboard/memberships'"))
check('the dashboard presents member-friendly payment and membership labels', screen.includes('Payment needs attention') && screen.includes('Payment was unsuccessful') && screen.includes("CANCELED: 'Canceled'") && screen.includes("PAST_DUE: 'Payment needs attention'"))
check('the dashboard includes loading, error, and empty states', /Loading membership list/.test(screen) && /role="alert"/.test(screen) && /No members yet/.test(screen))
check('disabling memberships clearly preserves existing agreements and history', /Existing memberships, paid periods, customer agreements, and history are not deleted or canceled/.test(screen))
check('payment failure and cancellation remain covered by existing tests', existingMembershipTests.includes('non-succeeded payment does NOT activate') && existingMembershipTests.includes('PENDING cancellation is immediate'))
check('renewal failure remains covered by existing tests', renewalTests.includes('invoice.payment_failed marks ACTIVE membership PAST_DUE') && renewalTests.includes('no free period granted'))
check('the interface uses the current membership library instead of implementing payment logic', listRoute.includes('enrollCustomer') && library.includes('activateMembershipForPayment'))

console.log(`\nMembership management checks: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
