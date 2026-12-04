/**
 * Private document storage for confidential legal agreements.
 *
 * Part 4 of the completion directive. Franchise agreements are contracts: a public blob URL is not
 * an acceptable place for them, and neither is a permanent signed link that can be forwarded. This
 * module is provider-neutral and deliberately small:
 *
 *  - it speaks the S3 API, so any private bucket that speaks S3 works (AWS, Cloudflare R2, MinIO,
 *    Backblaze), and it does not force one vendor on a deployment;
 *  - it signs every request with SigV4 in-process, so no SDK and no new dependency is needed;
 *  - it signs short-lived URLs and never returns a permanent one;
 *  - it validates what a file actually is, by its bytes, not by what the browser claimed;
 *  - it refuses to invent storage. When the environment is not configured, `readPrivateStorageConfig`
 *    says so and callers report that plainly instead of pretending a document was saved.
 */

import { createHash, createHmac } from 'crypto'

export interface PrivateStorageConfig {
  bucket: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  /** For S3-compatible providers. Defaults to AWS. */
  endpoint?: string
  /** Path-style addressing is what most S3-compatible providers expect. */
  forcePathStyle?: boolean
}

export interface PrivateStorageResult {
  ok: boolean
  config?: PrivateStorageConfig
  reason?: string
}

/**
 * Reads the private-document configuration. Every value is server-only; none of them is public and
 * none of them is ever sent to a browser.
 */
export function readPrivateStorageConfig(
  env: Record<string, string | undefined> = process.env,
): PrivateStorageResult {
  const bucket = env.PRIVATE_DOCUMENT_BUCKET?.trim()
  const region = env.PRIVATE_DOCUMENT_REGION?.trim()
  const accessKeyId = env.PRIVATE_DOCUMENT_ACCESS_KEY_ID?.trim()
  const secretAccessKey = env.PRIVATE_DOCUMENT_SECRET_ACCESS_KEY?.trim()
  if (!bucket || !region || !accessKeyId || !secretAccessKey) {
    return {
      ok: false,
      reason: 'Private document storage is not configured on this deployment, so agreement documents cannot be stored yet. Agreement records and approvals work without it.',
    }
  }
  return {
    ok: true,
    config: {
      bucket,
      region,
      accessKeyId,
      secretAccessKey,
      endpoint: env.PRIVATE_DOCUMENT_ENDPOINT?.trim() || undefined,
      forcePathStyle: env.PRIVATE_DOCUMENT_PATH_STYLE?.trim() === 'true',
    },
  }
}

// ─── What a file actually is ─────────────────────────────────────────────────

export type AgreementDocumentType = 'application/pdf' | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

export const ALLOWED_AGREEMENT_TYPES: readonly AgreementDocumentType[] = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]

export const AGREEMENT_EXTENSIONS: Record<AgreementDocumentType, string> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
}

/** 25 MB. A signed contract is not a video, and the limit is enforced before buffering. */
export const MAX_AGREEMENT_BYTES = 25 * 1024 * 1024

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  return bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b)
}

/**
 * Sniff the real type from the first bytes. A PDF starts with %PDF-, and a DOCX is a zip whose
 * first entry is [Content_Types].xml. Anything else is refused, including a file that merely
 * claims to be a PDF.
 */
export function sniffAgreementDocument(bytes: Uint8Array): AgreementDocumentType | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    // Look for the DOCX marker inside the first kilobyte of the archive's name table.
    const window = Buffer.from(bytes.slice(0, 1024)).toString('latin1')
    if (window.includes('[Content_Types].xml') || window.includes('word/')) {
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    }
  }
  return null
}

export interface AgreementDocumentValidation {
  ok: boolean
  error?: string
  contentType?: AgreementDocumentType
  extension?: string
  checksum?: string
  byteSize?: number
}

/**
 * Validate an uploaded agreement document: size, extension, and the bytes themselves. The declared
 * MIME type is only used to catch an honest mistake early; the sniffed type is what is stored.
 */
export function validateAgreementDocument(input: {
  fileName: string
  declaredType: string
  bytes: Uint8Array
}): AgreementDocumentValidation {
  const { fileName, declaredType, bytes } = input
  if (bytes.length === 0) return { ok: false, error: 'That file is empty.' }
  if (bytes.length > MAX_AGREEMENT_BYTES) {
    return { ok: false, error: `That file is larger than ${Math.round(MAX_AGREEMENT_BYTES / (1024 * 1024))} MB.` }
  }

  const name = fileName.trim().toLowerCase()
  const extension = name.includes('.') ? name.split('.').pop() ?? '' : ''
  if (extension !== 'pdf' && extension !== 'docx') {
    return { ok: false, error: 'Agreement documents must be a PDF or a Word document (.docx).' }
  }

  const sniffed = sniffAgreementDocument(bytes)
  if (!sniffed) {
    return { ok: false, error: 'That file is not a readable PDF or Word document, whatever its name says.' }
  }
  if (AGREEMENT_EXTENSIONS[sniffed] !== extension) {
    return { ok: false, error: `That file is named .${extension} but its contents are .${AGREEMENT_EXTENSIONS[sniffed]}.` }
  }
  if (declaredType && ALLOWED_AGREEMENT_TYPES.includes(declaredType as AgreementDocumentType) && declaredType !== sniffed) {
    return { ok: false, error: 'The declared file type does not match the file contents.' }
  }

  return {
    ok: true,
    contentType: sniffed,
    extension: AGREEMENT_EXTENSIONS[sniffed],
    checksum: createHash('sha256').update(bytes).digest('hex'),
    byteSize: bytes.length,
  }
}

