/**
 * Conduit 新增：数据看板的花费图，按时段堆叠各模型的金额（元）。
 */
import type { QuotaDataItem, SubscriptionCharge } from '@/features/dashboard/types'
import { formatCost } from '@/lib/cost'
import { formatChartTime, type TimeGranularity } from '@/lib/time'

import { getDashboardChartColors } from './charts'

type TFunction = (key: string) => string
type Datum = Record<string, unknown>

/** 订阅费不是模型，用中性色和模型的颜色区分开 */
const SUBSCRIPTION_COLORS = ['#64748b', '#a8a29e', '#475569']

export function buildCostChartSpec(
  data: QuotaDataItem[],
  charges: SubscriptionCharge[],
  granularity: TimeGranularity,
  t: TFunction
) {
  const cells = new Map<string, { Time: string; Model: string; Cost: number; at: number }>()
  const add = (Model: string, at: number, cost: number) => {
    if (cost === 0) return
    const Time = formatChartTime(at, granularity)
    const key = `${Time}\n${Model}`
    const cell = cells.get(key) ?? { Time, Model, Cost: 0, at }
    cells.set(key, { ...cell, Cost: cell.Cost + cost, at: Math.min(cell.at, at) })
  }
  const chargeName = (charge: SubscriptionCharge) => `${charge.upstream_name} · ${t('Subscription')}`
  for (const item of data) add(item.model_name || 'Unknown', Number(item.created_at), Number(item.cost) || 0)
  for (const charge of charges) add(chargeName(charge), charge.created_at, charge.cost)
  const values = [...cells.values()].sort((a, b) => a.at - b.at)

  // 颜色和同页其他图一致：按全部模型名排序取色，再留一个“其他”的位置
  const models = [...new Set(data.map((d) => d.model_name || 'Unknown'))].sort()
  const modelDomain = [...new Set([...models, t('Other')])]
  const palette = getDashboardChartColors(modelDomain.length)
  const subscriptions = [...new Set(charges.map(chargeName))]
  const domain = [...modelDomain, ...subscriptions]
  const range = [
    ...modelDomain.map((_, i) => palette[i % palette.length]),
    ...subscriptions.map((_, i) => SUBSCRIPTION_COLORS[i % SUBSCRIPTION_COLORS.length]),
  ]
  const line = { key: (d: Datum) => d.Model, value: (d: Datum) => formatCost(Number(d.Cost) || 0) }

  return {
    isEmpty: values.length === 0,
    spec: {
      type: 'bar',
      data: [{ id: 'cost', values }],
      xField: 'Time',
      yField: 'Cost',
      seriesField: 'Model',
      stack: true,
      color: { type: 'ordinal', domain, range },
      legends: { visible: true, selectMode: 'single' },
      background: { fill: 'transparent' },
      animation: true,
      axes: [{ orient: 'left', label: { formatMethod: (value: unknown) => `¥${Number(value)}` } }],
      tooltip: {
        mark: { content: [line] },
        dimension: {
          content: [line],
          updateContent: (lines: { key: string; value: string; datum?: Datum }[]) => [
            {
              key: t('Total'),
              value: formatCost(lines.reduce((sum, l) => sum + (Number(l.datum?.Cost) || 0), 0)),
            },
            ...lines,
          ],
        },
      },
    },
  }
}
