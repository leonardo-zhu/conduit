/**
 * 用量记录的查询：使用日志（/api/log）和数据看板（/api/data）。按 NewAPI 的格式返回：
 * 日志的 username 是应用标识（app_name 是应用名称，界面上显示它），model_name 是别名，channel 是上游。
 *
 * 记录由网关在每个请求结束时写入（阶段 3），这里只读。
 */
import { db } from '../db'
import { ok, pageParams } from '../router'
import { listCharges } from '../subscriptions'
import { route } from './registry'

interface UsageRow {
  id: number
  request_id: string
  app_id: number | null
  app_slug: string
  token_id: number | null
  token_name: string
  alias: string
  upstream_id: number | null
  upstream_name: string
  upstream_model: string
  input_tokens: number
  output_tokens: number
  cached_tokens: number | null
  cost: number | null
  list_cost: number | null
  is_stream: number
  status_code: number
  error: string
  first_token_ms: number
  duration_ms: number
  estimated: number
  ip: string
  created_at: number
}

/** NewAPI 的日志类型：2 消耗，5 错误 */
const LOG_TYPE = { CONSUME: 2, ERROR: 5 } as const

/**
 * 扣了额度的记录都算消耗：包括调用方中途断开、按估算扣的那些（error 不为空但有 token）。
 * 只有没扣额度的才算错误，看板和日志统计都按这个口径，和实际扣减对得上
 */
const CHARGED = "(error = '' OR input_tokens + output_tokens > 0)"

function toLog(row: UsageRow, appNames: Map<number, string>) {
  const failed = row.error !== '' && row.input_tokens + row.output_tokens === 0
  return {
    id: row.id,
    user_id: row.app_id ?? 0,
    created_at: row.created_at,
    type: failed ? LOG_TYPE.ERROR : LOG_TYPE.CONSUME,
    content: row.error,
    username: row.app_slug,
    // 应用已删除时没有名称，界面退回显示标识
    app_name: (row.app_id !== null && appNames.get(row.app_id)) || row.app_slug,
    token_name: row.token_name,
    token_id: row.token_id ?? 0,
    model_name: row.alias,
    quota: row.input_tokens + row.output_tokens,
    prompt_tokens: row.input_tokens,
    completion_tokens: row.output_tokens,
    use_time: Math.round(row.duration_ms / 1000),
    is_stream: Boolean(row.is_stream),
    channel: row.upstream_id ?? 0,
    channel_name: row.upstream_name,
    group: 'default',
    ip: row.ip,
    other: JSON.stringify({
      frt: row.first_token_ms,
      is_model_mapped: row.upstream_model !== '' && row.upstream_model !== row.alias,
      upstream_model_name: row.upstream_model,
      estimated: Boolean(row.estimated),
      status_code: row.status_code,
      // 不知道时不带这个字段，界面上不显示
      ...(row.cached_tokens !== null && { cache_tokens: row.cached_tokens }),
      // 元；没算过（不计费或没有单价）时不带
      ...(row.cost !== null && { cost: row.cost }),
      // 免费额度抵掉的金额
      ...(row.cost !== null && (row.list_cost ?? 0) > row.cost && { free_cost: row.list_cost! - row.cost }),
    }),
    request_id: row.request_id,
    upstream_request_id: '',
  }
}

/** 按 NewAPI /api/log 的查询参数拼 WHERE */
function logFilter(query: URLSearchParams) {
  const clauses: string[] = []
  const args: (string | number)[] = []
  const add = (clause: string, ...values: (string | number)[]) => {
    clauses.push(clause)
    args.push(...values)
  }
  const num = (k: string) => (query.get(k) ? Number(query.get(k)) : undefined)
  const str = (k: string) => query.get(k)?.trim() || undefined

  const start = num('start_timestamp')
  const end = num('end_timestamp')
  if (start) add('created_at >= ?', start)
  if (end) add('created_at <= ?', end)
  const type = num('type')
  if (type === LOG_TYPE.CONSUME) add(CHARGED)
  if (type === LOG_TYPE.ERROR) add(`NOT ${CHARGED}`)
  const upstream = num('channel')
  if (upstream) add('upstream_id = ?', upstream)
  const app = str('username')
  if (app) add('app_slug = ?', app)
  const token = str('token_name')
  if (token) add('token_name = ?', token)
  const alias = str('model_name')
  if (alias) add('alias LIKE ?', `%${alias}%`)
  const requestId = str('request_id')
  if (requestId) add('request_id = ?', requestId)

  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', args }
}

