import { describe, expect, it } from 'vitest'

import { parseCsv, parseProductsCsv, slugify } from '../src/seed/importCsv'

describe('parseCsv', () => {
  it('handles quoted commas, quotes, and CRLF', () => {
    const rows = parseCsv('a,b\r\n"x, y","say ""hi"""\r\n1,2')
    expect(rows).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['1', '2'],
    ])
  })
})

describe('slugify', () => {
  it('slugifies titles', () => {
    expect(slugify('Basahan na Makulay!')).toBe('basahan-na-makulay')
  })
})

describe('parseProductsCsv', () => {
  it('maps a spreadsheet row with peso pricing', () => {
    const { rows, errors } = parseProductsCsv(
      [
        'title,price,stock,category,brand,image_url,tags',
        'Basahan,₱150.00,12,Kusina,HomeCo,https://img.example.com/b.jpg,basahan; kusina',
      ].join('\n'),
    )
    expect(errors).toEqual([])
    expect(rows[0]).toMatchObject({
      title: 'Basahan',
      slug: 'basahan',
      priceCentavos: 15000,
      stock: 12,
      sku: 'BASAHAN',
      categoryName: 'Kusina',
      brandName: 'HomeCo',
      imageUrl: 'https://img.example.com/b.jpg',
      tags: ['basahan', 'kusina'],
    })
  })

  it('treats price_centavos as centavos already', () => {
    const { rows } = parseProductsCsv('name,price_centavos\nMug,9900')
    expect(rows[0].priceCentavos).toBe(9900)
    expect(rows[0].description).toBe('Mug')
  })

  it('reports rows with missing title or price and keeps going', () => {
    const { rows, errors } = parseProductsCsv('title,price\n,10\nMug,\nBasahan,25')
    expect(rows).toHaveLength(1)
    expect(errors).toHaveLength(2)
    expect(errors[0]).toContain('line 2')
  })

  it('rejects invalid stock', () => {
    const { rows, errors } = parseProductsCsv('title,price,stock\nMug,10,-3')
    expect(rows).toHaveLength(0)
    expect(errors[0]).toContain('invalid stock')
  })
})
