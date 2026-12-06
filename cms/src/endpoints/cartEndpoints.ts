import type { Payload, PayloadRequest } from 'payload'

import { cartCookie, clearedCartCookie, readCartToken } from '../lib/cartCookie'
import {
  CartDoc,
  CartError,
  CartItem,
  cartItems,
  currentCustomerId,
  ensureCart,
  ensureStock,
  findVariant,
  mergeItem,
  serializeCart,
} from './cartHelpers'

function withCookies(data: unknown, cookies: string[], status = 200): Response {
  const headers = new Headers()
  for (const cookie of cookies) headers.append('Set-Cookie', cookie)
  return Response.json(data, { status, headers })
}

function errorResponse(error: unknown): Response {
  if (error instanceof CartError) {
    return Response.json({ error: error.message }, { status: error.status })
  }
  return Response.json({ error: 'Cart request failed' }, { status: 500 })
}

async function updateCart(payload: Payload, cart: CartDoc, items: CartItem[]): Promise<CartDoc> {
  return (await payload.update({
    collection: 'carts',
    id: cart.id,
    data: { items } as never,
    overrideAccess: true,
  })) as unknown as CartDoc
}

export async function getCartEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const { cart, cartToken } = await ensureCart(req.payload, req)
    const data = await serializeCart(req.payload, cart)
    return withCookies(data, cartToken ? [cartCookie(cartToken)] : [])
  } catch (error) {
    return errorResponse(error)
  }
}

export async function addCartItemEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const body = (await req.json?.()) as
      | { productId?: string | number; variantId?: string; quantity?: number }
      | undefined
    if (!body?.productId) throw new CartError('productId is required')

    const { cart, cartToken } = await ensureCart(req.payload, req)
    const { product, variant } = await findVariant(req.payload, body.productId, body.variantId)
    const quantity = Math.max(1, Number(body.quantity ?? 1))
    const updated = await updateCart(
      req.payload,
      cart,
      mergeItem(cartItems(cart), product, variant, quantity),
    )

    return withCookies(
      await serializeCart(req.payload, updated),
      cartToken ? [cartCookie(cartToken)] : [],
    )
  } catch (error) {
    return errorResponse(error)
  }
}

export async function updateCartItemEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const itemId = String(req.routeParams?.itemId ?? '')
    const body = (await req.json?.()) as { quantity?: number } | undefined
    const quantity = Number(body?.quantity ?? 0)

    const { cart } = await ensureCart(req.payload, req)
    const item = cartItems(cart).find((entry) => String(entry.id) === itemId)
    if (!item) throw new CartError('Cart item not found', 404)

    if (quantity <= 0) {
      const updated = await updateCart(
        req.payload,
        cart,
        cartItems(cart).filter((entry) => String(entry.id) !== itemId),
      )
      return withCookies(await serializeCart(req.payload, updated), [])
    }

    const productId =
      typeof item.product === 'object'
        ? (item.product as { id: number }).id
        : item.product
    const { variant } = await findVariant(req.payload, productId, item.variantId)
    ensureStock(variant, quantity)
    const updated = await updateCart(
      req.payload,
      cart,
      cartItems(cart).map((entry) =>
        String(entry.id) === itemId ? { ...entry, quantity } : entry,
      ),
    )
    return withCookies(await serializeCart(req.payload, updated), [])
  } catch (error) {
    return errorResponse(error)
  }
}

export async function removeCartItemEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const itemId = String(req.routeParams?.itemId ?? '')
    const { cart } = await ensureCart(req.payload, req)
    const updated = await updateCart(
      req.payload,
      cart,
      cartItems(cart).filter((entry) => String(entry.id) !== itemId),
    )
    return withCookies(await serializeCart(req.payload, updated), [])
  } catch (error) {
    return errorResponse(error)
  }
}

export async function clearCartEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const { cart } = await ensureCart(req.payload, req)
    const updated = await updateCart(req.payload, cart, [])
    return withCookies(await serializeCart(req.payload, updated), [])
  } catch (error) {
    return errorResponse(error)
  }
}

export async function mergeCartEndpoint(req: PayloadRequest): Promise<Response> {
  try {
    const customerId = await currentCustomerId(req)
    if (!customerId) throw new CartError('Sign in first', 401)
    const token = readCartToken(req)
    const { cart } = await ensureCart(req.payload, req)

    if (!token) return withCookies(await serializeCart(req.payload, cart), [])

    const guest = await req.payload.find({
      collection: 'carts',
      where: { guestToken: { equals: token }, status: { equals: 'active' } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const guestCart = guest.docs[0] as unknown as CartDoc | undefined
    if (!guestCart || guestCart.id === cart.id) {
      return withCookies(await serializeCart(req.payload, cart), [clearedCartCookie()])
    }

    let items = cartItems(cart)
    for (const item of cartItems(guestCart)) {
      const productId =
        typeof item.product === 'object'
          ? (item.product as { id: number }).id
          : item.product
      const variant = {
        id: item.variantId,
        name: item.variantName,
        priceCentavos: item.unitPriceCentavos,
        stock: 9999,
      }
      items = mergeItem(items, { id: productId }, variant, item.quantity)
    }

    await req.payload.update({
      collection: 'carts',
      id: guestCart.id,
      data: { status: 'converted', guestToken: null } as never,
      overrideAccess: true,
    })
    const updated = await updateCart(req.payload, cart, items)
    return withCookies(await serializeCart(req.payload, updated), [clearedCartCookie()])
  } catch (error) {
    return errorResponse(error)
  }
}
