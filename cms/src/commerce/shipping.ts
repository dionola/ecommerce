import { isLalamoveConfigured, requestQuotation } from './lalamove'

export type ShippingAddress = {
  recipient: string
  phone: string
  region: string
  province: string
  city: string
  barangay: string
  street: string
  postalCode?: string
  landmark?: string
  lat?: string
  lng?: string
}

export type ShippingQuote = {
  provider: 'flat-rate' | 'lalamove'
  feeCentavos: number
  eta: string
  fallback: boolean
}

export type StoreShippingSettings = {
  flatRateCentavos: number
  freeShippingThresholdCentavos?: number | null
}

export function flatRateQuote(
  subtotalCentavos: number,
  settings: StoreShippingSettings,
): ShippingQuote {
  const threshold = settings.freeShippingThresholdCentavos ?? 0
  const free = threshold > 0 && subtotalCentavos >= threshold
  return {
    provider: 'flat-rate',
    feeCentavos: free ? 0 : settings.flatRateCentavos,
    eta: free ? 'Free delivery' : '2–5 working days',
    fallback: true,
  }
}

export async function quoteShipping(
  subtotalCentavos: number,
  settings: StoreShippingSettings,
  address?: ShippingAddress,
): Promise<ShippingQuote> {
  const fallback = flatRateQuote(subtotalCentavos, settings)
  if (!isLalamoveConfigured() || !address) return fallback
  try {
    const quotation = await requestQuotation(address)
    return {
      provider: 'lalamove',
      feeCentavos: quotation.feeCentavos,
      eta: 'Same-day via Lalamove',
      fallback: false,
    }
  } catch (error) {
    console.error('[lalamove] quote failed; using the flat rate', error)
    return fallback
  }
}
