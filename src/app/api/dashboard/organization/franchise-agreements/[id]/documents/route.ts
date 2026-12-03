import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { requireAuth } from '@/lib/auth-helpers'
import { can } from '@/lib/organization/capabilities'
import { resolveOrganizationContext } from '@/lib/organization/resolve'
import { withTenantAndOrganization } from '@/lib/tenant-context'
import { canAccessAgreementDocument } from '@/lib/organization/franchise-agreements'
import {
  createPrivateDocumentStore,
  agreementStorageKey,
  DOWNLOAD_URL_TTL_SECONDS,
  readPrivateStorageConfig,
  validateAgreementDocument,
} from '@/lib/storage/private-documents'

export const dynamic = 'force-dynamic'

/**
 * GET: list the documents on an agreement, each with a short-lived download link.
 *
 * The link is minted per request and expires in minutes. Nothing here returns a permanent URL,
 * and a document belonging to another organization or another location is never listed.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (!auth.success) return auth.response
  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) {
    return NextResponse.json({ error: 'You are not a member of an organization.' }, { status: 403 })
  }
  const context = resolved.context
  const { id } = await params

  const storage = readPrivateStorageConfig()
  if (!storage.ok || !storage.config) {
    return NextResponse.json({ documents: [], storageConfigured: false, message: storage.reason }, { status: 200 })
  }

  let agreement: { businessId: string; organizationId: string } | null = null
  let documents: Array<{
    id: string; storageKey: string; originalName: string; contentType: string
    byteSize: number; checksum: string; uploadedAt: Date; deletedAt: Date | null
    versions: Array<{ versionNumber: number; approvalStatus: string; uploadedAt: Date }>
  }> = []
  try {
    for (const businessId of context.locationBusinessIds) {
      const found = await withTenantAndOrganization(businessId, context.organizationId, (tx) => tx.franchiseAgreement.findFirst({
        where: { id, organizationId: context.organizationId, businessId },
        select: {
          organizationId: true,
          businessId: true,
          documents: {
            where: { deletedAt: null },
            orderBy: { uploadedAt: 'desc' },
            select: {
              id: true, storageKey: true, originalName: true, contentType: true,
              byteSize: true, checksum: true, uploadedAt: true, deletedAt: true,
              versions: { orderBy: { versionNumber: 'desc' }, select: { versionNumber: true, approvalStatus: true, uploadedAt: true } },
            },
          },
        },
      }))
      if (found) {
        agreement = { businessId: found.businessId, organizationId: found.organizationId }
        documents = found.documents
        break
      }
    }
  } catch (error) {
    console.error('Failed to list agreement documents:', error)
    return NextResponse.json({ error: 'Agreement documents could not be loaded.' }, { status: 500 })
  }
  if (!agreement) return NextResponse.json({ error: 'Agreement not found.' }, { status: 404 })
  if (!canAccessAgreementDocument(context, agreement)) {
    return NextResponse.json({ error: 'Your role cannot view agreement documents.' }, { status: 403 })
  }

  const store = createPrivateDocumentStore(storage.config)
  return NextResponse.json({
    storageConfigured: true,
    documents: documents.map((document) => ({
      id: document.id,
      originalName: document.originalName,
      contentType: document.contentType,
      byteSize: document.byteSize,
      checksum: document.checksum,
      uploadedAt: document.uploadedAt,
      versions: document.versions,
      // A fresh, short-lived link for this response only.
      downloadUrl: store.signedDownloadUrl({ key: document.storageKey, expiresSeconds: DOWNLOAD_URL_TTL_SECONDS }).url,
      expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS,
    })),
  })
}

/**
 * POST: upload a new document version.
 *
 * Order matters: authorize, validate the bytes, store the object, then record the rows. If the
 * storage write fails, no database row is created, so an agreement can never point at a document
 * that was never saved.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAuth()
  if (!auth.success) return auth.response
  const resolved = await resolveOrganizationContext(auth.user.id)
  if (!resolved.ok || !resolved.context) {
    return NextResponse.json({ error: 'You are not a member of an organization.' }, { status: 403 })
  }
  const context = resolved.context
  if (!can(context.role, 'franchise.agreement.version.manage')) {
    return NextResponse.json({ error: 'Your role cannot add agreement documents.' }, { status: 403 })
  }

  const storage = readPrivateStorageConfig()
  if (!storage.ok || !storage.config) {
    return NextResponse.json({ error: storage.reason }, { status: 503 })
  }

  const { id } = await params
  let agreement: { businessId: string; organizationId: string } | null = null
  try {
    for (const businessId of context.locationBusinessIds) {
      const found = await withTenantAndOrganization(businessId, context.organizationId, (tx) => tx.franchiseAgreement.findFirst({
        where: { id, organizationId: context.organizationId, businessId },
        select: { organizationId: true, businessId: true },
      }))
      if (found) { agreement = found; break }
    }
  } catch (error) {
    console.error('Failed to load agreement for upload:', error)
    return NextResponse.json({ error: 'Agreement could not be loaded.' }, { status: 500 })
  }
  if (!agreement) return NextResponse.json({ error: 'Agreement not found.' }, { status: 404 })
  if (!canAccessAgreementDocument(context, agreement)) {
    return NextResponse.json({ error: 'That agreement is outside your assigned scope.' }, { status: 403 })
  }

  const formData = await request.formData().catch(() => null)
  const file = formData?.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a document to upload.' }, { status: 400 })

  const bytes = new Uint8Array(await file.arrayBuffer())
  const validation = validateAgreementDocument({ fileName: file.name, declaredType: file.type, bytes })
  if (!validation.ok || !validation.contentType || !validation.extension || !validation.checksum) {
    return NextResponse.json({ error: validation.error ?? 'That document could not be accepted.' }, { status: 400 })
  }

  const documentId = randomUUID()
  const storageKey = agreementStorageKey({
    organizationId: agreement.organizationId,
    agreementId: id,
    documentId,
    extension: validation.extension,
  })

  const store = createPrivateDocumentStore(storage.config)
  const stored = await store.put({ key: storageKey, bytes, contentType: validation.contentType })
  if (!stored.ok) return NextResponse.json({ error: stored.error }, { status: 502 })

  try {
    const saved = await withTenantAndOrganization(agreement.businessId, agreement.organizationId, async (tx) => {
      const document = await tx.franchiseAgreementDocument.create({
        data: {
          id: documentId,
          organizationId: agreement!.organizationId,
          agreementId: id,
          storageKey,
          checksum: validation.checksum!,
          contentType: validation.contentType!,
          byteSize: validation.byteSize ?? bytes.length,
          originalName: file.name.slice(0, 200),
          uploadedById: auth.user.id,
        },
        select: { id: true, originalName: true, uploadedAt: true },
      })

      const latest = await tx.franchiseAgreementVersion.findFirst({
        where: { organizationId: agreement!.organizationId, agreementId: id },
        orderBy: { versionNumber: 'desc' },
        select: { versionNumber: true },
      })
      const version = await tx.franchiseAgreementVersion.create({
        data: {
          organizationId: agreement!.organizationId,
          agreementId: id,
          documentId: document.id,
          versionNumber: (latest?.versionNumber ?? 0) + 1,
          checksum: validation.checksum!,
          uploadedById: auth.user.id,
          changeDescription: 'Document uploaded for review.',
        },
        select: { id: true, versionNumber: true, approvalStatus: true },
      })

      await tx.auditLog.create({
        data: {
          businessId: agreement!.businessId,
          userId: auth.user.id,
          action: 'FRANCHISE_AGREEMENT_DOCUMENT_UPLOADED',
          entityType: 'FranchiseAgreement',
          entityId: id,
          description: 'Uploaded an agreement document to private storage. It is awaiting review.',
          newValues: { documentId: document.id, versionNumber: version.versionNumber, checksum: validation.checksum },
        },
      }).catch(() => {})

      return { document, version }
    })

    return NextResponse.json({
      success: true,
      document: {
        id: saved.document.id,
        originalName: saved.document.originalName,
        uploadedAt: saved.document.uploadedAt,
        versionNumber: saved.version.versionNumber,
        approvalStatus: saved.version.approvalStatus,
        checksum: validation.checksum,
      },
      message: 'The document is stored privately and is awaiting review. It is not public and the link expires.',
    }, { status: 201 })
  } catch (error) {
    console.error('Failed to record agreement document:', error)
    // The object exists but no row points at it; remove it so nothing is orphaned.
    await store.remove({ key: storageKey }).catch(() => {})
    return NextResponse.json({ error: 'The document could not be recorded, so it was not saved.' }, { status: 500 })
  }
}
