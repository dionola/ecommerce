import { readFile } from 'fs/promises'

/**
 * Generic CSV catalog import for shop owners (no code changes needed).
 *
 * Minimal spreadsheet shape (header names are matched case-insensitively,
 * a few aliases each):
 *
 *   title, slug, description, price, compare_at, cost, stock, sku,
 *   category, brand, image_url, tags
 *
 * - `price` is in pesos unless the header says centavos
 *   (`price_centavos`); ₱/PHP/commas in values are tolerated.
 * - `slug`, `sku`, `description`, `stock` default from the title / 0.
 * - `category`/`brand` names are found-or-created by slug.
 * - `image_url` becomes an external image (no media upload); `tags`
 *   is semicolon-separated.
 *
 * Re-importing the same slug updates the product (price/stock/sku and
 * CSV-provided fields) and keeps uploaded media images.
 *
 * CLI: pnpm --dir cms import:csv -- --file products.csv [--publish] [--dry-run]
 */

export type CsvProductRow = {
  title: string
  slug: string
  description: string
  priceCentavos: number
  compareAtCentavos?: number
  costCentavos?: number
  stock: number
  sku: string
  categoryName?: string
  brandName?: string
  imageUrl?: string
  tags: string[]
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const source = text.replace(/^\uFEFF/, '')
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          quoted = false
        }
      } else {
        field += ch
      }
      continue
    }
    if (ch === '"') {
      quoted = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1
      row.push(field)
      field = ''
      rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''))
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function priceToCentavos(raw: string, header: string): number | null {
  const cleaned = raw.replace(/[₱PHP\s,]/gi, '')
  if (!cleaned) return null
  const value = Number(cleaned)
  if (!Number.isFinite(value) || value < 0) return null
  return header.includes('centavos') ? Math.round(value) : Math.round(value * 100)
}

const ALIASES: Record<string, string[]> = {
  title: ['title', 'name', 'product_name', 'product'],
  slug: ['slug'],
  description: ['description', 'desc'],
  price: ['price', 'price_pesos', 'sale_price'],
  priceCentavos: ['price_centavos'],
  compareAt: ['compare_at', 'compare_price', 'original_price'],
  compareAtCentavos: ['compare_at_centavos'],
  cost: ['cost', 'cost_pesos'],
  costCentavos: ['cost_centavos'],
  stock: ['stock', 'quantity', 'qty', 'inventory'],
  sku: ['sku'],
  category: ['category', 'category_name'],
  brand: ['brand', 'brand_name'],
  imageUrl: ['image_url', 'image', 'image1', 'photo_url'],
  tags: ['tags'],
}

function columnMap(headers: string[]): Map<string, string> {
  const normalized = headers.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'))
  const map = new Map<string, string>()
  for (const [field, aliases] of Object.entries(ALIASES)) {
    for (const alias of aliases) {
      const index = normalized.indexOf(alias)
      if (index >= 0) {
        map.set(field, headers[index])
        break
      }
    }
  }
  return map
}

type RowGetter = (field: string) => string

function rowGetter(headers: string[], row: string[], columns: Map<string, string>): RowGetter {
  return (field) => {
    const header = columns.get(field)
    if (!header) return ''
    const index = headers.indexOf(header)
    return String(row[index] ?? '').trim()
  }
}

function parseStockField(get: RowGetter, line: number, errors: string[]): number {
  const raw = get('stock')
  const stock = raw ? Number(raw) : 0
  if (!Number.isInteger(stock) || stock < 0) {
    errors.push(`line ${line}: invalid stock`)
    return 0
  }
  return stock
}

function optionalPrice(
  get: RowGetter,
  columns: Map<string, string>,
  field: string,
  centavosField: string,
): number | undefined {
  const fromCentavos = get(centavosField)
  const raw = fromCentavos || get(field)
  if (!raw) return undefined
  const header = fromCentavos ? centavosField : 'price'
  return priceToCentavos(raw, header) ?? undefined
}

function parsePrices(get: RowGetter, line: number, errors: string[]): number | null {
  const header = get('priceCentavos') ? 'price_centavos' : 'price'
  const raw = get('priceCentavos') || get('price')
  const centavos = raw ? priceToCentavos(raw, header) : null
  if (centavos === null) errors.push(`line ${line}: missing or invalid price`)
  return centavos
}

export function mapRow(
  headers: string[],
  row: string[],
  line: number,
  columns: Map<string, string> = columnMap(headers),
): { data: CsvProductRow | null; errors: string[] } {
  const get = rowGetter(headers, row, columns)
  const errors: string[] = []
  const title = get('title')
  if (!title) errors.push(`line ${line}: missing title`)
  const slug = slugify(get('slug') || title)
  if (title && !slug) errors.push(`line ${line}: could not derive a slug from the title`)
  const priceCentavos = parsePrices(get, line, errors)
  const stock = parseStockField(get, line, errors)
  if (errors.length > 0 || !title || priceCentavos === null) return { data: null, errors }

  const imageUrl = get('imageUrl')
  return {
    data: {
      title,
      slug,
      description: get('description') || title,
      priceCentavos,
      compareAtCentavos: optionalPrice(get, columns, 'compareAt', 'compareAtCentavos'),
      costCentavos: optionalPrice(get, columns, 'cost', 'costCentavos'),
      stock,
      sku: get('sku') || slug.toUpperCase(),
      categoryName: get('category') || undefined,
      brandName: get('brand') || undefined,
      imageUrl: /^https?:\/\//i.test(imageUrl) ? imageUrl : undefined,
      tags: get('tags')
        .split(';')
        .map((t) => t.trim())
        .filter(Boolean),
    },
    errors,
  }
}

