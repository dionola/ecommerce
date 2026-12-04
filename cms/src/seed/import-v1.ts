import 'dotenv/config'
import { Pool } from 'pg'
import { getPayload } from 'payload'

import { slugify } from '../lib/slugify'
import config from '../payload.config'

type V1Product = {
  id: number
  name: string
  description: string | null
  base_price: string
  country_of_origin: string | null
  stock_quantity: number
  category: string | null
}

type V1Image = { product_id: number; url: string; is_main: boolean }

const v1Url = process.env.V1_DATABASE_URL
if (!v1Url) throw new Error('V1_DATABASE_URL is required for the v1 import')

const payload = await getPayload({ config })
const v1 = new Pool({ connectionString: v1Url, ssl: { rejectUnauthorized: false }, max: 5 })

const { rows: products } = await v1.query<V1Product>(
  'select id,name,description,base_price,country_of_origin,stock_quantity,category from products order by id',
)
const { rows: images } = await v1.query<V1Image>(
  'select product_id,url,is_main from product_images order by product_id, is_main desc, id',
)
const byProduct = new Map<number, V1Image[]>()
for (const image of images) {
  byProduct.set(image.product_id, [...(byProduct.get(image.product_id) ?? []), image])
}

const categoryNames = [...new Set(products.map((product) => product.category).filter(Boolean))] as string[]
const categoryIds = new Map<string, number>()
for (const name of categoryNames) {
  const slug = slugify(name)
  const existing = await payload.find({
    collection: 'categories',
    where: { slug: { equals: slug } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const category =
    existing.docs[0] ??
    (await payload.create({
      collection: 'categories',
      data: { title: name, slug } as never,
      overrideAccess: true,
    }))
  categoryIds.set(name, Number(category.id))
}

const brandExisting = await payload.find({
  collection: 'brands',
  where: { slug: { equals: 'hm' } },
  limit: 1,
  depth: 0,
  overrideAccess: true,
})
const brand =
  brandExisting.docs[0] ??
  (await payload.create({
    collection: 'brands',
    data: { name: 'H&M', slug: 'hm' } as never,
    overrideAccess: true,
  }))

let created = 0
let updated = 0
for (const [index, product] of products.entries()) {
  const slug = `${slugify(product.name)}-${product.id}`
  const existing = await payload.find({
    collection: 'products',
    where: { sourceId: { equals: String(product.id) } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  const imageRows = byProduct.get(product.id) ?? []
  const data = {
    title: product.name,
    slug,
    sourceId: String(product.id),
    description: product.description ?? product.name,
    status: 'published',
    category: product.category ? categoryIds.get(product.category) : undefined,
    brand: Number(brand.id),
    externalImages: imageRows.map((image) => ({ url: image.url, isMain: image.is_main })),
    variants: [
      {
        name: 'Default',
        sku: `HM-${product.id}`,
        priceCentavos: Math.round(Number(product.base_price) * 100),
        stock: Math.max(0, product.stock_quantity ?? 0),
        isDefault: true,
      },
    ],
    tags: [{ tag: product.category ?? 'home' }, { tag: 'h&m' }],
  }
  if (existing.docs[0]) {
    await payload.update({
      collection: 'products',
      id: existing.docs[0].id,
      data: data as never,
      overrideAccess: true,
    })
    updated += 1
  } else {
    await payload.create({
      collection: 'products',
      data: data as never,
      overrideAccess: true,
    })
    created += 1
  }
  if ((index + 1) % 100 === 0) console.log(`${index + 1}/${products.length}`)
}

await payload.updateGlobal({
  slug: 'settings',
  data: {
    storeName: 'dionola',
    supportEmail: 'hello@dionola.com',
    announcement: 'Home essentials selected for longevity, utility, and aesthetic permanence.',
  },
  overrideAccess: true,
})

console.log(`Imported v1 catalog: ${created} created, ${updated} updated, ${products.length} total`)
await v1.end()
process.exit(0)
