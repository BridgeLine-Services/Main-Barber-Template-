import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireOwner } from '@/lib/auth-helpers'
import { handleApiError } from '@/lib/api-errors'
import { prisma } from '@/lib/prisma'
import { buildDependencyUpdateProposal } from '@/lib/platform-reliability/dependency-proposals'
import { saveMaintenanceRecord } from '@/lib/platform-reliability/maintenance-history-store'

const requestSchema = z.object({
  snapshotId: z.string().min(1).max(100),
  packageName: z.string().min(1).max(160),
}).strict()

const plannedUpdateSchema = z.object({
  name: z.string().min(1).max(160),
  installed: z.string().min(1).max(80),
  latest: z.string().min(1).max(80),
  kind: z.enum(['security', 'major', 'minor', 'patch', 'unknown']),
  breaking: z.boolean(),
  runtime: z.boolean(),
  reason: z.string().min(1).max(1000),
  tests: z.array(z.string().min(1).max(180)).max(30),
}).strict()

const updatePlanSchema = z.object({
  requiresApproval: z.literal(true),
  autoDeploy: z.literal(false),
  rollback: z.string().min(1).max(5000),
  batch: z.array(plannedUpdateSchema).max(200),
  deferred: z.array(plannedUpdateSchema).max(200),
}).passthrough()

export async function POST(request: Request) {
  try {
    const auth = await requireOwner()
    if (!auth.success) return auth.response
    const businessId = auth.user.businessId
    if (!businessId) return NextResponse.json({ error: 'Business access required' }, { status: 403 })

    const parsed = requestSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return NextResponse.json({ error: 'Choose a package from a saved report.' }, { status: 400 })

    const report = await prisma.maintenanceReportSnapshot.findUnique({
      where: { id: parsed.data.snapshotId },
      select: { id: true, reportKey: true, generatedAt: true, snapshot: true },
    })
    if (!report) return NextResponse.json({ error: 'That saved report could not be found.' }, { status: 404 })

    const snapshot = z.object({ updates: updatePlanSchema }).passthrough().safeParse(report.snapshot)
    if (!snapshot.success) return NextResponse.json({ error: 'This report does not contain a verified update plan.' }, { status: 409 })
    const update = [...snapshot.data.updates.batch, ...snapshot.data.updates.deferred]
      .find((candidate) => candidate.name === parsed.data.packageName)
    if (!update) return NextResponse.json({ error: 'That package is not a recommendation in this report.' }, { status: 400 })

    const record = buildDependencyUpdateProposal({
      reportKey: report.reportKey,
      reportGeneratedAt: report.generatedAt.toISOString(),
      update,
      requestedBy: auth.user.id,
      rollback: snapshot.data.updates.rollback,
    })
    const saved = await prisma.$transaction(async (tx) => {
      const existing = await tx.maintenanceAction.findFirst({
        where: { businessId, actionKey: record.actionKey },
        select: { id: true },
      })
      if (existing) return { id: existing.id, created: false }
      const created = await saveMaintenanceRecord(businessId, record, tx)
      return { id: created.id, created: true }
    }, { isolationLevel: 'Serializable' })

    return NextResponse.json({
      success: true,
      actionId: saved.id,
      created: saved.created,
      message: saved.created
        ? 'The proposal is ready for independent review. It has not been applied, merged, or deployed.'
        : 'This report already has a review record for that package.',
    }, { status: saved.created ? 201 : 200 })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2034') {
      return NextResponse.json({ error: 'A review record was created at the same time. Refresh the page before trying again.' }, { status: 409 })
    }
    return handleApiError(error, 'POST /api/dashboard/reliability/proposals')
  }
}