export function parseProductsCsv(text: string): {
  rows: CsvProductRow[]
  errors: string[]
} {
  const [headers, ...body] = parseCsv(text)
  if (!headers) return { rows: [], errors: ['CSV is empty (no header row)'] }
  const columns = columnMap(headers)
  const rows: CsvProductRow[] = []
  const errors: string[] = []
  body.forEach((row, index) => {
    const mapped = mapRow(headers, row, index + 2, columns)
    if (mapped.data) rows.push(mapped.data)
    errors.push(...mapped.errors)
  })
  return { rows, errors }
}

// ---------------------------------------------------------------------------
// CLI (only runs when executed directly, so tests can import the parser)

type PayloadLike = {
  find: (args: never) => Promise<{ docs: Array<{ id: number }> }>
  create: (args: never) => Promise<{ id: number }>
  update: (args: never) => Promise<unknown>
}

async function findOrCreate(
  payload: PayloadLike,
  collection: 'categories' | 'brands',
  name: string,
  titleField: 'title' | 'name',
): Promise<number | undefined> {
  const slug = slugify(name)
  const found = await payload.find({
    collection,
    where: { slug: { equals: slug } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const existing = found.docs[0]
  if (existing) return existing.id
  const created = await payload.create({
    collection,
    data: { [titleField]: name, slug },
    overrideAccess: true,
  } as never)
  return created.id
}

function parseCliArgs(argv: string[]): {
  fileArg: string | undefined
  publish: boolean
  dryRun: boolean
} {
  const fileArg =
    argv.find((a) => a.startsWith('--file='))?.slice('--file='.length) ??
    argv[argv.indexOf('--file') + 1]
  return {
    fileArg: fileArg && !fileArg.startsWith('--') ? fileArg : undefined,
    publish: argv.includes('--publish'),
    dryRun: argv.includes('--dry-run'),
  }
}

async function productData(
  payload: PayloadLike,
  row: CsvProductRow,
  publish: boolean,
): Promise<Record<string, unknown>> {
  const category = row.categoryName
    ? await findOrCreate(payload, 'categories', row.categoryName, 'title')
    : undefined
  const brand = row.brandName
    ? await findOrCreate(payload, 'brands', row.brandName, 'name')
    : undefined
  return {
    title: row.title,
    slug: row.slug,
    description: row.description,
    status: publish ? 'published' : 'draft',
    variants: [
      {
        name: 'Default',
        sku: row.sku,
        priceCentavos: row.priceCentavos,
        stock: row.stock,
        isDefault: true,
      },
    ],
    tags: row.tags.map((tag) => ({ tag })),
    ...(category ? { category } : {}),
    ...(brand ? { brand } : {}),
    ...(row.compareAtCentavos !== undefined ? { compareAtCentavos: row.compareAtCentavos } : {}),
    ...(row.costCentavos !== undefined ? { costCentavos: row.costCentavos } : {}),
    ...(row.imageUrl ? { externalImages: [{ url: row.imageUrl, isMain: true }] } : {}),
  }
}

async function upsertRow(
  payload: PayloadLike,
  row: CsvProductRow,
  publish: boolean,
): Promise<'created' | 'updated'> {
  const data = await productData(payload, row, publish)
  const existing = await payload.find({
    collection: 'products',
    where: { slug: { equals: row.slug } },
    limit: 1,
    depth: 0,
    overrideAccess: true,
  } as never)
  const doc = existing.docs[0]
  if (doc) {
    await payload.update({
      collection: 'products',
      id: doc.id,
      data,
      overrideAccess: true,
    } as never)
    return 'updated'
  }
  await payload.create({ collection: 'products', data, overrideAccess: true } as never)
  return 'created'
}

async function main(): Promise<void> {
  const { fileArg, publish, dryRun } = parseCliArgs(process.argv.slice(2))
  if (!fileArg) {
    console.error('Usage: pnpm --dir cms import:csv -- --file products.csv [--publish] [--dry-run]')
    process.exit(2)
  }

  const text = await readFile(fileArg, 'utf8')
  const { rows, errors } = parseProductsCsv(text)
  for (const error of errors) console.error(error)
  console.log(`Parsed ${rows.length} valid row(s), ${errors.length} error(s)${dryRun ? ' [dry-run]' : ''}.`)
  if (dryRun) process.exit(errors.length > 0 ? 1 : 0)

  const { getPayload } = await import('payload')
  const config = (await import('../payload.config')).default
  const payload = (await getPayload({ config })) as unknown as PayloadLike

  let created = 0
  let updated = 0
  for (const row of rows) {
    const outcome = await upsertRow(payload, row, publish)
    if (outcome === 'created') created += 1
    else updated += 1
  }
  console.log(`Import complete: ${created} created, ${updated} updated.`)
  process.exit(errors.length > 0 ? 1 : 0)
}

const isMain = process.argv[1]?.includes('importCsv')
if (isMain) {
  main().catch((error) => {
    console.error(error)
    process.exit(1)
  })
}