route('GET', '/api/log', ({ query }) => {
  const { page, size, offset } = pageParams(query)
  const { where, args } = logFilter(query)
  const { total } = db().prepare(`SELECT COUNT(*) AS total FROM usage_logs ${where}`).get(...args) as {
    total: number
  }
  const rows = db()
    .prepare(`SELECT * FROM usage_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .all(...args, size, offset) as unknown as UsageRow[]
  const appNames = new Map(
    (db().prepare('SELECT id, name FROM apps').all() as { id: number; name: string }[]).map((a) => [a.id, a.name])
  )
  return ok({ items: rows.map((row) => toLog(row, appNames)), total, page, page_size: size })
})

route('GET', '/api/log/stat', ({ query }) => {
  const { where, args } = logFilter(query)
  const { quota, cost } = db()
    .prepare(
      `SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS quota, COALESCE(SUM(cost), 0) AS cost
       FROM usage_logs ${where}`
    )
    .get(...args) as { quota: number; cost: number }
  // 最近 60 秒的请求数和 token 数
  const recent = db()
    .prepare(
      `SELECT COUNT(*) AS rpm, COALESCE(SUM(input_tokens + output_tokens), 0) AS tpm FROM usage_logs WHERE created_at >= ?`
    )
    .get(Math.floor(Date.now() / 1000) - 60) as { rpm: number; tpm: number }
  return ok({ quota, cost, rpm: recent.rpm, tpm: recent.tpm })
})

// ---------------------------------------------------------------------------
// 数据看板：成功请求按小时聚合（NewAPI 的 quota_data）
// ---------------------------------------------------------------------------

function rangeFilter(query: URLSearchParams) {
  const clauses = [CHARGED, 'created_at >= ?', 'created_at <= ?']
  const args: (string | number)[] = [
    Number(query.get('start_timestamp') ?? 0),
    Number(query.get('end_timestamp') ?? Number.MAX_SAFE_INTEGER),
  ]
  const app = query.get('username')
  if (app) {
    clauses.push('app_slug = ?')
    args.push(app)
  }
  const upstream = Number(query.get('channel'))
  if (upstream) {
    clauses.push('upstream_id = ?')
    args.push(upstream)
  }
  return { where: `WHERE ${clauses.join(' AND ')}`, args }
}

// unpriced_count：按量付费的服务商里没算出金额的请求（没填单价），界面上提示花费不完整。
// 缓存命中率的分母只算服务商返回了缓存数的请求，不知道的（cached_tokens 为 NULL）不当成没命中
const SUMS = `SUM(input_tokens + output_tokens) AS token_used, COUNT(*) AS count, SUM(input_tokens + output_tokens) AS quota,
  COALESCE(SUM(cached_tokens), 0) AS cache_read_tokens,
  COALESCE(SUM(CASE WHEN cached_tokens IS NOT NULL THEN input_tokens END), 0) AS cache_input_tokens,
  COALESCE(SUM(cost), 0) AS cost,
  COALESCE(SUM(cost IS NULL AND input_tokens + output_tokens > 0
    AND upstream_id IN (SELECT id FROM upstreams WHERE metered = 1)), 0) AS unpriced_count`
const HOUR = 'created_at - (created_at % 3600)'

function byModelHour(query: URLSearchParams) {
  const { where, args } = rangeFilter(query)
  return ok(
    db()
      .prepare(`SELECT alias AS model_name, ${HOUR} AS created_at, ${SUMS} FROM usage_logs ${where} GROUP BY 1, 2 ORDER BY 2`)
      .all(...args)
  )
}

route('GET', '/api/data', ({ query }) => byModelHour(query))
route('GET', '/api/data/self', ({ query }) => byModelHour(query))

// 时间范围内的订阅扣费。订阅费分不到具体应用，按应用筛选时不算
route('GET', '/api/data/subscriptions', ({ query }) => {
  if (query.get('username')) return ok([])
  return ok(
    listCharges(
      Number(query.get('start_timestamp') ?? 0),
      Number(query.get('end_timestamp') ?? Number.MAX_SAFE_INTEGER),
      Number(query.get('channel')) || undefined
    )
  )
})

// 概览的花费：本月、累计和最近 30 天每天的金额，按量付费和订阅费合计
const TREND_DAYS = 30

route('GET', '/api/data/spend', () => {
  const now = new Date()
  const dayStart = (daysAgo: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo).getTime() / 1000
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime() / 1000
  const charges = listCharges(0, Number.MAX_SAFE_INTEGER)
  const metered = db().prepare(
    'SELECT COALESCE(SUM(cost), 0) AS cost FROM usage_logs WHERE created_at >= ? AND created_at < ?'
  )
  const between = (from: number, to: number) => ({
    metered: (metered.get(from, to) as { cost: number }).cost,
    subscription: charges.reduce((sum, c) => (c.created_at >= from && c.created_at < to ? sum + c.cost : sum), 0),
  })
  const end = Number.MAX_SAFE_INTEGER
  return ok({
    month: between(monthStart, end),
    total: between(0, end),
    trend: Array.from({ length: TREND_DAYS }, (_, i) => {
      const daysAgo = TREND_DAYS - 1 - i
      const day = between(dayStart(daysAgo), dayStart(daysAgo - 1))
      return day.metered + day.subscription
    }),
  })
})

route('GET', '/api/data/users', ({ query }) => {
  const { where, args } = rangeFilter(query)
  return ok(
    db()
      .prepare(
        `SELECT app_id AS user_id, app_slug AS username, ${HOUR} AS created_at, ${SUMS}
         FROM usage_logs ${where} GROUP BY 1, 2, 3 ORDER BY 3`
      )
      .all(...args)
  )
})

route('GET', '/api/data/flow', ({ query }) => {
  const { where, args } = rangeFilter(query)
  return ok(
    db()
      .prepare(
        `SELECT app_id AS user_id, app_slug AS username, token_id, token_name,
                upstream_id AS channel_id, upstream_name AS channel_name, alias AS model_name,
                'default' AS use_group, 'r4s' AS node_name, ${SUMS}
         FROM usage_logs ${where} GROUP BY app_id, app_slug, token_id, token_name, upstream_id, upstream_name, alias`
      )
      .all(...args)
  )
})
