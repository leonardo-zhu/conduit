/**
 * 按量付费服务商的计价：单价挂在“服务商 + 服务商的模型名”上，单位是元 / 百万 token。
 *
 * 金额在请求结束时算好写进 usage_logs.cost，以后调价不影响旧记录。cost 为 NULL 表示没算过：
 * 服务商不按量计费（订阅套餐），或者当时还没填单价；和“花了 0 元”不同。
 */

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
