type OrderLike = {
  orderNumber?: string
  guestEmail?: string | null
  totalCentavos?: number
  customer?: unknown
}

export type OrderEmail =
  | 'order_placed'
  | 'order_paid'
  | 'order_shipped'
  | 'order_delivered'
  | 'order_cancelled'
  | 'order_refunded'

/**
 * Local delivery: writes the message to the server log. Phase 2 later swaps this
 * for Resend/SES behind the same function.
 */
export async function notifyOrder(
  type: OrderEmail,
  order: OrderLike,
  to?: string | null,
): Promise<void> {
  const recipient =
    to ||
    order.guestEmail ||
    (typeof order.customer === 'object' && order.customer
      ? ((order.customer as { email?: string }).email ?? 'unknown')
      : 'unknown')
  console.info(`[email] ${type} -> ${recipient} (${order.orderNumber ?? 'unknown order'})`)
}
