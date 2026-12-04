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
import { handlePaymongoWebhook, handleStripeWebhook } from '../commerce/paymentWebhook'
import { ragSearch, searchProducts } from '../search/search'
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

export async function searchEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const params = req.searchParams
    const q = params?.get('q') ?? ''
    if (!q.trim()) return Response.json({ docs: [], totalDocs: 0 })
    const page = Math.max(1, Number(params?.get('page') ?? 1))
    const limit = Math.min(50, Math.max(1, Number(params?.get('limit') ?? 20)))
    const result = await searchProducts(req.payload, {
      q,
      category: params?.get('category') ?? undefined,
      minPriceCentavos: params?.get('minPriceCentavos')
        ? Number(params.get('minPriceCentavos'))
        : undefined,
      maxPriceCentavos: params?.get('maxPriceCentavos')
        ? Number(params.get('maxPriceCentavos'))
        : undefined,
      inStock: params?.get('inStock') === 'true',
      page,
      limit,
      mode: params?.get('mode') === 'fts' ? 'fts' : 'hybrid',
    })
    const start = (page - 1) * limit
    return Response.json({
      docs: result.docs.slice(start, start + limit),
      totalDocs: result.totalDocs,
      page,
      limit,
      hasNextPage: start + limit < result.totalDocs,
    })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function sitemapEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const base = (process.env.CLIENT_URL || 'http://localhost:5174').replace(/\/$/, '')
    const [products, pages] = await Promise.all([
      req.payload.find({
        collection: 'products',
        where: { status: { equals: 'published' } },
        limit: 1000,
        depth: 0,
        overrideAccess: true,
      }),
      req.payload.find({
        collection: 'pages',
        where: { published: { equals: true } },
        limit: 500,
        depth: 0,
        overrideAccess: true,
      }),
    ])
    const urls = [
      `<url><loc>${base}/</loc><changefreq>weekly</changefreq></url>`,
      ...products.docs.map(
        (doc) =>
          `<url><loc>${base}/product/${encodeURIComponent(String((doc as { slug?: string }).slug ?? doc.id))}</loc><changefreq>weekly</changefreq></url>`,
      ),
      ...pages.docs.map(
        (doc) =>
          `<url><loc>${base}/${encodeURIComponent(String((doc as { slug?: string }).slug ?? doc.id))}</loc></url>`,
      ),
    ]
    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`,
      { headers: { 'Content-Type': 'application/xml' } },
    )
  } catch (error) {
    return errorResponse(error)
  }
}

export async function ragEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const body = (await req.json?.()) as { query?: string; topK?: number } | undefined
    if (!body?.query?.trim()) return Response.json({ hits: [], confidence: 0 })
    const hits = await ragSearch(body.query, Math.min(8, Math.max(1, body.topK ?? 4)))
    return Response.json({
      hits,
      confidence: hits[0]?.score ?? 0,
      citation: hits[0] ? { title: hits[0].title, url: hits[0].url } : null,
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

export async function stripeWebhookEndpoint(req: PayloadRequest): Promise<Response> {
  const raw = (await req.text?.()) ?? ''
  const result = await handleStripeWebhook(req.payload, req, req.headers, raw)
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
