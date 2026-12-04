import { Pool } from 'pg'

let pool: Pool | null = null

export function searchPool(): Pool {
  if (pool) return pool
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error('DATABASE_URL is required for search')
  const ssl = connectionString.includes('neon.tech')
    ? { rejectUnauthorized: false }
    : undefined
  pool = new Pool({ connectionString, ssl, max: 5 })
  return pool
}
