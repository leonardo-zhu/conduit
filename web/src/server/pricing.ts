/**
 * 按量付费服务商的计价：单价挂在“服务商 + 服务商的模型名”上，单位是元 / 百万 token。
 *
 * 金额在请求结束时算好写进 usage_logs.cost，以后调价不影响旧记录。cost 为 NULL 表示没算过：
 * 服务商不按量计费（订阅套餐），或者当时还没填单价；和“花了 0 元”不同。
 *
 * 有的服务商给每个模型送一次性的免费额度（方舟每个模型 50 万 token）。额度按这个服务商和模型的
 * 全部记录、从早到晚抵扣，输入和输出都算（和方舟资源包的扣减一致）。list_cost 存抵扣前的标价金额，
 * cost 是抵扣后实际要付的；改了额度用 list_cost 重算 cost，不受后来调价影响。
 */
import { db } from './db'

/** 一档单价。有的服务商按单次请求的输入长度分档，整个请求都按落到的那一档算 */
export interface PriceTier {
  /** 输入不超过多少 token 时用这一档，null 表示不限（只有最后一档可以） */
  up_to: number | null
  input: number
  /** 命中缓存的输入；null 表示没有优惠，按 input 算 */
  cached: number | null
  output: number
}

export type PriceTable = Record<string, PriceTier[]>

const PER_TOKENS = 1_000_000

export function parsePriceTable(json: string): PriceTable {
  try {
    const value: unknown = JSON.parse(json)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as PriceTable) : {}
  } catch {
    return {}
  }
}

const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0

/** 校验接口传来的单价表，没有档位的模型去掉 */
export function readPriceTable(value: unknown): { prices: PriceTable } | { error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: '单价格式不对' }
  const prices: PriceTable = {}
  for (const [model, tiers] of Object.entries(value)) {
    if (!Array.isArray(tiers)) return { error: `${model} 的单价格式不对` }
    if (!tiers.length) continue
    let previous = 0
    const clean: PriceTier[] = []
    for (const [i, tier] of (tiers as Partial<PriceTier>[]).entries()) {
      const upTo = tier?.up_to ?? null
      const cached = tier?.cached ?? null
      if (!isPrice(tier?.input) || !isPrice(tier?.output) || (cached !== null && !isPrice(cached))) {
        return { error: `${model} 的单价要填不小于 0 的数字，输入和输出必填` }
      }
      if (upTo === null ? i < tiers.length - 1 : !Number.isInteger(upTo) || upTo <= previous) {
        return { error: `${model} 的输入长度上限要从小到大填，只有最后一档可以不限` }
      }
      previous = upTo ?? previous
      clean.push({ up_to: upTo, input: tier.input, cached, output: tier.output })
    }
    prices[model] = clean
  }
  return { prices }
}

export interface TokenCounts {
  input: number
  output: number
  /** 已包含在 input 里；不知道时按没命中算，金额会偏高一点 */
  cached: number | null
}

/** 这次请求花了多少元；模型没填单价或没有用量时返回 null */
export function costOf(tiers: PriceTier[] | undefined, tokens: TokenCounts): number | null {
  if (!tiers?.length || tokens.input + tokens.output <= 0) return null
  // 超过最后一档的上限时仍按最后一档算
  const tier = tiers.find((t) => t.up_to === null || tokens.input <= t.up_to) ?? tiers[tiers.length - 1]
  const cached = Math.min(tokens.cached ?? 0, tokens.input)
  return (
    ((tokens.input - cached) * tier.input + cached * (tier.cached ?? tier.input) + tokens.output * tier.output) /
    PER_TOKENS
  )
}

/** 变更记录里的写法，如“≤32k 0.2 / 0.04 / 2；其余 0.4 / 0.08 / 4” */
export function describeTiers(tiers: PriceTier[] | undefined): string {
  return (tiers ?? [])
    .map((t, i) => {
      const range = t.up_to !== null ? `≤${t.up_to / 1000}k ` : i > 0 ? '其余 ' : ''
      return `${range}${t.input} / ${t.cached ?? '-'} / ${t.output}`
    })
    .join('；')
}

