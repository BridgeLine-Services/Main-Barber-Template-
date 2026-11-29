import type { Metadata } from 'next'
import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { MembershipsClient } from './MembershipsClient'

export const metadata: Metadata = {
  title: 'Memberships | Shop Dashboard',
  description: 'Manage membership plans, members, and renewal settings for your shop.',
}

export default async function MembershipsPage() {
  const session = await getServerSession(authOptions)
  if (!session?.user) redirect('/login')

  if (!session.user.businessId || !['OWNER', 'BUSINESS_ADMIN'].includes(session.user.role ?? '')) {
    redirect('/dashboard')
  }

  return <MembershipsClient />
}
