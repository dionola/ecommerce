import type { Payload, PayloadRequest } from 'payload'

import { cartCookie } from '../lib/cartCookie'
import { quoteShipping } from '../commerce/shipping'
import {
  CartDoc,
  CartItem,
  cartItems,
  cartSubtotal,
  ensureAgentCart,
  findVariant,
  mergeItem,
  updateCart,
} from './cartHelpers'
import { requireAgent, type AgentIdentity } from './agentAuth'

type Variant = {
  id?: string
  name?: string
  sku?: string
  priceCentavos?: number
  stock?: number
  isDefault?: boolean
}

type ProductDoc = {
  id: number
  title?: string
  slug?: string
  description?: string
  priceCentavos?: number
  inStock?: boolean
  variants?: Variant[]
}

type AgentCart = { customerId: number | null; guestToken: string }

function identityOrResponse(req: PayloadRequest): AgentIdentity | Response {
  return requireAgent(req)
}

function isResponse(value: AgentIdentity | Response): value is Response {
  return value instanceof Response
}

function json(error: unknown, status = 400): Response {
  return Response.json(
    { error: error instanceof Error ? error.message : 'Agent request failed' },
    { status },
  )
}

async function reservedQuantity(
  payload: Payload,
  productId: number,
  variantId: string,
): Promise<number> {
  const result = await payload.find({
    collection: 'stock-reservations',
    where: {
      product: { equals: productId },
      variantId: { equals: variantId },
      status: { equals: 'active' },
      expiresAt: { greater_than: new Date().toISOString() },
    } as never,
    limit: 1000,
    depth: 0,
    overrideAccess: true,
  })
  return result.docs.reduce(
    (sum, doc) => sum + Number((doc as { quantity?: number }).quantity ?? 0),
    0,
  )
}

async function variantView(payload: Payload, product: ProductDoc, variant: Variant) {
  const reserved = await reservedQuantity(payload, product.id, String(variant.id))
  const onHand = Math.max(0, Number(variant.stock ?? 0))
  return {
    id: String(variant.id),
    name: variant.name ?? 'Default',
    sku: variant.sku ?? null,
    priceCentavos: Number(variant.priceCentavos ?? 0),
    onHand,
    reserved,
    available: Math.max(0, onHand - reserved),
  }
}

export async function agentProductEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const slug = String(req.routeParams?.slug ?? '')
    if (!slug) return json('slug is required')
    const result = await req.payload.find({
      collection: 'products',
      where: { slug: { equals: slug }, status: { equals: 'published' } },
      limit: 1,
      depth: 1,
      overrideAccess: true,
    })
    const product = result.docs[0] as unknown as ProductDoc | undefined
    if (!product) return json('Product not found', 404)
    const variants = await Promise.all(
      (product.variants ?? []).map((variant) => variantView(req.payload, product, variant)),
    )
    return Response.json({
      product: {
        id: product.id,
        title: product.title,
        slug: product.slug,
        description: product.description,
        priceCentavos: product.priceCentavos,
        inStock: product.inStock,
        variants,
      },
    })
  } catch (error) {
    return json(error, 500)
  }
}

export async function agentStockEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const body = (await req.json?.()) as
      | { productId?: number; variantId?: string; quantity?: number }
      | undefined
    if (!body?.productId) return json('productId is required')
    const { product, variant } = await findVariant(req.payload, body.productId, body.variantId)
    const view = await variantView(req.payload, product as ProductDoc, variant)
    const requested = Math.max(1, Number(body.quantity ?? 1))
    return Response.json({
      productId: product.id,
      variantId: String(variant.id),
      ...view,
      requested,
      enough: view.available >= requested,
    })
  } catch (error) {
    return json(error, 400)
  }
}

function cartView(cart: CartDoc) {
  const items = cartItems(cart)
  return {
    items: items.map((item: CartItem) => ({
      productId: typeof item.product === 'object' ? (item.product as { id: number }).id : item.product,
      variantId: item.variantId,
      variantName: item.variantName,
      quantity: item.quantity,
      unitPriceCentavos: item.unitPriceCentavos,
    })),
    count: items.reduce((sum, item) => sum + item.quantity, 0),
    subtotalCentavos: cartSubtotal(cart),
  }
}

async function ensureAgentCartFor(
  payload: Payload,
  identity: AgentIdentity,
): Promise<CartDoc> {
  const agentCart: AgentCart = {
    customerId: identity.customerId,
    guestToken: identity.guestToken,
  }
  return (await ensureAgentCart(payload, agentCart)).cart
}

export async function agentCartEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const identity = identityOrResponse(req)
    if (isResponse(identity)) return identity
    const cart = await ensureAgentCartFor(req.payload, identity)
    return Response.json(cartView(cart))
  } catch (error) {
    return json(error, 500)
  }
}

