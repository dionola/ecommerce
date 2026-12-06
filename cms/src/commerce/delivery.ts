import {
  isLalamoveReadyForBooking,
  placeOrder,
  requestQuotation,
  type LalamoveQuotation,
} from './lalamove'
import type { ShippingAddress } from './shipping'

export type DeliveryBooking = {
  provider: 'flat-rate' | 'lalamove'
  bookingId: string
  trackingNumber: string
  shareLink?: string
  feeCentavos?: number
  fallback?: boolean
}

type OrderForDelivery = {
  orderNumber: string
  shippingAddress: ShippingAddress
  totalCentavos: number
}

function mockBooking(order: OrderForDelivery, fallback = false): DeliveryBooking {
  return {
    provider: 'flat-rate',
    bookingId: `mock-booking-${order.orderNumber}`,
    trackingNumber: `TDH-${order.orderNumber.replace(/-/g, '').slice(-8)}`,
    fallback,
  }
}

function liveBooking(quotation: LalamoveQuotation, orderId: string, shareLink?: string): DeliveryBooking {
  return {
    provider: 'lalamove',
    bookingId: orderId,
    trackingNumber: orderId.slice(-10).toUpperCase(),
    shareLink,
    feeCentavos: quotation.feeCentavos,
    fallback: false,
  }
}

export async function bookDelivery(order: OrderForDelivery): Promise<DeliveryBooking> {
  if (!isLalamoveReadyForBooking(order.shippingAddress)) return mockBooking(order)
  try {
    const quotation = await requestQuotation(order.shippingAddress)
    const booking = await placeOrder(order.shippingAddress, quotation)
    return liveBooking(quotation, booking.orderId)
  } catch (error) {
    console.error('[lalamove] booking failed; using the flat-rate fallback', error)
    return mockBooking(order, true)
  }
}
