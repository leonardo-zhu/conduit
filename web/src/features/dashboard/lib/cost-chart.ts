/**
 * Conduit 新增：数据看板的花费图，按时段堆叠各模型的金额（元）。
 */
import type { QuotaDataItem } from '@/features/dashboard/types'
import { formatCost } from '@/lib/cost'
import { formatChartTime, type TimeGranularity } from '@/lib/time'

import { getDashboardChartColors } from './charts'

type TFunction = (key: string) => string
type Datum = Record<string, unknown>

export function buildCostChartSpec(data: QuotaDataItem[], granularity: TimeGranularity, t: TFunction) {
  const cells = new Map<string, { Time: string; Model: string; Cost: number; at: number }>()
  for (const item of data) {
    const cost = Number(item.cost) || 0
    if (cost === 0) continue
    const at = Number(item.created_at)
    const Time = formatChartTime(at, granularity)
    const Model = item.model_name || 'Unknown'
    const key = `${Time}\n${Model}`
    const cell = cells.get(key) ?? { Time, Model, Cost: 0, at }
    cells.set(key, { ...cell, Cost: cell.Cost + cost, at: Math.min(cell.at, at) })
  }
  const values = [...cells.values()].sort((a, b) => a.at - b.at)

  // 颜色和同页其他图一致：按全部模型名排序取色，再留一个“其他”的位置
  const models = [...new Set(data.map((d) => d.model_name || 'Unknown'))].sort()
  const domain = [...new Set([...models, t('Other')])]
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
      color: { type: 'ordinal', domain, range: getDashboardChartColors(domain.length) },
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
