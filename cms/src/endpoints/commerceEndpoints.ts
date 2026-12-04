import type { PayloadRequest } from 'payload'

import {
  authorizeOrder,
  cancelOrder,
  CheckoutError,
  createOrder,
  mockPayOrder,
} from '../commerce/checkout'
import { currentCustomerId } from './cartHelpers'
import { handleLalamoveWebhook } from '../commerce/deliveryWebhook'
import { handlePaymongoWebhook } from '../commerce/paymentWebhook'
import { createReceipt } from '../commerce/receipt'
import { reorder } from '../commerce/reorder'
import { releaseExpiredReservations } from '../commerce/reservations'
import { quoteShipping } from '../commerce/shipping'

function errorResponse(error: unknown): Response {
  if (error instanceof CheckoutError) {
    return Response.json({ error: error.message }, { status: error.status })
  }
  const message = error instanceof Error ? error.message : 'Checkout failed'
  return Response.json({ error: message }, { status: 500 })
}

export async function checkoutEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const body = (await req.json?.()) as Parameters<typeof createOrder>[2] | undefined
    const result = await createOrder(req.payload, req, body ?? {})
    return Response.json(result, { status: 201 })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function getOrderEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const orderNumber = String(req.routeParams?.orderNumber ?? '')
    const token = req.searchParams?.get('token') ?? null
    const order = await authorizeOrder(req.payload, req, orderNumber, token)
    return Response.json({ order })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function mockPayEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const orderNumber = String(req.routeParams?.orderNumber ?? '')
    const body = (await req.json?.()) as { token?: string } | undefined
    const token = body?.token ?? req.searchParams?.get('token') ?? null
    const order = await mockPayOrder(req.payload, req, orderNumber, token)
    return Response.json({ order })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function releaseReservationsEndpoint(req: PayloadRequest): Promise<Response> {
  const secret = process.env.JOBS_SECRET
  if (!secret || req.headers.get('x-jobs-secret') !== secret) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const released = await releaseExpiredReservations(req.payload)
  return Response.json({ released })
}

export async function cancelOrderEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const orderNumber = String(req.routeParams?.orderNumber ?? '')
    const body = (await req.json?.()) as { token?: string } | undefined
    const token = body?.token ?? req.searchParams?.get('token') ?? null
    const order = await cancelOrder(req.payload, req, orderNumber, token)
    return Response.json({ order })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function myOrdersEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const customerId = await currentCustomerId(req)
    if (!customerId) return Response.json({ error: 'Sign in required' }, { status: 401 })
    const result = await req.payload.find({
      collection: 'orders',
      where: { customer: { equals: customerId } },
      sort: '-createdAt',
      limit: 50,
      depth: 1,
      overrideAccess: true,
    })
    return Response.json({ orders: result.docs })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function reorderEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const orderNumber = String(req.routeParams?.orderNumber ?? '')
    const body = (await req.json?.()) as { token?: string } | undefined
    const token = body?.token ?? req.searchParams?.get('token') ?? null
    return Response.json(await reorder(req.payload, req, orderNumber, token))
  } catch (error) {
    return errorResponse(error)
  }
}

export async function receiptEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const orderNumber = String(req.routeParams?.orderNumber ?? '')
    const token = req.searchParams?.get('token') ?? null
    const order = await authorizeOrder(req.payload, req, orderNumber, token)
    const pdf = await createReceipt(order as never)
    return new Response(pdf as BodyInit, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${orderNumber}.pdf"`,
      },
    })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function paymongoWebhookEndpoint(req: PayloadRequest): Promise<Response> {
  const raw = await req.text?.()
  const result = await handlePaymongoWebhook(req.payload, req, req.headers, raw ?? '')
  if (!result.ok) return Response.json(result, { status: 401 })
  return Response.json(result)
}

export async function lalamoveWebhookEndpoint(req: PayloadRequest): Promise<Response> {
  const body = (await req.json?.()) as
    | { eventId?: string; bookingId?: string; status?: string }
    | undefined
  const result = await handleLalamoveWebhook(req.payload, req.headers, body ?? {})
  if (!result.ok) return Response.json(result, { status: 401 })
  return Response.json(result)
}

export async function shippingQuoteEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const body = (await req.json?.()) as { subtotalCentavos?: number } | undefined
    const subtotal = Math.max(0, Number(body?.subtotalCentavos ?? 0))
    const settings = (await req.payload.findGlobal({
      slug: 'settings',
      depth: 0,
      overrideAccess: true,
    })) as unknown as { flatRateCentavos: number; freeShippingThresholdCentavos?: number | null }
    return Response.json(await quoteShipping(subtotal, settings))
  } catch (error) {
    return errorResponse(error)
  }
}
