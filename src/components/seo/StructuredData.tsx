import React from 'react'
import { serializeJsonLd } from '@/lib/serialize-json-ld'

export interface StructuredDataProps {
  type?: 'LocalBusiness' | 'Service' | 'FAQPage' | 'BreadcrumbList' | 'WebSite'
  data: Record<string, unknown>
}

export function StructuredData({ data }: StructuredDataProps) {
  if (!data) return null

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  )
}

export default StructuredData
