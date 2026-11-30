import assert from 'node:assert/strict'
import { prisma } from '../src/lib/prisma'

const configuration = process.env.CLIENT_CONFIGURATION
if (!['solo', 'multi-barber', 'multi-location'].includes(configuration ?? '')) {
  throw new Error('Set CLIENT_CONFIGURATION to solo, multi-barber, or multi-location.')
}
if (!process.env.DATABASE_URL) {
  throw new Error('CLIENT_CONFIGURATION tests require an explicitly configured disposable DATABASE_URL.')
}

async function main() {
  const stamp = `${configuration}-${Date.now()}`
  const business = await prisma.business.create({
    data: { name: `Client ${configuration}`, slug: `client-${stamp}`, timezone: 'America/Los_Angeles' },
  })
  const businessIds = [business.id]
  let organizationId: string | null = null

  try {
    const owner = await prisma.user.create({
      data: { email: `owner-${stamp}@matrix.test`, name: 'Client owner', role: 'OWNER', passwordHash: 'test-only', businessId: business.id },
    })
    assert.equal(owner.businessId, business.id)

    if (configuration === 'multi-barber') {
      const coOwner = await prisma.user.create({
        data: { email: `admin-${stamp}@matrix.test`, name: 'Co-owner', role: 'BUSINESS_ADMIN', passwordHash: 'test-only', businessId: business.id },
      })
      const barbers = await Promise.all(['One', 'Two', 'Three'].map((name) =>
        prisma.barber.create({ data: { businessId: business.id, name: `${name} ${stamp}` } }),
      ))
      assert.equal(coOwner.businessId, business.id)
      assert.equal(barbers.length, 3)
      assert.ok(barbers.every((barber) => barber.businessId === business.id))
      console.log('RESULT multi-barber: business, owner, co-owner, and 3 independent barber records verified')
    } else if (configuration === 'multi-location') {
      const [secondBusiness, franchiseOwner, regionalManager] = await Promise.all([
        prisma.business.create({ data: { name: `Second shop ${stamp}`, slug: `second-${stamp}`, timezone: 'America/Los_Angeles' } }),
        prisma.user.create({ data: { email: `franchise-${stamp}@matrix.test`, name: 'Franchise owner', role: 'OWNER', passwordHash: 'test-only', businessId: business.id } }),
        prisma.user.create({ data: { email: `regional-${stamp}@matrix.test`, name: 'Regional manager', role: 'OWNER', passwordHash: 'test-only', businessId: business.id } }),
      ])
      businessIds.push(secondBusiness.id)
      const organization = await prisma.organization.create({ data: { name: `Organization ${stamp}`, slug: `org-${stamp}` } })
      organizationId = organization.id
      await prisma.organizationLocation.createMany({
        data: [
          { organizationId: organization.id, businessId: business.id, region: 'North', status: 'active' },
          { organizationId: organization.id, businessId: secondBusiness.id, region: 'South', status: 'active' },
        ],
      })
      await prisma.organizationMember.createMany({ data: [
        { organizationId: organization.id, userId: owner.id, role: 'ORGANIZATION_OWNER', status: 'ACTIVE' },
        { organizationId: organization.id, userId: franchiseOwner.id, role: 'FRANCHISE_OWNER', status: 'ACTIVE' },
        { organizationId: organization.id, userId: regionalManager.id, role: 'REGIONAL_MANAGER', status: 'ACTIVE', regions: ['North'] },
      ] })
      await prisma.staffLocationAssignment.create({
        data: { organizationId: organization.id, userId: franchiseOwner.id, businessId: secondBusiness.id, role: 'FRANCHISE_OWNER', createdById: owner.id },
      })
      const { resolveOrganizationContext } = await import('../src/lib/organization/resolve')
      const franchiseContext = await resolveOrganizationContext(franchiseOwner.id)
      assert.deepEqual(franchiseContext.context?.locationBusinessIds.sort(), [business.id, secondBusiness.id].sort())
      const regionalContext = await resolveOrganizationContext(regionalManager.id)
      assert.deepEqual(regionalContext.context?.locationBusinessIds, [business.id])
      assert.equal((await prisma.organizationLocation.count({ where: { organizationId: organization.id } })), 2)
      console.log('RESULT multi-location: isolated organization, franchise scope, and regional restriction verified')
    } else {
      assert.equal(await prisma.organizationLocation.count({ where: { businessId: business.id } }), 0)
      assert.equal(await prisma.organizationMember.count({ where: { userId: owner.id } }), 0)
      console.log('RESULT solo: independent single-business owner without organization requirements verified')
    }
  } finally {
    if (organizationId) await prisma.organization.delete({ where: { id: organizationId } })
    // The job database is disposable and unique to this matrix cell. Delete only businesses
    // created by this run; user and barber rows cascade from their business.
    await prisma.business.deleteMany({ where: { id: { in: businessIds } } })
    await prisma.$disconnect()
  }
}

main().catch(async (error) => {
  console.error(error)
  await prisma.$disconnect()
  process.exitCode = 1
})
