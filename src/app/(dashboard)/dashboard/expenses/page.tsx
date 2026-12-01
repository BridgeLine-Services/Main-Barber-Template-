import type { Metadata } from 'next'
import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { ExpensesClient } from './ExpensesClient'

export const metadata: Metadata = {
  title: 'Expenses | Dashboard',
  description: 'Optional operating expense tracking for your business.',
}

export default async function ExpensesPage() {
  const session = await getServerSession(authOptions)
  if (!session?.user) redirect('/login')
  if (session.user.role !== 'OWNER' || !session.user.businessId) redirect('/dashboard')
  return <ExpensesClient />
}
