export type PaymentMethod = 'paymongo' | 'stripe' | 'cod'

export type CheckoutIntent = {
  orderNumber: string
  totalCentavos: number
  description: string
}

export type CheckoutSession = {
  reference: string
  url: string | null
  mode: 'mock' | 'live'
}

export interface PaymentProvider {
  readonly id: PaymentMethod
  createCheckout(intent: CheckoutIntent): Promise<CheckoutSession>
  refund(reference: string, amountCentavos: number, reason: string): Promise<{ reference: string }>
}

class MockProvider implements PaymentProvider {
  constructor(
    readonly id: PaymentMethod,
    private readonly baseUrl: string,
  ) {}

  async createCheckout(intent: CheckoutIntent): Promise<CheckoutSession> {
    return {
      reference: `mock_${this.id}_${intent.orderNumber}`,
      url: `${this.baseUrl}/checkout/return?order=${encodeURIComponent(intent.orderNumber)}`,
      mode: 'mock',
    }
  }

  async refund(reference: string, amountCentavos: number) {
    return { reference: `mock_refund_${reference}_${amountCentavos}` }
  }
}

class CodProvider implements PaymentProvider {
  readonly id = 'cod' as const

  async createCheckout(): Promise<CheckoutSession> {
    return { reference: 'cod', url: null, mode: 'mock' }
  }

  async refund(reference: string) {
    return { reference: `cod_refund_${reference}` }
  }
}

export function paymentProvider(method: PaymentMethod, clientUrl: string): PaymentProvider {
  if (method === 'cod') return new CodProvider()
  if (process.env.PAYMENTS_MODE === 'live') {
    throw new Error(`${method} live payments are not configured yet`)
  }
  return new MockProvider(method, clientUrl)
}
