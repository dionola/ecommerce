import { Pool } from 'pg'

/**
 * Shared rate-limit / budget limiter for the AWS chat edge.
 *
 * The Postgres implementation uses the *same* `agent` schema and SQL as
 * the LangGraph agent's abuse store (agent/app/abuse.py):
 * `agent.rate_limits`, `agent.ai_usage_daily` (cost in USD micros), and
 * `agent.settings` (`chat_enabled` kill switch). That means the Python
 * agent's `/admin/status` + kill-switch and the CMS edge share one source
 * of truth when both run against the same database, and limits hold
 * across instances. The in-memory implementation is the local-dev/test
 * fallback when no DATABASE_URL is configured.
 */

export type TokenUsage = { input_tokens: number; output_tokens: number }

export interface EdgeLimiterLike {
  /** Returns true when the request is over its rate limit. */
  checkRate(scope: string, key: string, limit: number, now: number): Promise<boolean>
  budgetExceeded(now: Date): Promise<boolean>
  recordUsage(usage: TokenUsage | null | undefined, now?: Date): Promise<void>
}

export type LimiterRates = {
  dailyBudgetUsd: number
  inputUsdPerMillion: number
  outputUsdPerMillion: number
}

const DEFAULT_RATES: LimiterRates = {
  dailyBudgetUsd: 1,
  inputUsdPerMillion: 0.1,
  outputUsdPerMillion: 0.5,
}

function costUsd(usage: TokenUsage, rates: LimiterRates): number {
  return (
    (Math.max(0, usage.input_tokens) / 1_000_000) * rates.inputUsdPerMillion +
    (Math.max(0, usage.output_tokens) / 1_000_000) * rates.outputUsdPerMillion
  )
}

export class MemoryEdgeLimiter implements EdgeLimiterLike {
  private rates = new Map<string, number>()
  private budgetDay = ''
  private costTodayUsd = 0

  constructor(private readonly config: LimiterRates = DEFAULT_RATES) {}

  async checkRate(scope: string, key: string, limit: number, now: number): Promise<boolean> {
    const windowSeconds = 60
    const bucket = `${scope}:${key}:${Math.floor(now / 1000 / windowSeconds) * windowSeconds}`
    const count = (this.rates.get(bucket) ?? 0) + 1
    this.rates.set(bucket, count)
    return count > limit
  }

  private rollDay(now: Date): void {
    const day = now.toISOString().slice(0, 10)
    if (day !== this.budgetDay) {
      this.budgetDay = day
      this.costTodayUsd = 0
    }
  }

  async budgetExceeded(now: Date): Promise<boolean> {
    this.rollDay(now)
    return this.config.dailyBudgetUsd > 0 && this.costTodayUsd >= this.config.dailyBudgetUsd
  }

  async recordUsage(usage: TokenUsage | null | undefined, now: Date = new Date()): Promise<void> {
    if (!usage) return
    this.rollDay(now)
    this.costTodayUsd += costUsd(usage, this.config)
  }
}

type QueryablePool = {
  query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>
  end?: () => Promise<void>
}

const SETUP_STATEMENTS = [
  'CREATE SCHEMA IF NOT EXISTS agent',
  `CREATE TABLE IF NOT EXISTS agent.rate_limits (
     scope text NOT NULL, key text NOT NULL, window_start timestamptz NOT NULL,
     count integer NOT NULL DEFAULT 0, PRIMARY KEY (scope, key, window_start))`,
  `CREATE TABLE IF NOT EXISTS agent.ai_usage_daily (
     day date NOT NULL, feature text NOT NULL, input_tokens bigint NOT NULL DEFAULT 0,
     output_tokens bigint NOT NULL DEFAULT 0, cost_usd_micros bigint NOT NULL DEFAULT 0,
     PRIMARY KEY (day, feature))`,
  `CREATE TABLE IF NOT EXISTS agent.settings (key text PRIMARY KEY, value text NOT NULL)`,
  `INSERT INTO agent.settings (key, value) VALUES ('chat_enabled', 'true')
   ON CONFLICT (key) DO NOTHING`,
]

