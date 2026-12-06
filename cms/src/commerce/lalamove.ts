import { createHmac, randomUUID } from 'node:crypto'

import type { ShippingAddress } from './shipping'

export type LalamoveQuotation = {
  quotationId: string
  feeCentavos: number
  currency: string
  pickupStopId?: string
  dropStopId?: string
}

export type LalamoveBooking = {
  orderId: string
  shareLink?: string
}

type Coordinates = { lat: string; lng: string }

const DEFAULT_BASE = 'https://rest.sandbox.lalamove.com'

export function lalamoveSignature(
  secret: string,
  timestamp: string,
  method: string,
  path: string,
  body: string,
): string {
  // Lalamove requires two CRLFs between the path and the body (an empty line).
  return createHmac('sha256', secret)
    .update(`${timestamp}\r\n${method}\r\n${path}\r\n\r\n${body}`)
    .digest('hex')
}

function config() {
  return {
    key: process.env.LALAMOVE_API_KEY ?? '',
    secret: process.env.LALAMOVE_API_SECRET ?? '',
    base: (process.env.LALAMOVE_BASE_URL || DEFAULT_BASE).replace(/\/$/, ''),
    market: process.env.LALAMOVE_MARKET || 'PH',
    serviceType: process.env.LALAMOVE_SERVICE_TYPE || 'MOTORCYCLE',
    storePhone: process.env.LALAMOVE_STORE_PHONE || '',
    storeName: process.env.STORE_NAME || 'dionola',
  }
}

export function storeCoordinates(): Coordinates {
  return {
    lat: process.env.STORE_LAT || '14.5547',
    lng: process.env.STORE_LNG || '121.0244',
  }
}

export function destinationCoordinates(address: ShippingAddress): Coordinates | null {
  const lat = address.lat || process.env.LALAMOVE_DESTINATION_LAT
  const lng = address.lng || process.env.LALAMOVE_DESTINATION_LNG
  return lat && lng ? { lat, lng } : null
}

export function isLalamoveConfigured(): boolean {
  const { key, secret } = config()
  return Boolean(key && secret)
}

export function isLalamoveReadyForBooking(address: ShippingAddress): boolean {
  const { storePhone } = config()
  return isLalamoveConfigured() && Boolean(destinationCoordinates(address)) && Boolean(storePhone)
}

function addressLine(address: ShippingAddress): string {
  return [address.street, address.barangay, address.city, address.province, address.region]
    .filter(Boolean)
    .join(', ')
}

async function request(
  method: 'GET' | 'POST',
  path: string,
  body: string,
): Promise<Record<string, unknown>> {
  const { key, secret, base, market } = config()
  if (!key || !secret) throw new Error('Lalamove credentials are not configured')
  const timestamp = Date.now().toString()
  const signature = lalamoveSignature(secret, timestamp, method, path, body)
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      Authorization: `hmac ${key}:${timestamp}:${signature}`,
      Market: market,
      'Request-ID': randomUUID(),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: method === 'POST' ? body : undefined,
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Lalamove ${path} failed (${response.status}): ${detail.slice(0, 200)}`)
  }
  const payload = (await response.json()) as Record<string, unknown>
  return payload
}

export async function requestQuotation(address: ShippingAddress): Promise<LalamoveQuotation> {
  const destination = destinationCoordinates(address)
  if (!destination) throw new Error('Lalamove needs destination coordinates')
  const { serviceType } = config()
  const body = JSON.stringify({
    data: {
      serviceType,
      language: 'en_PH',
      stops: [
        { coordinates: storeCoordinates(), address: process.env.STORE_ADDRESS || 'Makati, Metro Manila' },
        { coordinates: destination, address: addressLine(address) },
      ],
    },
  })
  const payload = await request('POST', '/v3/quotations', body)
  const data = (payload.data ?? {}) as {
    quotationId?: string
    stops?: Array<{ stopId?: string }>
    priceBreakdown?: { total?: string; totalExcludePriorityFee?: string; currency?: string }
  }
  const total = Number(data.priceBreakdown?.total ?? data.priceBreakdown?.totalExcludePriorityFee)
  if (!data.quotationId || !Number.isFinite(total)) {
    throw new Error('Lalamove returned no quotation id or total')
  }
  return {
    quotationId: data.quotationId,
    feeCentavos: Math.round(total * 100),
    currency: data.priceBreakdown?.currency || 'PHP',
    pickupStopId: data.stops?.[0]?.stopId,
    dropStopId: data.stops?.[1]?.stopId,
  }
}

export async function placeOrder(
  address: ShippingAddress,
  quotation: LalamoveQuotation,
): Promise<LalamoveBooking> {
  const { storeName, storePhone } = config()
  if (!storePhone) throw new Error('LALAMOVE_STORE_PHONE is required to book')
  if (!quotation.pickupStopId || !quotation.dropStopId) {
    throw new Error('Lalamove quotation is missing stop ids')
  }
  const body = JSON.stringify({
    data: {
      quotationId: quotation.quotationId,
      sender: {
        stopId: quotation.pickupStopId,
        name: storeName,
        phone: storePhone,
      },
      recipients: [
        {
          stopId: quotation.dropStopId,
          name: address.recipient,
          phone: address.phone,
          remarks: address.landmark || '',
        },
      ],
      metadata: { store: storeName },
    },
  })
  const payload = await request('POST', '/v3/orders', body)
  const data = (payload.data ?? {}) as { orderId?: string; shareLink?: string }
  if (!data.orderId) throw new Error('Lalamove returned no order id')
  return { orderId: data.orderId, shareLink: data.shareLink }
}
