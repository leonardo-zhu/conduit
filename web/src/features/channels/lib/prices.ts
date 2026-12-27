/**
 * Conduit 新增：服务商表单里的单价。表单里全是字符串，提交前转成接口的格式
 * （模型名 → 各档单价，元 / 百万 token，见 server/pricing.ts）。
 */
export interface PriceTier {
  up_to: number | null
  input: number
  cached: number | null
  output: number
}

export type PriceTable = Record<string, PriceTier[]>

export interface TierForm {
  /** 输入长度上限，单位千 token，空表示不限 */
  upToK: string
  input: string
  cached: string
  output: string
}

export type PriceForm = Record<string, TierForm[]>

export const EMPTY_TIER: TierForm = { upToK: '', input: '', cached: '', output: '' }

export function toPriceForm(prices: PriceTable | undefined): PriceForm {
  return Object.fromEntries(
    Object.entries(prices ?? {}).map(([model, tiers]) => [
      model,
      tiers.map((tier) => ({
        upToK: tier.up_to === null ? '' : String(tier.up_to / 1000),
        input: String(tier.input),
        cached: tier.cached === null ? '' : String(tier.cached),
        output: String(tier.output),
      })),
    ])
  )
}

const isBlank = (tier: TierForm) => Object.values(tier).every((v) => !v.trim())
const isPrice = (value: string) => value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0

/** 返回有问题的模型和原因（翻译键）；整个模型都没填是允许的，表示暂时不算 */
export function findPriceError(form: PriceForm, models: string[]): { model: string; messageKey: string } | null {
  for (const model of models) {
    const tiers = form[model] ?? []
    if (tiers.every(isBlank)) continue
    let previous = 0
    for (const [i, tier] of tiers.entries()) {
      if (!isPrice(tier.input) || !isPrice(tier.output) || (tier.cached.trim() && !isPrice(tier.cached))) {
        return { model, messageKey: 'Input and output prices are required and must be numbers of 0 or more' }
      }
      const limit = Math.round(Number(tier.upToK) * 1000)
      const isUnlimited = !tier.upToK.trim()
      if (isUnlimited ? i < tiers.length - 1 : !(limit > previous)) {
        return { model, messageKey: 'Input limits must increase, and only the last tier can be left unlimited' }
      }
      previous = limit
    }
  }
  return null
}

/** 只提交模型列表里还有的模型 */
export function toPriceTable(form: PriceForm, models: string[]): PriceTable {
  const table: PriceTable = {}
  for (const model of models) {
    const tiers = form[model] ?? []
    if (tiers.every(isBlank)) continue
    table[model] = tiers.map((tier) => ({
      up_to: tier.upToK.trim() ? Math.round(Number(tier.upToK) * 1000) : null,
      input: Number(tier.input),
      cached: tier.cached.trim() ? Number(tier.cached) : null,
      output: Number(tier.output),
    }))
  }
  return table
}

/** 免费额度在表单里的单位是万 token，空表示没有 */
export type FreeQuotaForm = Record<string, string>
const QUOTA_UNIT = 10_000

export function toFreeQuotaForm(quotas: Record<string, { tokens: number }> | undefined): FreeQuotaForm {
  return Object.fromEntries(
    Object.entries(quotas ?? {}).map(([model, { tokens }]) => [model, tokens ? String(tokens / QUOTA_UNIT) : ''])
  )
}

export function findFreeQuotaError(form: FreeQuotaForm): string | null {
  return Object.keys(form).find((model) => form[model].trim() && !isPrice(form[model])) ?? null
}

/** 从模型列表里删掉的模型也保留额度：去掉会让它的旧记录变回全额计费 */
export function toFreeQuotas(form: FreeQuotaForm): Record<string, number> {
  return Object.fromEntries(
    Object.entries(form)
      .filter(([, value]) => value.trim())
      .map(([model, value]) => [model, Math.round(Number(value) * QUOTA_UNIT)])
  )
}

/** 模型名 → token 数 */
export type TokenMap = Record<string, number>

/** 校准余量填的是控制台上的数，可以带千分位逗号 */
const plainNumber = (value: string) => value.replaceAll(/[,，\s]/g, '')

export function findCalibrationError(form: Record<string, string>): string | null {
  return Object.keys(form).find((model) => form[model].trim() && !/^\d+$/.test(plainNumber(form[model]))) ?? null
}

export function toCalibrations(form: Record<string, string>): TokenMap {
  return Object.fromEntries(
    Object.entries(form)
      .filter(([, value]) => value.trim())
      .map(([model, value]) => [model, Number(plainNumber(value))])
  )
}
