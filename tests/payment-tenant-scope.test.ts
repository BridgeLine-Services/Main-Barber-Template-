import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

function source(path: string): string {
  return readFileSync(path, 'utf8')
}

const routes = [
  'src/app/api/dashboard/payments/route.ts',
  'src/app/api/dashboard/payments/[id]/refund/route.ts',
  'src/app/api/dashboard/payments/summary/route.ts',
  'src/app/api/dashboard/payments/reconciliation/route.ts',
  'src/app/api/dashboard/payments/fee/route.ts',
  'src/app/api/dashboard/payments/intent/route.ts',
]

test('business-scoped payment endpoints fail closed when the session has no business', () => {
  for (const path of routes) {
    const code = source(path)
    assert.match(code, /if \(!businessId\) return NextResponse\.json\(\{ error: 'Business access required' \}, \{ status: 403 \}\)/, path)
  }
})

test('checkout and receipt operations also require a session-derived business', () => {
  assert.match(source('src/app/api/dashboard/payments/checkout/[appointmentId]/route.ts'), /if \(!businessId\) return \{ ok: false/)
  const receipt = source('src/app/api/dashboard/payments/[id]/receipt/route.ts')
  assert.match(receipt, /if \(!user\.businessId\) return NextResponse\.json\(\{ error: 'Business access required'/)
  assert.match(receipt, /if \(!businessId\) return NextResponse\.json\(\{ error: 'Business access required'/)
  assert.equal((receipt.match(/user\.role === 'CUSTOMER'.*Staff access required/g) ?? []).length, 2)
})

test('payment settings reject users without a scoped business in both methods', () => {
  const code = source('src/app/api/dashboard/payments/settings/route.ts')
  assert.equal((code.match(/if \(!session\.user\.businessId\) return NextResponse\.json\(\{ error: 'Business access required'/g) ?? []).length, 2)
  assert.match(code, /where: \{ businessId: session\.user\.businessId \}/)
})
