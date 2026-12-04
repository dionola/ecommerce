import 'dotenv/config'
import { getPayload } from 'payload'
import type { CollectionSlug } from 'payload'

import config from '../payload.config'
import { brands, categories, products } from './data'
import { productImagePath } from './images'

const payload = await getPayload({ config })

type AnyRecord = Record<string, unknown>

async function upsert(
  collection: string,
  where: AnyRecord,
  data: AnyRecord,
): Promise<AnyRecord> {
  const found = await payload.find({
    collection: collection as CollectionSlug,
    where: where as never,
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (found.docs[0]) {
    return payload.update({
      collection: collection as CollectionSlug,
      id: found.docs[0].id,
      data: data as never,
      overrideAccess: true,
    }) as unknown as Promise<AnyRecord>
  }
  return payload.create({
    collection: collection as CollectionSlug,
    data: data as never,
    overrideAccess: true,
  }) as unknown as Promise<AnyRecord>
}

async function seedOwner(): Promise<void> {
  const email = process.env.ADMIN_EMAIL
  const password = process.env.ADMIN_PASSWORD
  if (!email || !password) {
    console.warn('ADMIN_EMAIL / ADMIN_PASSWORD not set; skipping owner account')
    return
  }
  const existing = await payload.find({
    collection: 'users',
    where: { email: { equals: email } },
    limit: 1,
    overrideAccess: true,
  })
  if (existing.docs.length > 0) {
    console.log(`Owner already exists: ${email}`)
    return
  }
  await payload.create({
    collection: 'users',
    data: { email, password, name: 'Store Owner', role: 'owner' },
    overrideAccess: true,
  })
  console.log(`Created owner: ${email}`)
}

async function seedImage(title: string, slug: string, index: number): Promise<number> {
  const filename = `${slug}-${index}.png`
  const existing = await payload.find({
    collection: 'media',
    where: { filename: { equals: filename } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  if (existing.docs[0]) return Number(existing.docs[0].id)

  const filePath = await productImagePath(title, slug, index)
  const media = await payload.create({
    collection: 'media',
    data: { alt: `${title} — view ${index + 1}` },
    filePath,
    overrideAccess: true,
  })
  return Number(media.id)
}

async function seedCatalog(): Promise<void> {
  const categoryIds = new Map<string, number>()
  for (const category of categories) {
    const doc = await upsert('categories', { slug: { equals: category.slug } }, category)
    categoryIds.set(category.slug, doc.id as number)
  }

  const brandIds = new Map<string, number>()
  for (const brand of brands) {
    const doc = await upsert('brands', { slug: { equals: brand.slug } }, brand)
    brandIds.set(brand.slug, doc.id as number)
  }

  for (const product of products) {
    const imageIds = [
      await seedImage(product.title, product.slug, 0),
      await seedImage(product.title, product.slug, 1),
    ]
    await upsert(
      'products',
      { slug: { equals: product.slug } },
      {
        ...product,
        status: 'published',
        featured: product.slug === 'abaca-market-basket' || product.slug === 'capiz-pendant-lamp',
        category: categoryIds.get(product.category),
        brand: brandIds.get(product.brand),
        images: imageIds,
        tags: product.tags.map((tag) => ({ tag })),
      },
    )
  }
  console.log(`Seeded ${products.length} products`)
}

async function seedBanner(): Promise<void> {
  const image = await seedImage('Slow goods, made here', 'banner-slow-goods', 0)
  await upsert(
    'banners',
    { title: { equals: 'Slow goods, made here' } },
    {
      title: 'Slow goods, made here',
      placement: 'home-hero',
      image,
      eyebrow: 'Made in the Philippines',
      body: 'Everyday pieces from local makers, chosen for the way we actually live.',
      linkLabel: 'Shop the edit',
      linkUrl: '/#catalog',
      active: true,
      sortOrder: 0,
    },
  )
}

async function seedContent(): Promise<void> {
  await upsert(
    'promos',
    { code: { equals: 'WELCOME10' } },
    {
      code: 'WELCOME10',
      description: '10% off a first order',
      discountType: 'percentage',
      percentOff: 10,
      minSpendCentavos: 100000,
      active: true,
    },
  )

  const pages = [
    { title: 'About', slug: 'about', content: 'We work with small workshops across the Philippines.' },
    { title: 'Shipping', slug: 'shipping', content: 'Metro Manila orders ship in 1–3 working days.' },
    { title: 'Returns', slug: 'returns', content: 'Unused items can be returned within 7 days.' },
  ]
  for (const page of pages) {
    await upsert('pages', { slug: { equals: page.slug } }, { ...page, published: true, content: richText([page.content]) })
  }

  const faqs = [
    { question: 'How long does delivery take?', answer: 'Metro Manila orders usually arrive in 1–3 working days. Provincial orders take 3–7 working days.', category: 'shipping' },
    { question: 'Do you accept COD?', answer: 'Yes. Cash on delivery is available for orders under PHP 5,000 in covered areas.', category: 'payment' },
    { question: 'Can I return an item?', answer: 'Unused items in their original packaging can be returned within 7 days of delivery.', category: 'returns' },
    { question: 'Do you ship outside the Philippines?', answer: 'Not yet. We currently ship within the Philippines only.', category: 'shipping' },
    { question: 'How do I track my order?', answer: 'Open Order history and select the order to see its latest status and tracking number.', category: 'account' },
  ]
  for (const [index, faq] of faqs.entries()) {
    await upsert(
      'faqs',
      { question: { equals: faq.question } },
      { ...faq, answer: richText([faq.answer]), published: true, sortOrder: index },
    )
  }

  await upsert(
    'policies',
    { slug: { equals: 'privacy-policy' } },
    {
      title: 'Privacy Policy',
      slug: 'privacy-policy',
      version: '1.0',
      effectiveDate: new Date('2026-01-01').toISOString(),
      summary: 'How we collect, use, and protect your personal data under the Data Privacy Act.',
      content: richText(['We collect only the details needed to fulfil your order and improve the store.']),
      published: true,
    },
  )
}

function richText(paragraphs: string[]): AnyRecord {
  return {
    root: {
      type: 'root',
      format: '',
      indent: 0,
      version: 1,
      direction: 'ltr',
      children: paragraphs.map((text) => ({
        type: 'paragraph',
        format: '',
        indent: 0,
        version: 1,
        direction: 'ltr',
        children: [
          { type: 'text', text, format: 0, style: '', mode: 'normal', detail: 0, version: 1 },
        ],
      })),
    },
  }
}

async function seedSettings(): Promise<void> {
  await payload.updateGlobal({
    slug: 'settings',
    data: {
      storeName: 'Tindahan',
      supportEmail: 'hello@tindahan.ph',
      announcement: 'Free Metro Manila delivery on orders over PHP 3,000',
      vatRate: 12,
      flatRateCentavos: 12000,
      freeShippingThresholdCentavos: 300000,
      payments: { codEnabled: true, codMaxCentavos: 500000, onlinePaymentEnabled: true },
      social: { facebook: 'https://facebook.com', instagram: 'https://instagram.com' },
      chatbot: {
        messengerEnabled: true,
        instagramEnabled: true,
        tone: 'taglish',
        handoffMessage: 'I’m connecting you to a human from our team.',
      },
    },
    overrideAccess: true,
  })
}

async function hasImportedCatalog(): Promise<boolean> {
  const found = await payload.find({
    collection: 'products',
    where: { sourceId: { exists: true } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  })
  return found.docs.length > 0
}

await seedOwner()
if (await hasImportedCatalog()) {
  console.log('Imported v1 catalog detected; skipping demo catalog, banner and settings')
  await seedContent()
} else {
  await seedCatalog()
  await seedBanner()
  await seedContent()
  await seedSettings()
}
console.log('Seed complete')
process.exit(0)