export class PostgresEdgeLimiter implements EdgeLimiterLike {
  private pool: QueryablePool
  private setupPromise: Promise<void> | null = null

  constructor(
    private readonly config: LimiterRates & { connectionString: string; pool?: QueryablePool },
  ) {
    this.pool =
      config.pool ??
      new Pool({ connectionString: config.connectionString, max: 4, idleTimeoutMillis: 30_000 })
  }

  private async ensureSchema(): Promise<void> {
    this.setupPromise ??= (async () => {
      for (const statement of SETUP_STATEMENTS) {
        await this.pool.query(statement)
      }
    })()
    await this.setupPromise
  }

  async checkRate(scope: string, key: string, limit: number, _now: number): Promise<boolean> {
    await this.ensureSchema()
    const windowSeconds = 60
    const result = await this.pool.query(
      `INSERT INTO agent.rate_limits (scope, key, window_start, count)
       VALUES ($1, $2, to_timestamp(floor(extract(epoch from now()) / $3) * $3), 1)
       ON CONFLICT (scope, key, window_start)
       DO UPDATE SET count = agent.rate_limits.count + 1
       RETURNING count`,
      [scope, key, windowSeconds],
    )
    const row = result.rows[0]
    return row ? Number(row.count) > limit : false
  }

  async budgetExceeded(now: Date): Promise<boolean> {
    await this.ensureSchema()
    const kill = await this.pool.query(
      "SELECT value FROM agent.settings WHERE key = 'chat_enabled'",
    )
    const killRow = kill.rows[0]
    if (killRow && String(killRow.value).toLowerCase() !== 'true') return true
    const day = now.toISOString().slice(0, 10)
    const usage = await this.pool.query(
      `SELECT COALESCE(SUM(cost_usd_micros), 0) AS micros
         FROM agent.ai_usage_daily WHERE day = $1::date AND feature = 'chat'`,
      [day],
    )
    const costMicros = Number(usage.rows[0]?.micros ?? 0)
    return costMicros / 1_000_000 >= this.config.dailyBudgetUsd
  }

  async recordUsage(usage: TokenUsage | null | undefined, now: Date = new Date()): Promise<void> {
    if (!usage) return
    await this.ensureSchema()
    const day = now.toISOString().slice(0, 10)
    const costMicros = Math.round(costUsd(usage, this.config) * 1_000_000)
    await this.pool.query(
      `INSERT INTO agent.ai_usage_daily
         (day, feature, input_tokens, output_tokens, cost_usd_micros)
       VALUES ($1::date, 'chat', $2, $3, $4)
       ON CONFLICT (day, feature) DO UPDATE SET
         input_tokens = agent.ai_usage_daily.input_tokens + EXCLUDED.input_tokens,
         output_tokens = agent.ai_usage_daily.output_tokens + EXCLUDED.output_tokens,
         cost_usd_micros = agent.ai_usage_daily.cost_usd_micros + EXCLUDED.cost_usd_micros`,
      [day, Math.max(0, usage.input_tokens), Math.max(0, usage.output_tokens), costMicros],
    )
  }

  async close(): Promise<void> {
    await this.pool.end?.()
  }
}

export function createEdgeLimiter(args: {
  databaseUrl?: string
  dailyBudgetUsd: number
  inputUsdPerMillion: number
  outputUsdPerMillion: number
}): EdgeLimiterLike {
  const rates: LimiterRates = {
    dailyBudgetUsd: args.dailyBudgetUsd,
    inputUsdPerMillion: args.inputUsdPerMillion,
    outputUsdPerMillion: args.outputUsdPerMillion,
  }
  return args.databaseUrl
    ? new PostgresEdgeLimiter({ ...rates, connectionString: args.databaseUrl })
    : new MemoryEdgeLimiter(rates)
}
