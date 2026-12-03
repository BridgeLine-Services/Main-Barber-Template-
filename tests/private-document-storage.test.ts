/**
 * Private agreement document storage.
 *
 * The properties that matter: a file is judged by its bytes, a storage key cannot escape its
 * prefix, a download link is short-lived, and an unconfigured deployment says so rather than
 * pretending a confidential document was saved somewhere safe.
 */

import {
  agreementStorageKey,
  createPrivateDocumentStore,
  DOWNLOAD_URL_TTL_SECONDS,
  MAX_AGREEMENT_BYTES,
  presignPrivateRequest,
  readPrivateStorageConfig,
  sniffAgreementDocument,
  validateAgreementDocument,
} from '../src/lib/storage/private-documents'

let passed = 0
let failed = 0
function ok(condition: boolean, message: string) {
  if (condition) passed++
  else { failed++; console.error(`FAIL ${message}`) }
}

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0x00])
// A minimal zip header followed by the DOCX content-types marker.
const DOCX = new Uint8Array([
  0x50, 0x4b, 0x03, 0x04,
  ...Buffer.from('[Content_Types].xml', 'latin1'),
  ...new Array(20).fill(0),
])

const CONFIG = {
  bucket: 'agreements',
  region: 'us-east-1',
  accessKeyId: 'AKIAEXAMPLE',
  secretAccessKey: 'secret-example',
}

// ─── Configuration ───────────────────────────────────────────────────────────
ok(!readPrivateStorageConfig({}).ok, 'an unconfigured deployment reports itself unconfigured')
ok(Boolean(readPrivateStorageConfig({}).reason?.includes('not configured')), 'and says so in plain words')
ok(readPrivateStorageConfig({
  PRIVATE_DOCUMENT_BUCKET: 'b', PRIVATE_DOCUMENT_REGION: 'r',
  PRIVATE_DOCUMENT_ACCESS_KEY_ID: 'k', PRIVATE_DOCUMENT_SECRET_ACCESS_KEY: 's',
}).ok, 'a fully configured deployment reads its config')

// ─── Content sniffing ────────────────────────────────────────────────────────
ok(sniffAgreementDocument(PDF) === 'application/pdf', 'a PDF is recognised by its bytes')
ok(sniffAgreementDocument(DOCX)?.includes('wordprocessingml') === true, 'a DOCX is recognised by its archive')
ok(sniffAgreementDocument(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c])) === null, 'an HTML file is not a document')

// ─── Validation ──────────────────────────────────────────────────────────────
const good = validateAgreementDocument({ fileName: 'agreement.pdf', declaredType: 'application/pdf', bytes: PDF })
ok(good.ok && good.contentType === 'application/pdf', 'a real PDF validates')
ok(good.checksum?.length === 64, 'a SHA-256 checksum is calculated')

const disguised = validateAgreementDocument({ fileName: 'agreement.pdf', declaredType: 'application/pdf', bytes: new Uint8Array([0x4d, 0x5a, 0x90]) })
ok(!disguised.ok, 'an executable renamed to .pdf is refused')

const wrongExtension = validateAgreementDocument({ fileName: 'agreement.pdf', declaredType: 'application/pdf', bytes: DOCX })
ok(!wrongExtension.ok, 'a .pdf whose contents are a Word document is refused')

ok(!validateAgreementDocument({ fileName: 'notes.txt', declaredType: 'text/plain', bytes: PDF }).ok, 'an unsupported extension is refused')
ok(!validateAgreementDocument({ fileName: 'agreement.pdf', declaredType: 'application/pdf', bytes: new Uint8Array() }).ok, 'an empty file is refused')
ok(!validateAgreementDocument({
  fileName: 'huge.pdf', declaredType: 'application/pdf',
  bytes: new Uint8Array(MAX_AGREEMENT_BYTES + 1),
}).ok, 'a file over the limit is refused before it is stored')

// ─── Keys ────────────────────────────────────────────────────────────────────
const key = agreementStorageKey({ organizationId: 'org1', agreementId: 'agr1', documentId: 'doc1', extension: 'pdf' })
ok(key === 'organizations/org1/agreements/agr1/documents/doc1/document.pdf', `the key is deterministic (got ${key})`)
const hostile = agreementStorageKey({
  organizationId: '../../etc', agreementId: 'a/b', documentId: 'd d', extension: 'pdf',
})
ok(!hostile.includes('..') && !hostile.includes('a/b') && !hostile.includes(' '), 'a hostile identifier cannot escape the prefix')

// ─── Signing ─────────────────────────────────────────────────────────────────
const signed = presignPrivateRequest({ config: CONFIG, method: 'GET', key, expiresSeconds: 300, now: new Date('2026-12-03T10:00:00Z') })
ok(signed.url.startsWith('https://agreements.s3.us-east-1.amazonaws.com/'), 'the default AWS host is used')
ok(signed.url.includes('X-Amz-Signature='), 'the link is signed')
ok(signed.url.includes('X-Amz-Expires=300'), 'the expiry is part of the signature')
ok(!signed.url.includes(CONFIG.secretAccessKey), 'the secret never appears in the link')

const custom = presignPrivateRequest({
  config: { ...CONFIG, endpoint: 'https://account.r2.cloudflarestorage.com', forcePathStyle: true },
  method: 'PUT', key, expiresSeconds: 300, contentType: 'application/pdf', now: new Date('2026-12-03T10:00:00Z'),
})
ok(custom.url.startsWith('https://account.r2.cloudflarestorage.com/agreements/'), 'path-style addressing works for S3-compatible providers')
ok(custom.url.includes('X-Amz-SignedHeaders=content-type%3Bhost'), 'the content type is signed for an upload')

// ─── Store behaviour ─────────────────────────────────────────────────────────
async function main() {
  const calls: string[] = []
  const store = createPrivateDocumentStore(CONFIG, (async (url: string, init: RequestInit = {}) => {
    calls.push(`${(init.method ?? 'GET').toUpperCase()} ${url.split('?')[0]}`)
    return new Response(null, { status: 200 })
  }) as unknown as typeof fetch)

  const uploaded = await store.put({ key, bytes: PDF, contentType: 'application/pdf' })
  ok(uploaded.ok && calls[0].startsWith('PUT '), 'an upload is a server-side PUT to the private bucket')

  const link = store.signedDownloadUrl({ key, expiresSeconds: DOWNLOAD_URL_TTL_SECONDS })
  ok(link.url.includes('X-Amz-Signature='), 'a download link is signed')
  ok(link.expiresAt.getTime() > Date.now(), 'the link expires in the future')
  ok(!link.url.startsWith('http://'), 'the link is never plain http')

  const longLived = store.signedDownloadUrl({ key, expiresSeconds: 86_400 })
  ok(longLived.url.includes('X-Amz-Expires=900'), 'a long expiry is capped at fifteen minutes')

  const removed = await store.remove({ key })
  ok(removed.ok && calls.some((c) => c.startsWith('DELETE ')), 'removal is a signed DELETE, not a GET')

  const failing = createPrivateDocumentStore(CONFIG, (async () => new Response(null, { status: 500 })) as unknown as typeof fetch)
  const failedUpload = await failing.put({ key, bytes: PDF, contentType: 'application/pdf' })
  ok(!failedUpload.ok && Boolean(failedUpload.error), 'a failed upload reports failure instead of success')

  console.log(`\nPrivate document storage: ${passed} passed, ${failed} failed`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => { console.error(error); process.exit(1) })
