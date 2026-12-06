import { afterEach, describe, expect, it, vi } from 'vitest'

import { paymentProvider } from '../src/commerce/payments'
import { parsePaymongoEvent } from '../src/commerce/paymentWebhook'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('PayMongo checkout', () => {
  it('uses the v2 checkout session endpoint and Basic auth', async () => {
    vi.stubEnv('PAYMENTS_MODE', 'live')
    vi.stubEnv('PAYMONGO_SECRET_KEY', 'sk_test_123')
    const fetchMock = vi.fn(async () =>
      Response.json({
        data: { id: 'cs_1', attributes: { checkout_url: 'https://paymongo.test/cs_1' } },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const provider = paymentProvider('paymongo', 'https://shop.example')
    const session = await provider.createCheckout({
      orderNumber: 'TDH-1',
      totalCentavos: 125000,
      description: 'dionola order',
    })

    expect(session).toEqual({
      reference: 'cs_1',
      url: 'https://paymongo.test/cs_1',
      mode: 'live',
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.paymongo.com/v2/checkout_sessions')
    expect((init.headers as Record<string, string>).Authorization).toMatch(/^Basic /)
    const body = JSON.parse(String(init.body)) as {
      data: { attributes: { line_items: Array<{ amount: number }>; reference_number: string } }
    }
    expect(body.data.attributes.reference_number).toBe('TDH-1')
    expect(body.data.attributes.line_items[0].amount).toBe(125000)
  })
})

describe('PayMongo webhooks', () => {
  it('parses the v2 checkout_session.payment.paid shape', () => {
    const parsed = parsePaymongoEvent({
      data: {
        type: 'checkout_session.payment.paid',
        data: {
          id: 'cs_1',
          attributes: {
            reference_number: 'TDH-1',
            payment_intent: { id: 'pi_1' },
            payments: [{ id: 'pay_1', attributes: { status: 'paid' } }],
          },
        },
      },
    })

    expect(parsed.eventType).toBe('checkout_session.payment.paid')
    expect(parsed.eventId).toBe('checkout_session.payment.paid:pay_1')
    expect(parsed.orderNumber).toBe('TDH-1')
    expect(parsed.paymentReference).toBe('pay_1')
  })

  it('parses the older v1 envelope', () => {
    const parsed = parsePaymongoEvent({
      data: {
        id: 'evt_1',
        attributes: {
          type: 'checkout_session.payment.paid',
          data: {
            id: 'cs_2',
            attributes: {
              reference_number: 'TDH-2',
              metadata: { order_number: 'TDH-2' },
            },
          },
        },
      },
    })

    expect(parsed.eventId).toBe('evt_1')
    expect(parsed.orderNumber).toBe('TDH-2')
    expect(parsed.paymentReference).toBe('cs_2')
  })

  it('returns an empty parse for an unknown payload', () => {
    const parsed = parsePaymongoEvent({})
    expect(parsed).toEqual({
      eventType: '',
      eventId: '',
      orderNumber: undefined,
      paymentReference: undefined,
    })
  })
})
