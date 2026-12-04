import { Hero } from "../components/Hero"
import { ProductGrid } from "../components/ProductGrid"
import { useSeo } from "../lib/seo"

export default function Home() {
  useSeo({
    title: 'Tindahan — Everyday pieces from Filipino makers',
    description:
      'Shop home, kitchen and accessory pieces from local Philippine workshops. VAT-inclusive prices and Lalamove delivery.',
  })
  return (
    <>
      <Hero />
      <ProductGrid defaultFiltersOpen={true} />
    </>
  )
}
