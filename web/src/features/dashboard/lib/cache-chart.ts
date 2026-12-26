/**
 * Conduit 新增：数据看板的缓存图。
 *
 * 只算服务商返回了缓存数的请求（cache_input_tokens），没返回的不当成“没命中”。
 */
import type { QuotaDataItem } from '@/features/dashboard/types'
import { formatChartTime, type TimeGranularity } from '@/lib/time'

import { getDashboardChartColors } from './charts'

type TFunction = (key: string) => string
type Datum = Record<string, unknown>

/** 命中是重点用绿色，未命中是背景量用灰色；两种颜色在深浅色背景上都看得清 */
const HIT_COLOR = '#059669'
const MISS_COLOR = { light: '#94a3b8', dark: '#64748b' }

export function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`
}

export function buildCacheChartSpecs(
  data: QuotaDataItem[],
  granularity: TimeGranularity,
  t: TFunction,
  isDark: boolean
) {
  const times = new Map<string, number>()
  const totals = new Map<string, { hit: number; input: number }>()
  const byModel = new Map<string, { hit: number; input: number }>()
  const add = (map: typeof totals, key: string, hit: number, input: number) => {
    const prev = map.get(key) ?? { hit: 0, input: 0 }
    map.set(key, { hit: prev.hit + hit, input: prev.input + input })
  }

  for (const item of data) {
    const input = Number(item.cache_input_tokens) || 0
    if (input === 0) continue
    const hit = Number(item.cache_read_tokens) || 0
    const at = Number(item.created_at)
    const time = formatChartTime(at, granularity)
    times.set(time, Math.min(times.get(time) ?? at, at))
    add(totals, time, hit, input)
    add(byModel, `${time}\n${item.model_name || 'Unknown'}`, hit, input)
  }
  const sortedTimes = [...times].sort((a, b) => a[1] - b[1]).map(([time]) => time)

  // 颜色和同页其他图一致：按全部模型名排序取色，再留一个“其他”的位置
  const models = [...new Set(data.map((d) => d.model_name || 'Unknown'))].sort()
  const domain = [...new Set([...models, t('Other')])]

  const hitLabel = t('Cache hit')
  const missLabel = t('Cache miss')
  const tokenValues = sortedTimes.flatMap((Time) => {
    const { hit, input } = totals.get(Time)!
    return [
      { Time, Type: hitLabel, Tokens: hit, Rate: hit / input },
      { Time, Type: missLabel, Tokens: input - hit, Rate: hit / input },
    ]
  })
  const rateValues = sortedTimes.flatMap((Time) =>
    models.flatMap((Model) => {
      const stat = byModel.get(`${Time}\n${Model}`)
      return stat ? [{ Time, Model, Rate: stat.hit / stat.input }] : []
    })
  )

  const formatTokens = (value: unknown) => Math.round(Number(value) || 0).toLocaleString()
  const tokenLine = { key: (d: Datum) => d.Type, value: (d: Datum) => formatTokens(d.Tokens) }
  const rateLine = { key: (d: Datum) => d.Model, value: (d: Datum) => formatPercent(Number(d.Rate) || 0) }
  const common = {
    legends: { visible: true, selectMode: 'single' },
    background: { fill: 'transparent' },
    animation: true,
  }

  return {
    tokens: {
      ...common,
      type: 'bar',
      data: [{ id: 'cacheTokens', values: tokenValues }],
      xField: 'Time',
      yField: 'Tokens',
      seriesField: 'Type',
      stack: true,
      color: {
        type: 'ordinal',
        domain: [hitLabel, missLabel],
        range: [HIT_COLOR, isDark ? MISS_COLOR.dark : MISS_COLOR.light],
      },
      tooltip: {
        mark: { content: [tokenLine] },
        dimension: {
          content: [tokenLine],
          updateContent: (lines: { key: string; value: string; datum?: Datum }[]) => [
            { key: t('Cache Hit Rate'), value: formatPercent(Number(lines[0]?.datum?.Rate) || 0) },
            ...lines,
          ],
        },
      },
    },
    rate: {
      ...common,
      type: 'line',
      data: [{ id: 'cacheRate', values: rateValues }],
      xField: 'Time',
      yField: 'Rate',
      seriesField: 'Model',
      color: { type: 'ordinal', domain, range: getDashboardChartColors(domain.length) },
      axes: [
        {
          orient: 'left',
          min: 0,
          max: 1,
          label: { formatMethod: (value: unknown) => `${Math.round(Number(value) * 100)}%` },
        },
      ],
      tooltip: { mark: { content: [rateLine] }, dimension: { content: [rateLine] } },
    },
    isEmpty: sortedTimes.length === 0,
  }
}
