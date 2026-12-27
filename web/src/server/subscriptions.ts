/**
 * 服务商的订阅费用（套餐）：和按 token 计费无关，按周期固定扣费。一个服务商可以有多段，
 * 比如前两个月优惠价、之后原价；中途停过、换过周期也各写一段。
 *
 * 只存规则，扣费记录查询时现算：从开始日期起每个周期扣一次，算在扣费当天，不摊到每一天。
 * 日期按服务器时区（生产设了 TZ=Asia/Shanghai），和应用额度按月重置一致。
 */
import { db } from './db'

const CYCLE_MONTHS = { month: 1, quarter: 3, year: 12 } as const
export type SubscriptionCycle = keyof typeof CYCLE_MONTHS

const CYCLE_LABELS: Record<SubscriptionCycle, string> = { month: '每月', quarter: '每季', year: '每年' }

export interface Subscription {
  /** 第一次扣费的日期，YYYY-MM-DD */
  start: string
  /** 到期日期，这天起不再扣费；null 表示一直续费 */
  end: string | null
  cycle: SubscriptionCycle
  /** 每个周期多少元 */
  amount: number
}

export interface SubscriptionCharge {
  upstream_id: number
  upstream_name: string
  /** 扣费当天零点，unix 秒 */
  created_at: number
  cost: number
}

export function parseSubscriptions(json: string): Subscription[] {
  try {
    const value: unknown = JSON.parse(json)
    return Array.isArray(value) ? (value as Subscription[]) : []
  } catch {
    return []
  }
}

/** 第 months 个月后的同一天零点；那个月没有这一天时取月底（1 月 31 日 → 2 月 28 日） */
function dayAfterMonths(date: string, months: number): Date {
  const [year, month, day] = date.split('-').map(Number)
  const lastDay = new Date(year, month + months, 0).getDate()
  return new Date(year, month - 1 + months, Math.min(day, lastDay))
}

const pad = (n: number) => String(n).padStart(2, '0')

function isDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  return value === `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function readSubscriptions(value: unknown): { subscriptions: Subscription[] } | { error: string } {
  if (!Array.isArray(value)) return { error: '订阅费用格式不对' }
  const subscriptions: Subscription[] = []
  for (const item of value as Partial<Subscription>[]) {
    const end = item?.end || null
    if (!isDate(item?.start) || (end !== null && !isDate(end))) return { error: '订阅的日期不对' }
    if (end !== null && end <= item.start) return { error: '订阅的到期日期要晚于开始日期' }
    if (!item.cycle || !Object.hasOwn(CYCLE_MONTHS, item.cycle)) return { error: '订阅周期只能是月、季或年' }
    if (typeof item.amount !== 'number' || !Number.isFinite(item.amount) || item.amount < 0) {
      return { error: '订阅金额要填不小于 0 的数字' }
    }
    subscriptions.push({ start: item.start, end, cycle: item.cycle, amount: item.amount })
  }
  return { subscriptions: subscriptions.sort((a, b) => a.start.localeCompare(b.start)) }
}

/** 变更记录里的写法，如“每月 ¥9.9（2026-10-23 至 2026-12-23）” */
export function describeSubscriptions(list: Subscription[]): string {
  return list
    .map((s) => `${CYCLE_LABELS[s.cycle]} ¥${s.amount}（${s.start} ${s.end ? `至 ${s.end}` : '起'}）`)
    .join('；')
}

/** [from, to]（unix 秒）之间已经发生的扣费，将来的不算 */
export function listCharges(from: number, to: number, upstreamId?: number): SubscriptionCharge[] {
  const until = Math.min(to, Date.now() / 1000)
  const rows = db()
    .prepare(`SELECT id, name, subscriptions FROM upstreams WHERE subscriptions <> '[]' ORDER BY id`)
    .all() as { id: number; name: string; subscriptions: string }[]
  const charges: SubscriptionCharge[] = []
  for (const row of rows) {
    if (upstreamId && row.id !== upstreamId) continue
    for (const sub of parseSubscriptions(row.subscriptions)) {
      const end = sub.end ? dayAfterMonths(sub.end, 0).getTime() / 1000 : Infinity
      for (let n = 0; ; n++) {
        const at = dayAfterMonths(sub.start, n * CYCLE_MONTHS[sub.cycle]).getTime() / 1000
        if (at >= end || at > until) break
        if (at >= from) charges.push({ upstream_id: row.id, upstream_name: row.name, created_at: at, cost: sub.amount })
      }
    }
  }
  return charges.sort((a, b) => a.created_at - b.created_at)
}
