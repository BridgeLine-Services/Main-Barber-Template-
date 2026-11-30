import { prisma } from '../src/lib/prisma'
import { createEmployeeGroup, listEmployeeGroups, resolveActiveEmployeeGroup, updateEmployeeGroup } from '../src/lib/organization/employee-groups'
import type { OrgContext } from '../src/lib/organization/resolve'

const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const failures: string[] = []
let passed = 0
function check(name: string, condition: boolean) {
  if (condition) passed += 1
  else failures.push(name)
}

async function main() {
  const organization = await prisma.organization.create({ data: { name: `Groups ${stamp}`, slug: `groups-${stamp}` } })
  const otherOrganization = await prisma.organization.create({ data: { name: `Other groups ${stamp}`, slug: `other-groups-${stamp}` } })
  const business = await prisma.business.create({ data: { name: `Group shop ${stamp}`, slug: `group-shop-${stamp}` } })
  const otherBusiness = await prisma.business.create({ data: { name: `Other shop ${stamp}`, slug: `other-shop-${stamp}` } })
  const employee = await prisma.user.create({ data: { email: `groups-${stamp}@example.test`, name: 'Group Employee', passwordHash: 'test' } })
  const outsider = await prisma.user.create({ data: { email: `outsider-${stamp}@example.test`, name: 'Other Organization Employee', passwordHash: 'test' } })

  try {
    await prisma.organizationLocation.create({ data: { organizationId: organization.id, businessId: business.id } })
    await prisma.organizationLocation.create({ data: { organizationId: otherOrganization.id, businessId: otherBusiness.id } })
    await prisma.organizationMember.create({ data: { organizationId: organization.id, userId: employee.id, role: 'FRANCHISE_OWNER', status: 'ACTIVE', regions: [] } })
    await prisma.organizationMember.create({ data: { organizationId: otherOrganization.id, userId: outsider.id, role: 'FRANCHISE_OWNER', status: 'ACTIVE', regions: [] } })
    await prisma.staffLocationAssignment.create({ data: { organizationId: organization.id, userId: employee.id, businessId: business.id, role: 'FRANCHISE_OWNER', effectiveFrom: new Date(Date.now() - 60_000) } })
    await prisma.staffLocationAssignment.create({ data: { organizationId: otherOrganization.id, userId: outsider.id, businessId: otherBusiness.id, role: 'FRANCHISE_OWNER', effectiveFrom: new Date(Date.now() - 60_000) } })

    const context: OrgContext = {
      organizationId: organization.id,
      organizationName: organization.name,
      membershipId: 'test-owner-membership',
      role: 'ORGANIZATION_OWNER',
      regions: [],
      allRegions: true,
      locationBusinessIds: [business.id],
      homeBusinessId: null,
    }
    const created = await createEmployeeGroup(context, 'test-owner', { name: 'Opening team', description: 'Opening shift', memberIds: [employee.id] })
    check('authorized owner creates an employee group', created.ok)
    if (!created.ok) throw new Error('Could not create test employee group')

    const groups = await listEmployeeGroups(context, true)
    check('group and members can be viewed in its organization', groups.some((group) => group.id === created.groupId && group.memberIds.includes(employee.id)))
    const group = await resolveActiveEmployeeGroup(context, created.groupId)
    check('active assigned member resolves for a group announcement', Boolean(group?.userIds.includes(employee.id) && group.businessIds.includes(business.id)))

    const foreignMember = await updateEmployeeGroup(context, 'test-owner', created.groupId, { memberIds: [employee.id, outsider.id] })
    check('a person from another organization cannot be added', !foreignMember.ok && foreignMember.status === 400)

    await prisma.organizationMember.update({ where: { organizationId_userId: { organizationId: organization.id, userId: employee.id } }, data: { status: 'SUSPENDED' } })
    const suspendedGroup = await resolveActiveEmployeeGroup(context, created.groupId)
    check('a suspended member is excluded from new announcements', suspendedGroup?.userIds.length === 0 && suspendedGroup.businessIds.length === 0)

    const deactivated = await updateEmployeeGroup(context, 'test-owner', created.groupId, { active: false })
    check('a group can be deactivated', deactivated.ok && await resolveActiveEmployeeGroup(context, created.groupId) === null)
    const restored = await updateEmployeeGroup(context, 'test-owner', created.groupId, { active: true })
    check('an authorized manager can reactivate a group', restored.ok)

    const unauthorized: OrgContext = { ...context, role: 'FRANCHISE_OWNER' }
    const denied = await createEmployeeGroup(unauthorized, employee.id, { name: 'Not allowed' })
    check('a staff member without group capability cannot create groups', !denied.ok && denied.status === 403)
  } finally {
    await prisma.organizationEmployeeGroup.deleteMany({ where: { organizationId: organization.id } })
    await prisma.staffLocationAssignment.deleteMany({ where: { organizationId: { in: [organization.id, otherOrganization.id] } } })
    await prisma.organizationMember.deleteMany({ where: { organizationId: { in: [organization.id, otherOrganization.id] } } })
    await prisma.organizationLocation.deleteMany({ where: { organizationId: { in: [organization.id, otherOrganization.id] } } })
    await prisma.user.deleteMany({ where: { id: { in: [employee.id, outsider.id] } } })
    await prisma.business.deleteMany({ where: { id: { in: [business.id, otherBusiness.id] } } })
    await prisma.organization.deleteMany({ where: { id: { in: [organization.id, otherOrganization.id] } } })
  }

  console.log(`Employee groups: ${passed} passed, ${failures.length} failed`)
  for (const failure of failures) console.error(`  FAIL ${failure}`)
  await prisma.$disconnect()
  if (failures.length) process.exitCode = 1
}

main().catch(async (error) => {
  console.error('Employee group tests could not complete:', error)
  await prisma.$disconnect()
  process.exitCode = 1
})
