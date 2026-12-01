import { can, type Capability } from './capabilities'
import type { OrgContext } from './resolve'

export type AgreementStatus =
  | 'DRAFT'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'ACTIVE'
  | 'EXPIRING'
  | 'EXPIRED'
  | 'RENEWAL_PENDING'
  | 'TERMINATED'
  | 'ARCHIVED'

export type AgreementAction = 'submit' | 'approve' | 'activate' | 'renew' | 'terminate' | 'archive'

const TRANSITIONS: Record<AgreementAction, Partial<Record<AgreementStatus, AgreementStatus[]>>> = {
  submit: { DRAFT: ['PENDING_APPROVAL'], RENEWAL_PENDING: ['PENDING_APPROVAL'] },
  approve: { PENDING_APPROVAL: ['APPROVED'] },
  activate: { APPROVED: ['ACTIVE'] },
  renew: { ACTIVE: ['RENEWAL_PENDING'], EXPIRING: ['RENEWAL_PENDING'], EXPIRED: ['RENEWAL_PENDING'] },
  terminate: { DRAFT: ['TERMINATED'], PENDING_APPROVAL: ['TERMINATED'], APPROVED: ['TERMINATED'], ACTIVE: ['TERMINATED'], EXPIRING: ['TERMINATED'], EXPIRED: ['TERMINATED'], RENEWAL_PENDING: ['TERMINATED'] },
  archive: { TERMINATED: ['ARCHIVED'], EXPIRED: ['ARCHIVED'] },
}

const ACTION_CAPABILITY: Record<AgreementAction, Capability> = {
  submit: 'franchise.agreement.edit',
  approve: 'franchise.agreement.approve',
  activate: 'franchise.agreement.approve',
  renew: 'franchise.agreement.renew',
  terminate: 'franchise.agreement.terminate',
  archive: 'franchise.agreement.edit',
}

export interface AgreementInput {
  agreementNumber: string
  title: string
  agreementType: string
  effectiveDate: string
  expirationDate?: string | null
  renewalDate?: string | null
}

export function parseAgreementDate(value: string | null | undefined): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : date
}

export function validateAgreementInput(input: AgreementInput): { ok: boolean; error?: string; dates?: { effectiveDate: Date; expirationDate: Date | null; renewalDate: Date | null } } {
  const agreementNumber = input.agreementNumber.trim()
  const title = input.title.trim()
  const agreementType = input.agreementType.trim()
  if (agreementNumber.length < 2 || agreementNumber.length > 80) return { ok: false, error: 'Agreement number must be between 2 and 80 characters.' }
  if (title.length < 2 || title.length > 160) return { ok: false, error: 'Title must be between 2 and 160 characters.' }
  if (agreementType.length < 2 || agreementType.length > 80) return { ok: false, error: 'Agreement type must be between 2 and 80 characters.' }

  const effectiveDate = parseAgreementDate(input.effectiveDate)
  const expirationDate = input.expirationDate ? parseAgreementDate(input.expirationDate) : null
  const renewalDate = input.renewalDate ? parseAgreementDate(input.renewalDate) : null
  if (!effectiveDate) return { ok: false, error: 'Choose a valid effective date.' }
  if (input.expirationDate && !expirationDate) return { ok: false, error: 'Choose a valid expiration date.' }
  if (input.renewalDate && !renewalDate) return { ok: false, error: 'Choose a valid renewal date.' }
  if (expirationDate && expirationDate <= effectiveDate) return { ok: false, error: 'Expiration must be after the effective date.' }
  if (renewalDate && renewalDate < effectiveDate) return { ok: false, error: 'Renewal date cannot be before the effective date.' }
  if (renewalDate && expirationDate && renewalDate > expirationDate) return { ok: false, error: 'Renewal date cannot be after expiration.' }
  return { ok: true, dates: { effectiveDate, expirationDate, renewalDate } }
}

export function agreementTransition(
  context: OrgContext,
  businessId: string,
  status: AgreementStatus,
  action: AgreementAction,
): { allowed: true; status: AgreementStatus } | { allowed: false; error: string } {
  if (!context.locationBusinessIds.includes(businessId)) return { allowed: false, error: 'That location is outside your assigned scope.' }
  if (!can(context.role, ACTION_CAPABILITY[action])) return { allowed: false, error: 'Your role cannot perform this agreement action.' }
  const next = TRANSITIONS[action][status]?.[0]
  if (!next) return { allowed: false, error: `This agreement cannot be ${action} from ${status.toLowerCase().replaceAll('_', ' ')}.` }
  return { allowed: true, status: next }
}

export function canAccessAgreementDocument(
  context: OrgContext,
  agreement: { organizationId: string; businessId: string },
): boolean {
  return agreement.organizationId === context.organizationId &&
    context.locationBusinessIds.includes(agreement.businessId) &&
    can(context.role, 'franchise.agreement.document.download')
}

export function agreementStatusAt(status: AgreementStatus, expirationDate: Date | null, now = new Date()): AgreementStatus {
  if (status !== 'ACTIVE' && status !== 'EXPIRING' && status !== 'EXPIRED') return status
  if (!expirationDate) return status === 'EXPIRED' ? 'EXPIRED' : 'ACTIVE'
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  if (expirationDate.getTime() < todayUtc) return 'EXPIRED'
  const daysRemaining = Math.ceil((expirationDate.getTime() - todayUtc) / 86_400_000)
  return daysRemaining <= 90 ? 'EXPIRING' : 'ACTIVE'
}
