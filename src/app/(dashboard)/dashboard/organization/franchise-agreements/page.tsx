import { redirect } from 'next/navigation'
import { requireAuth } from '@/lib/auth-helpers'
import { can } from '@/lib/organization/capabilities'
import { resolveOrganizationContext } from '@/lib/organization/resolve'
import { withTenantAndOrganization } from '@/lib/tenant-context'
import { agreementStatusAt } from '@/lib/organization/franchise-agreements'
import { readPrivateStorageConfig } from '@/lib/storage/private-documents'
import { FranchiseAgreementsManager } from '@/components/organization/FranchiseAgreementsManager'

export const dynamic = 'force-dynamic'
export const metadata = {
  title: 'Franchise Agreements',
  description: 'Review franchise agreement status, key dates, and approval actions for your authorized locations.',
}

export default async function FranchiseAgreementsPage() {
  const auth = await requireAuth()
  if (!auth.success) redirect('/login')
  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) {
    return <section className="mx-auto max-w-3xl rounded-xl border border-border bg-card p-6"><h1 className="text-2xl font-semibold">Franchise agreements</h1><p className="mt-2 text-sm text-muted-foreground">You are not a member of an organization.</p></section>
  }
  const context = resolved.context
  if (!can(context.role, 'franchise.agreement.read')) {
    return <section className="mx-auto max-w-3xl rounded-xl border border-border bg-card p-6"><h1 className="text-2xl font-semibold">Franchise agreements</h1><p className="mt-2 text-sm text-muted-foreground">Your current role does not include access to franchise agreements.</p></section>
  }

  const [agreementGroups, locationRows] = await Promise.all([
    Promise.all(context.locationBusinessIds.map((businessId) =>
      withTenantAndOrganization(businessId, context.organizationId, (tx) => tx.franchiseAgreement.findMany({
        where: { organizationId: context.organizationId, businessId },
        include: {
          location: { select: { business: { select: { name: true } } } },
          _count: { select: { documents: { where: { deletedAt: null } } } },
        },
        orderBy: [{ expirationDate: 'asc' }, { updatedAt: 'desc' }],
        take: 200,
      })),
    )),
    Promise.all(context.locationBusinessIds.map((businessId) =>
      withTenantAndOrganization(businessId, context.organizationId, (tx) => tx.organizationLocation.findFirst({
        where: { organizationId: context.organizationId, businessId, status: { not: 'closed' } },
        select: { businessId: true, business: { select: { name: true } } },
      })),
    )),
  ])
  const agreements = agreementGroups.flat().sort((a, b) =>
    (a.expirationDate?.getTime() ?? Number.MAX_SAFE_INTEGER) - (b.expirationDate?.getTime() ?? Number.MAX_SAFE_INTEGER),
  ).slice(0, 200)
  const locations = locationRows
    .filter((location): location is NonNullable<typeof location> => location !== null)
    .sort((a, b) => a.business.name.localeCompare(b.business.name))

  const privateStorageConfigured = readPrivateStorageConfig().ok

  return (
    <FranchiseAgreementsManager
      agreements={agreements.map(({ location, _count, ...agreement }) => ({
        id: agreement.id,
        agreementNumber: agreement.agreementNumber,
        title: agreement.title,
        agreementType: agreement.agreementType,
        status: agreementStatusAt(agreement.status, agreement.expirationDate),
        effectiveDate: agreement.effectiveDate.toISOString(),
        expirationDate: agreement.expirationDate?.toISOString() ?? null,
        renewalDate: agreement.renewalDate?.toISOString() ?? null,
        locationName: location.business.name,
        documentCount: _count.documents,
      }))}
      locations={locations.map((location) => ({ businessId: location.businessId, name: location.business.name }))}
      canCreate={can(context.role, 'franchise.agreement.create')}
      canApprove={can(context.role, 'franchise.agreement.approve')}
      canRenew={can(context.role, 'franchise.agreement.renew')}
      storageConfigured={privateStorageConfigured}
      canUploadDocuments={can(context.role, 'franchise.agreement.version.manage')}
      canTerminate={can(context.role, 'franchise.agreement.terminate')}
    />
  )
}
