import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Loader2, ShoppingBag } from 'lucide-react'

import { AddressPicker, type AddressSelection } from '../components/checkout/AddressPicker'
import { Button } from '../components/ui/button'
import { Input } from '../components/ui/input'
import { Label } from '../components/ui/label'
import { useAuth } from '../contexts/AuthContext'
import { useCart } from '../contexts/CartContext'
import { ProductImage } from '../components/ProductImage'
import { formatCurrency } from '../lib/currency'
import { getAddresses, saveAddress, type SavedAddress } from '../services/addresses'
import { checkout, quoteShipping } from '../services/checkout'
import { toProduct } from '../types/product'

const EMPTY_ADDRESS: AddressSelection = {
  regionCode: '',
  regionName: '',
  provinceCode: '',
  provinceName: '',
  cityCode: '',
  cityName: '',
  barangayCode: '',
  barangayName: '',
}

export default function Checkout() {
  const navigate = useNavigate()
  const { cart, subtotalCentavos, refreshCart } = useCart()
  const { customer } = useAuth()
  const [address, setAddress] = useState<AddressSelection>(EMPTY_ADDRESS)
  const [recipient, setRecipient] = useState(customer?.name ?? '')
  const [phone, setPhone] = useState(customer?.phone ?? '')
  const [street, setStreet] = useState('')
  const [postalCode, setPostalCode] = useState('')
  const [landmark, setLandmark] = useState('')
  const [email, setEmail] = useState(customer?.email ?? '')
  const [promoCode, setPromoCode] = useState('')
  const [paymentMethod, setPaymentMethod] = useState<'paymongo' | 'cod'>('paymongo')
  const [consent, setConsent] = useState(false)
  const [shippingCentavos, setShippingCentavos] = useState(0)
  const [shippingLabel, setShippingLabel] = useState('Calculated at checkout')
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([])
  const [saveThisAddress, setSaveThisAddress] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const idempotencyKey = useRef(crypto.randomUUID())

  const items = cart?.items ?? []
  const totalCentavos = subtotalCentavos + shippingCentavos

  useEffect(() => {
    if (!customer) return
    setEmail((value) => value || customer.email)
    setRecipient((value) => value || customer.name || '')
    setPhone((value) => value || customer.phone || '')
    getAddresses().then(setSavedAddresses).catch(() => undefined)
  }, [customer])

  const applySavedAddress = (id: string) => {
    const saved = savedAddresses.find((address) => address.id === id)
    if (!saved) return
    setRecipient(saved.recipient)
    setPhone(saved.phone)
    setStreet(saved.street)
    setPostalCode(saved.postalCode ?? '')
    setLandmark(saved.landmark ?? '')
    setAddress({
      regionCode: saved.regionCode ?? '',
      regionName: saved.region,
      provinceCode: saved.provinceCode ?? '',
      provinceName: saved.province ?? '',
      cityCode: saved.cityCode ?? '',
      cityName: saved.city,
      barangayCode: saved.barangayCode ?? '',
      barangayName: saved.barangay,
    })
  }

  useEffect(() => {
    if (subtotalCentavos <= 0) return
    quoteShipping(subtotalCentavos)
      .then((quote) => {
        setShippingCentavos(quote.feeCentavos)
        setShippingLabel(
          quote.feeCentavos === 0
            ? 'Free delivery'
            : `${formatCurrency(quote.feeCentavos)} · ${quote.eta}`,
        )
      })
      .catch(() => setShippingCentavos(0))
  }, [subtotalCentavos])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      const result = await checkout({
        email,
        shippingAddress: {
          recipient,
          phone,
          region: address.regionName,
          province: address.provinceName,
          city: address.cityName,
          barangay: address.barangayName,
          street,
          postalCode: postalCode || undefined,
          landmark: landmark || undefined,
        },
        paymentMethod,
        promoCode: promoCode || undefined,
        consent,
        idempotencyKey: idempotencyKey.current,
      })
      if (customer && saveThisAddress) {
        await saveAddress({
          label: 'Checkout address',
          recipient,
          phone,
          region: address.regionName,
          province: address.provinceName,
          city: address.cityName,
          barangay: address.barangayName,
          street,
          postalCode: postalCode || undefined,
          landmark: landmark || undefined,
          regionCode: address.regionCode,
          provinceCode: address.provinceCode,
          cityCode: address.cityCode,
          barangayCode: address.barangayCode,
        }).catch(() => undefined)
      }
      await refreshCart()
      const params = new URLSearchParams({
        order: result.order.orderNumber,
        token: result.accessToken,
      })
      navigate(`/checkout/return?${params.toString()}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed')
    } finally {
      setSubmitting(false)
    }
  }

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
    <div className="max-w-[1200px] mx-auto px-6 py-16">
      <h1 className="text-4xl font-bold uppercase tracking-tighter mb-12">Checkout</h1>

      <form onSubmit={submit} className="grid grid-cols-1 lg:grid-cols-12 gap-16">
        <div className="lg:col-span-7 space-y-10">
          <section className="space-y-4">
            <h2 className="text-xs font-bold uppercase tracking-[0.3em]">Contact</h2>
            <div>
              <Label htmlFor="checkout-email" className="text-[10px] uppercase tracking-widest">
                Email
              </Label>
              <Input
                id="checkout-email"
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="mt-2 h-11 rounded-none"
              />
            </div>
          </section>

          <section className="space-y-4">
            <h2 className="text-xs font-bold uppercase tracking-[0.3em]">Delivery</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="recipient" className="text-[10px] uppercase tracking-widest">Recipient</Label>
                <Input id="recipient" required value={recipient} onChange={(e) => setRecipient(e.target.value)} className="mt-2 h-11 rounded-none" />
              </div>
              <div>
                <Label htmlFor="phone" className="text-[10px] uppercase tracking-widest">Mobile number</Label>
                <Input id="phone" required placeholder="09xx xxx xxxx" value={phone} onChange={(e) => setPhone(e.target.value)} className="mt-2 h-11 rounded-none" />
              </div>
            </div>
            {savedAddresses.length > 0 && (
              <div>
                <Label className="text-[10px] uppercase tracking-widest">Saved address</Label>
                <select
                  className="mt-2 h-11 w-full rounded-none border border-border bg-background px-3 text-xs uppercase tracking-widest"
                  defaultValue=""
                  onChange={(event) => applySavedAddress(event.target.value)}
                >
                  <option value="">Use a new address</option>
                  {savedAddresses.map((saved) => (
                    <option key={saved.id} value={saved.id}>
                      {saved.label || saved.recipient} · {saved.city}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <AddressPicker value={address} onChange={setAddress} />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <Label htmlFor="street" className="text-[10px] uppercase tracking-widest">House / street</Label>
                <Input id="street" required value={street} onChange={(e) => setStreet(e.target.value)} className="mt-2 h-11 rounded-none" />
              </div>
              <div>
                <Label htmlFor="postal" className="text-[10px] uppercase tracking-widest">Postal code</Label>
                <Input id="postal" value={postalCode} onChange={(e) => setPostalCode(e.target.value)} className="mt-2 h-11 rounded-none" />
              </div>
            </div>
            <div>
              <Label htmlFor="landmark" className="text-[10px] uppercase tracking-widest">Landmark (optional)</Label>
              <Input id="landmark" value={landmark} onChange={(e) => setLandmark(e.target.value)} className="mt-2 h-11 rounded-none" />
            </div>
          </section>

          <section className="space-y-4">
            <h2 className="text-xs font-bold uppercase tracking-[0.3em]">Payment</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setPaymentMethod('paymongo')}
                className={`border p-4 text-left ${paymentMethod === 'paymongo' ? 'border-black bg-secondary' : 'border-border'}`}
              >
                <p className="text-xs font-bold uppercase tracking-widest">GCash / Maya / card</p>
                <p className="text-[11px] text-muted-foreground mt-1">PayMongo · local mock in this phase</p>
              </button>
              <button
                type="button"
                onClick={() => setPaymentMethod('cod')}
                className={`border p-4 text-left ${paymentMethod === 'cod' ? 'border-black bg-secondary' : 'border-border'}`}
              >
                <p className="text-xs font-bold uppercase tracking-widest">Cash on delivery</p>
                <p className="text-[11px] text-muted-foreground mt-1">Pay the courier on arrival</p>
              </button>
            </div>
            <div>
              <Label htmlFor="promo" className="text-[10px] uppercase tracking-widest">Promo code</Label>
              <Input id="promo" value={promoCode} onChange={(e) => setPromoCode(e.target.value.toUpperCase())} className="mt-2 h-11 rounded-none" />
            </div>
            <label className="flex items-start gap-3 text-[11px] text-muted-foreground leading-relaxed">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" required />
              <span>
                I agree to the Privacy Policy and the processing of my data for this order, as
                required by the Data Privacy Act.
              </span>
            </label>
            {customer && (
              <label className="flex items-center gap-3 text-[11px] text-muted-foreground">
                <input
                  type="checkbox"
                  checked={saveThisAddress}
                  onChange={(event) => setSaveThisAddress(event.target.checked)}
                />
                Save this address to my account
              </label>
            )}
          </section>
        </div>

        <aside className="lg:col-span-5">
          <div className="border border-border p-6 space-y-4">
            <h2 className="text-xs font-bold uppercase tracking-[0.3em] mb-4">Order summary</h2>
            {items.map((item) => {
              const product = toProduct(item.product)
              return (
                <div key={item.id} className="flex gap-3">
                  <ProductImage src={product.mainImage} alt={product.name} className="w-14 h-16 object-cover" />
                  <div className="flex-1 text-xs">
                    <p className="font-bold uppercase">{product.name}</p>
                    <p className="text-muted-foreground">{item.variantName} · ×{item.quantity}</p>
                  </div>
                  <p className="text-xs font-bold">{formatCurrency(item.unitPriceCentavos * item.quantity)}</p>
                </div>
              )
            })}
            <div className="border-t border-border pt-4 space-y-2 text-xs">
              <div className="flex justify-between"><span>Subtotal</span><span>{formatCurrency(subtotalCentavos)}</span></div>
              <div className="flex justify-between"><span>Delivery</span><span>{shippingLabel}</span></div>
              <div className="flex justify-between text-base font-bold border-t border-border pt-3"><span>Total</span><span>{formatCurrency(totalCentavos)}</span></div>
              <p className="text-[10px] text-muted-foreground">VAT included. Promo discount is validated when the order is placed.</p>
            </div>
            {error && <p className="text-xs text-destructive">{error}</p>}
            <Button type="submit" disabled={submitting} className="w-full h-14 rounded-none uppercase tracking-[0.3em] text-xs">
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : paymentMethod === 'cod' ? 'Place COD order' : 'Continue to payment'}
            </Button>
          </div>
        </aside>
      </form>
    </div>
  )
}