/**
 * 一个模型的免费额度。Conduit 只知道经过自己的用量，别处用掉的、服务商后来又送的都不知道，
 * 所以可以按服务商控制台上的余量校准：校准之后的请求从那个余量往下扣，之前的旧账不变。
 */
export interface FreeQuota {
  /** 一开始送的 token 数 */
  tokens: number
  /** 按时间先后；at 是 unix 秒 */
  calibrations: { at: number; remaining: number }[]
}

export type FreeQuotas = Record<string, FreeQuota>

export function parseFreeQuotas(json: string): FreeQuotas {
  try {
    const value: unknown = JSON.parse(json)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as FreeQuotas) : {}
  } catch {
    return {}
  }
}

/** 校验接口传来的“模型名 → token 数”（免费额度或校准的余量） */
export function readTokenMap(value: unknown, label: string): { map: Record<string, number> } | { error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: `${label}格式不对` }
  for (const [model, tokens] of Object.entries(value)) {
    if (!Number.isInteger(tokens) || tokens < 0) return { error: `${model} 的${label}要填不小于 0 的整数` }
  }
  return { map: value as Record<string, number> }
}

/** 换上新的额度，已有的校准保留；额度为 0 又没校准过的去掉 */
export function withQuotaTokens(old: FreeQuotas, tokens: Record<string, number>): FreeQuotas {
  const next: FreeQuotas = {}
  for (const model of new Set([...Object.keys(old), ...Object.keys(tokens)])) {
    const quota = { tokens: tokens[model] ?? 0, calibrations: old[model]?.calibrations ?? [] }
    if (quota.tokens > 0 || quota.calibrations.length) next[model] = quota
  }
  return next
}

/** 现在还剩多少免费额度 */
export function remainingQuota(upstreamId: number, model: string, quota: FreeQuota | undefined): number {
  if (!quota) return 0
  const last = quota.calibrations.at(-1)
  const { used } = db()
    .prepare(
      `SELECT COALESCE(SUM(input_tokens + output_tokens), 0) AS used FROM usage_logs
       WHERE upstream_id = ? AND upstream_model = ? AND created_at > ?`
    )
    .get(upstreamId, model, last?.at ?? 0) as { used: number }
  return Math.max((last?.remaining ?? quota.tokens) - used, 0)
}

/** 扣掉免费额度后要付的金额；跨过额度的那次请求按 token 比例算 */
export function afterFreeQuota(listCost: number, tokens: number, remaining: number): number {
  const free = Math.min(remaining, tokens)
  return free <= 0 ? listCost : listCost * (1 - free / tokens)
}

/** 按现在的免费额度重算一个模型的全部旧记录，在事务里调用 */
export function reapplyFreeQuota(upstreamId: number, model: string, quota: FreeQuota | undefined) {
  const rows = db()
    .prepare(
      `SELECT id, created_at, input_tokens + output_tokens AS tokens, list_cost, cost FROM usage_logs
       WHERE upstream_id = ? AND upstream_model = ? AND input_tokens + output_tokens > 0 ORDER BY created_at, id`
    )
    .all(upstreamId, model) as {
    id: number
    created_at: number
    tokens: number
    list_cost: number | null
    cost: number | null
  }[]
  const update = db().prepare('UPDATE usage_logs SET cost = ? WHERE id = ?')
  const pending = [...(quota?.calibrations ?? [])]
  let remaining = quota?.tokens ?? 0
  for (const row of rows) {
    while (pending.length && pending[0].at < row.created_at) remaining = pending.shift()!.remaining
    if (row.list_cost !== null) {
      const cost = afterFreeQuota(row.list_cost, row.tokens, remaining)
      if (cost !== row.cost) update.run(cost, row.id)
    }
    remaining = Math.max(remaining - row.tokens, 0)
  }
}
