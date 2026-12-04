import { Link } from 'react-router-dom'
import { ShoppingBag } from 'lucide-react'

import { useCart } from '../contexts/CartContext'
import { formatCurrency } from '../lib/currency'
import { toProduct } from '../types/product'
import { Button } from '../components/ui/button'

export default function Checkout() {
  const { cart, subtotalCentavos } = useCart()
  const items = cart?.items ?? []

  if (items.length === 0) {
    return (
      <div className="max-w-[1400px] mx-auto px-6 py-24 text-center">
        <ShoppingBag className="w-16 h-16 mx-auto mb-4 text-muted-foreground" />
        <h1 className="text-2xl font-bold mb-4">Your bag is empty</h1>
        <Link to="/">
          <Button>Continue shopping</Button>
        </Link>
      </div>
    )
  }

  return (
    <div className="max-w-[1000px] mx-auto px-6 py-24">
      <h1 className="text-4xl font-bold uppercase tracking-tighter mb-4">Checkout</h1>
      <p className="text-sm text-muted-foreground mb-12">
        Payments, delivery quotes and PSGC addresses arrive in Phase 2. Your bag is saved on the
        server.
      </p>

      <div className="border border-border divide-y divide-border">
        {items.map((item) => {
          const product = toProduct(item.product)
          return (
            <div key={item.id} className="flex items-center gap-4 p-4">
              <img src={product.mainImage} alt={product.name} className="w-16 h-20 object-cover" />
              <div className="flex-1">
                <p className="text-sm font-bold uppercase">{product.name}</p>
                <p className="text-xs text-muted-foreground">
                  {item.variantName} · Qty {item.quantity}
                </p>
              </div>
              <p className="text-sm font-bold">
                {formatCurrency(item.unitPriceCentavos * item.quantity)}
              </p>
            </div>
          )
        })}
        <div className="flex justify-between p-4 font-bold">
          <span>Subtotal</span>
          <span>{formatCurrency(subtotalCentavos)}</span>
        </div>
      </div>
    </div>
  )
}
