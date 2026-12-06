import { createHmac } from 'crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { bookDelivery } from '../src/commerce/delivery'
import {
  lalamoveSignature,
  placeOrder,
  requestQuotation,
} from '../src/commerce/lalamove'
import { quoteShipping, type ShippingAddress } from '../src/commerce/shipping'

const address: ShippingAddress = {
  recipient: 'Maria Santos',
  phone: '+639171234567',
  region: 'Metro Manila',
  province: 'Metro Manila',
  city: 'Makati',
  barangay: 'Poblacion',
  street: '1 Ayala Avenue',
  landmark: 'Lobby',
  lat: '14.5547',
  lng: '121.0244',
}

function useSandboxEnv() {
  vi.stubEnv('LALAMOVE_API_KEY', 'pk_test_key')
  vi.stubEnv('LALAMOVE_API_SECRET', 'sk_test_secret')
  vi.stubEnv('LALAMOVE_STORE_PHONE', '+639000000000')
  vi.stubEnv('LALAMOVE_MARKET', 'PH')
  vi.stubEnv('STORE_NAME', 'dionola')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('Lalamove v3', () => {
  it('signs timestamp, method, path and body with two CRLFs', () => {
    const body = JSON.stringify({ data: { serviceType: 'MOTORCYCLE' } })
    const expected = createHmac('sha256', 'sk_test_secret')
      .update(`1545880607433\r\nPOST\r\n/v3/quotations\r\n\r\n${body}`)
      .digest('hex')

    expect(lalamoveSignature('sk_test_secret', '1545880607433', 'POST', '/v3/quotations', body)).toBe(
      expected,
    )
  })

  it('requests a quotation with Market and Request-ID headers', async () => {
    useSandboxEnv()
    const fetchMock = vi.fn(async () =>
      Response.json({
        data: {
          quotationId: 'q-1',
          stops: [{ stopId: 'pickup-1' }, { stopId: 'drop-1' }],
          priceBreakdown: { total: '150.50', currency: 'PHP' },
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const quotation = await requestQuotation(address)

    expect(quotation).toMatchObject({
      quotationId: 'q-1',
      feeCentavos: 15050,
      currency: 'PHP',
      pickupStopId: 'pickup-1',
      dropStopId: 'drop-1',
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://rest.sandbox.lalamove.com/v3/quotations')
    const headers = init.headers as Record<string, string>
    expect(headers.Market).toBe('PH')
    expect(headers['Request-ID']).toBeTruthy()
    expect(headers.Authorization).toMatch(/^hmac pk_test_key:\d+:[0-9a-f]{64}$/)
    const body = JSON.parse(String(init.body)) as {
      data: { stops: Array<{ coordinates: { lat: string } }> }
    }
    expect(body.data.stops).toHaveLength(2)
    expect(body.data.stops[0].coordinates.lat).toBeTruthy()
  })

})

describe('Lalamove booking and fallbacks', () => {
  it('places an order from a quotation with stop ids and the recipient contact', async () => {
    useSandboxEnv()
    const fetchMock = vi.fn(async () =>
      Response.json({ data: { orderId: 'order-123', shareLink: 'https://share.test/order-123' } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const booking = await placeOrder(address, {
      quotationId: 'q-1',
      feeCentavos: 15050,
      currency: 'PHP',
      pickupStopId: 'pickup-1',
      dropStopId: 'drop-1',
    })

    expect(booking).toEqual({
      orderId: 'order-123',
      shareLink: 'https://share.test/order-123',
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://rest.sandbox.lalamove.com/v3/orders')
    const body = JSON.parse(String(init.body)) as {
      data: {
        quotationId: string
        sender: { stopId: string; phone: string }
        recipients: Array<{ stopId: string; phone: string }>
      }
    }
    expect(body.data.quotationId).toBe('q-1')
    expect(body.data.sender).toMatchObject({ stopId: 'pickup-1', phone: '+639000000000' })
    expect(body.data.recipients[0]).toMatchObject({
      stopId: 'drop-1',
      phone: '+639171234567',
    })
  })

  it('uses flat-rate fallbacks when credentials or coordinates are missing', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const withoutKeys = await bookDelivery({
      orderNumber: 'TDH-1',
      shippingAddress: address,
      totalCentavos: 10000,
    })
    expect(withoutKeys).toMatchObject({ provider: 'flat-rate', fallback: false })
    expect(fetchMock).not.toHaveBeenCalled()

    useSandboxEnv()
    const noCoordinates = await quoteShipping(
      10000,
      { flatRateCentavos: 12000 },
      { ...address, lat: undefined, lng: undefined },
    )
    expect(noCoordinates).toMatchObject({ provider: 'flat-rate', fallback: true })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('uses a Lalamove quote when keys and coordinates are present', async () => {
    useSandboxEnv()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          data: {
            quotationId: 'q-2',
            stops: [{ stopId: 'pickup-2' }, { stopId: 'drop-2' }],
            priceBreakdown: { total: '99.00', currency: 'PHP' },
          },
        }),
      ),
    )

    const quote = await quoteShipping(10000, { flatRateCentavos: 12000 }, address)

    expect(quote).toEqual({
      provider: 'lalamove',
      feeCentavos: 9900,
      eta: 'Same-day via Lalamove',
      fallback: false,
    })
  })
})
