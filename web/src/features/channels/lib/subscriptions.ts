/** Conduit 新增：服务商表单里的订阅费用，接口格式见 server/subscriptions.ts */
export const CYCLES = ['month', 'quarter', 'year'] as const
export type SubscriptionCycle = (typeof CYCLES)[number]

export interface Subscription {
  start: string
  end: string | null
  cycle: SubscriptionCycle
  amount: number
}

export interface SubscriptionForm {
  start: string
  /** 空表示一直续费 */
  end: string
  cycle: SubscriptionCycle
  amount: string
}

export const EMPTY_SUBSCRIPTION: SubscriptionForm = { start: '', end: '', cycle: 'month', amount: '' }

export function toSubscriptionForm(list: Subscription[] | undefined): SubscriptionForm[] {
  return (list ?? []).map((s) => ({ ...s, end: s.end ?? '', amount: String(s.amount) }))
}

export function toSubscriptions(form: SubscriptionForm[]): Subscription[] {
  return form.map((s) => ({ ...s, end: s.end || null, amount: Number(s.amount) }))
}

/** 有问题时返回翻译键 */
export function findSubscriptionError(form: SubscriptionForm[]): string | null {
  for (const s of form) {
    if (!s.start || !s.amount.trim() || !(Number(s.amount) >= 0)) {
      return 'Each subscription needs a start date and an amount of 0 or more'
    }
    if (s.end && s.end <= s.start) return 'The end date must be after the start date'
  }
  return null
}