export async function agentCartItemEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const identity = identityOrResponse(req)
    if (isResponse(identity)) return identity
    const body = (await req.json?.()) as
      | { productId?: number; variantId?: string; quantity?: number }
      | undefined
    if (!body?.productId) return json('productId is required')
    const cart = await ensureAgentCartFor(req.payload, identity)
    const { product, variant } = await findVariant(req.payload, body.productId, body.variantId)
    const quantity = Math.min(10, Math.max(1, Number(body.quantity ?? 1)))
    const existing = cartItems(cart).filter((item) => item.variantId === String(variant.id))
    const requested = quantity + existing.reduce((sum, item) => sum + item.quantity, 0)
    const view = await variantView(req.payload, product as ProductDoc, variant)
    if (view.available < requested) throw new Error('Not enough stock')
    const updated = await updateCart(
      req.payload,
      cart,
      mergeItem(cartItems(cart), product, { ...variant, stock: view.available }, quantity),
    )
    return Response.json(cartView(updated))
  } catch (error) {
    return json(error, 400)
  }
}

export async function agentCheckoutLinkEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const identity = identityOrResponse(req)
    if (isResponse(identity)) return identity
    const cart = await ensureAgentCartFor(req.payload, identity)
    if (cartItems(cart).length === 0) return json('The cart is empty')
    const clientUrl = (process.env.CLIENT_URL || 'http://localhost:5174').replace(/\/$/, '')
    if (identity.customerId) {
      return Response.json({ url: `${clientUrl}/checkout` })
    }
    const serverUrl = (process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:3000').replace(
      /\/$/,
      '',
    )
    return Response.json({
      url: `${serverUrl}/api/store/agent/cart/redirect?token=${encodeURIComponent(identity.guestToken)}`,
    })
  } catch (error) {
    return json(error, 500)
  }
}

export async function agentCartRedirectEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const token = req.searchParams?.get('token') ?? ''
    if (!token) return json('Missing cart token')
    const result = await req.payload.find({
      collection: 'carts',
      where: { guestToken: { equals: token }, status: { equals: 'active' } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    if (!result.docs[0]) return json('Cart not found', 404)
    const clientUrl = (process.env.CLIENT_URL || 'http://localhost:5174').replace(/\/$/, '')
    return new Response(null, {
      status: 303,
      headers: {
        Location: `${clientUrl}/checkout`,
        'Set-Cookie': cartCookie(token),
      },
    })
  } catch (error) {
    return json(error, 500)
  }
}

export async function agentShippingQuoteEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const identity = identityOrResponse(req)
    if (isResponse(identity)) return identity
    const cart = await ensureAgentCartFor(req.payload, identity)
    const subtotal = cartSubtotal(cart)
    const settings = (await req.payload.findGlobal({
      slug: 'settings',
      depth: 0,
      overrideAccess: true,
    })) as unknown as {
      flatRateCentavos: number
      freeShippingThresholdCentavos?: number | null
    }
    const quote = await quoteShipping(subtotal, settings)
    return Response.json({ subtotalCentavos: subtotal, ...quote })
  } catch (error) {
    return json(error, 500)
  }
}

export async function agentOrderEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const identity = identityOrResponse(req)
    if (isResponse(identity)) return identity
    if (!identity.customerId) return json('Sign in required', 401)
    const orderNumber = String(req.routeParams?.orderNumber ?? '')
    const result = await req.payload.find({
      collection: 'orders',
      where: {
        orderNumber: { equals: orderNumber },
        customer: { equals: identity.customerId },
      },
      limit: 1,
      depth: 1,
      overrideAccess: true,
    })
    const order = result.docs[0] as unknown as Record<string, unknown> | undefined
    if (!order) return json('Order not found', 404)
    return Response.json({
      order: {
        orderNumber: order.orderNumber,
        status: order.status,
        trackingNumber: order.trackingNumber,
        totalCentavos: order.totalCentavos,
        createdAt: order.createdAt,
        items: Array.isArray(order.items)
          ? (order.items as Array<Record<string, unknown>>).map((item) => ({
              variantName: item.variantName,
              quantity: item.quantity,
              unitPriceCentavos: item.unitPriceCentavos,
            }))
          : [],
      },
    })
  } catch (error) {
    return json(error, 500)
  }
}

export async function agentHandoffEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const identity = identityOrResponse(req)
    if (isResponse(identity)) return identity
    const body = (await req.json?.()) as { reason?: string } | undefined
    const reason = (body?.reason || 'Requested by shopper').slice(0, 500)
    const existing = await req.payload.find({
      collection: 'conversations',
      where: {
        channel: { equals: identity.channel },
        externalUserId: { equals: identity.userId },
      },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const current = existing.docs[0] as unknown as { id: number } | undefined
    if (current) {
      await req.payload.update({
        collection: 'conversations',
        id: current.id,
        data: {
          status: 'handoff',
          handoffReason: reason,
          lastMessageAt: new Date().toISOString(),
        } as never,
        overrideAccess: true,
      })
    } else {
      await req.payload.create({
        collection: 'conversations',
        data: {
          channel: identity.channel,
          externalUserId: identity.userId,
          displayName: identity.userId,
          status: 'handoff',
          handoffReason: reason,
          messages: [],
          lastMessageAt: new Date().toISOString(),
        } as never,
        overrideAccess: true,
      })
    }
    return Response.json({ ok: true, handoff: true, reason })
  } catch (error) {
    return json(error, 500)
  }
}
