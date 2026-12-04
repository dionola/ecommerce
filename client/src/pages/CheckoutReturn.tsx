import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { CheckCircle, Loader2, XCircle } from 'lucide-react'

import { Button } from '../components/ui/button'
import { useCart } from '../contexts/CartContext'
import { CMS_URL } from '../lib/cms'
import { formatCurrency } from '../lib/currency'
import { toast } from '../components/ui/toaster'
import { cancelOrder, getOrder, mockPay, reorder, type Order } from '../services/checkout'

export default function CheckoutReturn() {
  const [params] = useSearchParams()
  const orderNumber = params.get('order') ?? ''
  const token = params.get('token') ?? undefined
  const [order, setOrder] = useState<Order | null>(null)
  const [loading, setLoading] = useState(true)
  const [paying, setPaying] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [reordering, setReordering] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { refreshCart } = useCart()

  const load = useCallback(async () => {
    if (!orderNumber) return
    setLoading(true)
    try {
      setOrder(await getOrder(orderNumber, token))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load order')
    } finally {
      setLoading(false)
    }
  }, [orderNumber, token])

  useEffect(() => {
    void load()
  }, [load])

  const pay = async () => {
    if (!order) return
    setPaying(true)
    setError(null)
    try {
      setOrder(await mockPay(order.orderNumber, token))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment failed')
    } finally {
      setPaying(false)
    }
  }

  const cancel = async () => {
    if (!order) return
    if (!window.confirm('Cancel this order? Paid orders are refunded in full.')) return
    setCancelling(true)
    setError(null)
    try {
      setOrder(await cancelOrder(order.orderNumber, token))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel the order')
    } finally {
      setCancelling(false)
    }
  }

  const handleReorder = async () => {
    if (!order) return
    setReordering(true)
    try {
      await reorder(order.orderNumber, token)
      await refreshCart()
      toast({ title: 'Items added to your bag', variant: 'success' })
    } catch (err) {
      toast({
        title: 'Could not reorder',
        description: err instanceof Error ? err.message : 'Try again',
        variant: 'destructive',
      })
    } finally {
      setReordering(false)
    }
  }

  if (loading) {
    return (
      <div className="max-w-md mx-auto px-6 py-24 text-center">
        <Loader2 className="w-10 h-10 mx-auto animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (error || !order) {
    return (
      <div className="max-w-md mx-auto px-6 py-24 text-center">
        <XCircle className="w-12 h-12 mx-auto mb-4 text-destructive" />
        <h1 className="text-2xl font-bold mb-4">Could not load the order</h1>
        <p className="text-sm text-muted-foreground mb-8">{error}</p>
        <Link to="/"><Button variant="outline">Back to store</Button></Link>
      </div>
    )
  }

  const paid = order.paymentStatus === 'paid' || order.status === 'confirmed'
  const cancelled = order.status === 'cancelled'

  return (
    <div className="max-w-2xl mx-auto px-6 py-16">
      <div className="text-center mb-12">
        {paid ? (
          <CheckCircle className="w-14 h-14 mx-auto mb-4 text-green-600" />
        ) : cancelled ? (
          <XCircle className="w-14 h-14 mx-auto mb-4 text-destructive" />
        ) : (
          <Loader2 className="w-14 h-14 mx-auto mb-4 text-muted-foreground" />
        )}
        <h1 className="text-3xl font-bold uppercase tracking-tighter mb-2">
          {paid ? 'Order confirmed' : cancelled ? 'Order cancelled' : 'Waiting for payment'}
        </h1>
        <p className="text-sm text-muted-foreground">
          {order.orderNumber} · {order.paymentMethod === 'cod' ? 'Cash on delivery' : 'PayMongo'}
        </p>
      </div>

      <div className="border border-border p-6 space-y-4">
        {order.items.map((item) => (
          <div key={item.id} className="flex justify-between gap-4 text-sm">
            <div>
              <p className="font-bold uppercase">{item.product.title}</p>
              <p className="text-xs text-muted-foreground">{item.variantName} · ×{item.quantity}</p>
            </div>
            <p className="font-bold">{formatCurrency(item.lineTotalCentavos)}</p>
          </div>
        ))}
        <div className="border-t border-border pt-4 space-y-2 text-sm">
          <div className="flex justify-between"><span>Subtotal</span><span>{formatCurrency(order.subtotalCentavos)}</span></div>
          <div className="flex justify-between"><span>Delivery</span><span>{formatCurrency(order.shippingCentavos)}</span></div>
          <div className="flex justify-between"><span>VAT included</span><span>{formatCurrency(order.vatCentavos)}</span></div>
          <div className="flex justify-between font-bold text-lg"><span>Total</span><span>{formatCurrency(order.totalCentavos)}</span></div>
        </div>
        <div className="border-t border-border pt-4 text-xs text-muted-foreground">
          {order.trackingNumber && (
            <p className="mb-2 text-foreground">
              Tracking: <span className="font-bold">{order.trackingNumber}</span>
              {order.shippingProvider ? ` · ${order.shippingProvider}` : ''}
            </p>
          )}
          <p>{order.shippingAddress.recipient} · {order.shippingAddress.phone}</p>
          <p>
            {order.shippingAddress.street}, {order.shippingAddress.barangay},{' '}
            {order.shippingAddress.city}, {order.shippingAddress.province}
          </p>
        </div>
      </div>

      {!paid && !cancelled && (
        <div className="mt-8 text-center space-y-3">
          <p className="text-xs text-muted-foreground">
            Local mock payment. In production this button is replaced by the PayMongo checkout.
          </p>
          <Button onClick={pay} disabled={paying} className="w-full h-14 rounded-none uppercase tracking-[0.3em] text-xs">
            {paying ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Pay with GCash (mock)'}
          </Button>
        </div>
      )}

      {(paid || cancelled) && (
        <div className="mt-8 space-y-3">
          <div className="flex flex-col sm:flex-row gap-3">
            <Link to="/" className="flex-1"><Button variant="outline" className="w-full">Continue shopping</Button></Link>
            <Link to="/orders" className="flex-1"><Button variant="outline" className="w-full">View orders</Button></Link>
          </div>
          <Button variant="outline" onClick={handleReorder} disabled={reordering} className="w-full">
            {reordering ? 'Adding…' : 'Reorder these items'}
          </Button>
          <a
            href={`${CMS_URL}/api/store/receipts/${encodeURIComponent(order.orderNumber)}${token ? `?token=${encodeURIComponent(token)}` : ''}`}
            className="block text-center text-[10px] font-bold uppercase tracking-[0.3em] underline underline-offset-4 text-muted-foreground hover:text-foreground"
          >
            Download PDF receipt
          </a>
          {paid && !['preparing', 'shipped', 'delivered'].includes(order.status) && (
            <Button
              variant="outline"
              onClick={cancel}
              disabled={cancelling}
              className="w-full text-destructive"
            >
              {cancelling ? 'Cancelling…' : 'Cancel this order'}
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
