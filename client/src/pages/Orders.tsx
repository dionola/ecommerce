import { Link } from 'react-router-dom'
import { Package } from 'lucide-react'

import { useAuth } from '../contexts/AuthContext'
import { Button } from '../components/ui/button'

export default function Orders() {
  const { isAuthenticated } = useAuth()

  return (
    <div className="max-w-[1000px] mx-auto px-6 py-24">
      <h1 className="text-4xl font-bold uppercase tracking-tighter mb-4">Orders</h1>
      <p className="text-sm text-muted-foreground mb-12">
        Order history, tracking, cancellation and receipts arrive with checkout in Phase 2.
      </p>
      <div className="border border-border p-12 text-center">
        <Package className="w-12 h-12 mx-auto mb-4 text-muted-foreground" />
        <p className="text-sm font-bold uppercase tracking-widest mb-6">
          {isAuthenticated ? 'No orders yet' : 'Sign in to see your orders'}
        </p>
        <Link to="/">
          <Button variant="outline">Back to the catalog</Button>
        </Link>
      </div>
    </div>
  )
}
