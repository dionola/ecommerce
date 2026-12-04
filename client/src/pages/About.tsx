import { Info } from 'lucide-react'

export default function About() {
  return (
    <div className="max-w-[1400px] mx-auto px-6 py-12">
      <div className="mb-8">
        <div className="flex items-center gap-3 mb-2">
          <Info className="w-8 h-8" />
          <h1 className="text-4xl font-bold uppercase tracking-tighter">About Tindahan</h1>
        </div>
        <p className="text-muted-foreground">Everyday pieces from Filipino makers</p>
      </div>

      <div className="max-w-2xl space-y-6 text-muted-foreground leading-relaxed">
        <p className="text-lg text-foreground">
          Tindahan is a Philippine commerce platform built around small workshops: abaca weavers,
          capiz makers, and home studios working with local materials.
        </p>
        <p>
          Prices are shown in Philippine pesos and include 12% VAT. Delivery is quoted through
          Lalamove at checkout, with a flat-rate fallback for areas outside the serviceable zone.
        </p>
        <p>
          This v2 build uses Payload CMS for the catalog and orders, a React storefront, and a
          LangGraph shopping assistant. The v1 dual-backend implementation is preserved at the
          <code className="mx-1 text-foreground">v1-dual-backend</code> tag.
        </p>
      </div>
    </div>
  )
}