// ─── Storage keys ────────────────────────────────────────────────────────────

/**
 * Build the storage key. Every segment is either generated here or a database id, never a
 * browser-supplied name, so a crafted filename cannot escape the prefix or overwrite a neighbour.
 */
export function agreementStorageKey(input: {
  organizationId: string
  agreementId: string
  documentId: string
  extension: string
}): string {
  const safe = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, '')
  return [
    'organizations', safe(input.organizationId),
    'agreements', safe(input.agreementId),
    'documents', safe(input.documentId),
    `document.${safe(input.extension)}`,
  ].join('/')
}

// ─── SigV4 signing (no SDK) ──────────────────────────────────────────────────

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac('sha256', key).update(value, 'utf8').digest()
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function canonicalQuery(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((key) => `${encodeRfc3986(key)}=${encodeRfc3986(params[key] ?? '')}`)
    .join('&')
}

function hostFor(config: PrivateStorageConfig): { host: string; basePath: string } {
  if (config.endpoint) {
    const url = new URL(config.endpoint)
    const basePath = url.pathname.replace(/\/$/, '')
    if (config.forcePathStyle) return { host: url.host, basePath: `${basePath}/${config.bucket}` }
    return { host: `${config.bucket}.${url.host}`, basePath }
  }
  return { host: `${config.bucket}.s3.${config.region}.amazonaws.com`, basePath: '' }
}

interface SignedRequest {
  url: string
  headers: Record<string, string>
}

/**
 * Sign a request with SigV4 query authentication, which works for both a browser-less upload and a
 * time-limited download. `expiresSeconds` is capped by callers, not here.
 */
export function presignPrivateRequest(input: {
  config: PrivateStorageConfig
  method: 'GET' | 'PUT' | 'DELETE'
  key: string
  expiresSeconds: number
  contentType?: string
  payloadHash?: string
  now?: Date
}): SignedRequest {
  const { config, method, key } = input
  const now = input.now ?? new Date()
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const dateStamp = amzDate.slice(0, 8)
  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`
  const { host, basePath } = hostFor(config)
  const canonicalUri = `${basePath}/${key.split('/').map(encodeRfc3986).join('/')}`

  const signedHeaders = input.contentType ? 'content-type;host' : 'host'
  const query: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${config.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(input.expiresSeconds),
    'X-Amz-SignedHeaders': signedHeaders,
  }
  const canonicalHeaders = input.contentType
    ? `content-type:${input.contentType}\nhost:${host}\n`
    : `host:${host}\n`
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery(query),
    canonicalHeaders,
    signedHeaders,
    input.payloadHash ?? 'UNSIGNED-PAYLOAD',
  ].join('\n')

  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${config.secretAccessKey}`, dateStamp), config.region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')

  const scheme = config.endpoint ? new URL(config.endpoint).protocol : 'https:'
  const url = `${scheme}//${host}${canonicalUri}?${canonicalQuery(query)}&X-Amz-Signature=${signature}`
  const headers: Record<string, string> = { host }
  if (input.contentType) headers['content-type'] = input.contentType
  return { url, headers }
}

// ─── Adapter ─────────────────────────────────────────────────────────────────

export interface StorageWriteResult {
  ok: boolean
  /** Plain sentence when ok is false. Never a provider error or a credential. */
  error?: string
}

export interface PrivateDocumentStore {
  /** Upload bytes. */
  put(input: { key: string; bytes: Uint8Array; contentType: string }): Promise<StorageWriteResult>
  /** A short-lived download link. Never permanent, never public. */
  signedDownloadUrl(input: { key: string; expiresSeconds: number }): { url: string; expiresAt: Date }
  /** Remove an object. Used only for a document the owner deleted before it was ever approved. */
  remove(input: { key: string }): Promise<StorageWriteResult>
}

/** Download links live for five minutes: long enough to click, short enough not to leak. */
export const DOWNLOAD_URL_TTL_SECONDS = 300

export function createPrivateDocumentStore(
  config: PrivateStorageConfig,
  fetchImpl: typeof fetch = fetch,
): PrivateDocumentStore {
  return {
    async put({ key, bytes, contentType }) {
      const signed = presignPrivateRequest({ config, method: 'PUT', key, expiresSeconds: 300, contentType })
      const response = await fetchImpl(signed.url, {
        method: 'PUT',
        headers: signed.headers,
        body: Buffer.from(bytes),
      }).catch(() => null)
      if (!response || !response.ok) {
        return { ok: false, error: 'The document could not be stored. Nothing was saved; try again.' }
      }
      return { ok: true }
    },

    signedDownloadUrl({ key, expiresSeconds }) {
      const ttl = Math.min(Math.max(expiresSeconds, 30), 900)
      const signed = presignPrivateRequest({ config, method: 'GET', key, expiresSeconds: ttl })
      return { url: signed.url, expiresAt: new Date(Date.now() + ttl * 1000) }
    },

    async remove({ key }) {
      // Signed as a DELETE: the method is part of the signature, so a GET signature would not
      // authorise it. The URL is used here and never handed to a browser.
      const signed = presignPrivateRequest({ config, method: 'DELETE', key, expiresSeconds: 60 })
      const response = await fetchImpl(signed.url, { method: 'DELETE' }).catch(() => null)
      return response?.ok ? { ok: true } : { ok: false, error: 'The stored document could not be removed.' }
    },
  }
}
