/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import {
  Coins,
  Hash,
  DatabaseZap,
  Layers,
  Percent,
  Gauge,
  Zap,
  Flame,
  TrendingUp,
  Activity,
  type LucideIcon,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { IconBadgeTone } from '@/components/ui/icon-badge'
import { safeDivide } from '@/features/dashboard/lib'
import { formatCost } from '@/lib/cost'

interface StatCardConfig {
  key: string
  title: string
  description: string
  icon: LucideIcon
  iconTone: IconBadgeTone
  /** null 表示没有数据，显示 -- */
  getValue: (stat: Record<string, number>, days?: number) => number | null
  format?: 'percent' | 'cost'
  /** 按数据替换说明文字，返回空时用 description */
  getNote?: (stat: Record<string, number>) => string | undefined
}

export function useModelStatCardsConfig(): StatCardConfig[] {
  const { t } = useTranslation()

  return [
    {
      key: 'count',
      title: t('Total Count'),
      description: t('Statistical count'),
      icon: Hash,
      iconTone: 'info',
      getValue: (stat) => stat?.rpm ?? 0,
    },
    // Conduit: 额度就是 token 数，"总额度"和"总 Token"重复；缓存写入各家基本不返回，不统计
    {
      key: 'tokens',
      title: t('Total Tokens'),
      description: t('Statistical tokens'),
      icon: Layers,
      iconTone: 'chart-4',
      getValue: (stat) => stat?.tpm ?? 0,
    },
    {
      key: 'cost',
      title: t('Spend'),
      description: t('Pay-as-you-go and subscription fees'),
      icon: Coins,
      iconTone: 'warning',
      format: 'cost',
      getValue: (stat) => stat?.cost ?? 0,
      getNote: (stat) => {
        if (stat?.unpriced) return t('{{count}} requests have no price', { count: stat.unpriced })
        if (stat?.subscriptionCost) {
          return t('Includes {{amount}} in subscriptions', { amount: formatCost(stat.subscriptionCost) })
        }
        return undefined
      },
    },
    {
      key: 'cacheRead',
      title: t('Cached Tokens'),
      description: t('Input tokens read from cache'),
      icon: DatabaseZap,
      iconTone: 'success',
      getValue: (stat) => stat?.cacheRead ?? 0,
    },
    {
      key: 'cacheHitRate',
      title: t('Cache Hit Rate'),
      description: t('Share of input tokens read from cache'),
      icon: Percent,
      iconTone: 'success',
      format: 'percent',
      getValue: (stat) =>
        stat?.cacheInput ? stat.cacheRead / stat.cacheInput : null,
    },
    {
      key: 'avgRpm',
      title: t('Average RPM'),
      description: t('Requests per minute'),
      icon: Gauge,
      iconTone: 'chart-2',
      getValue: (stat, timeRangeMinutes = 1) =>
        safeDivide(stat?.rpm ?? 0, timeRangeMinutes),
    },
    {
      key: 'avgTpm',
      title: t('Average TPM'),
      description: t('Tokens per minute'),
      icon: Zap,
      iconTone: 'warning',
      getValue: (stat, timeRangeMinutes = 1) =>
        safeDivide(stat?.tpm ?? 0, timeRangeMinutes),
    },
  ]
}

export function useSummaryCardsConfig(totals: {
  todayUsageDisplay: string
  usedDisplay: string
  requestCountDisplay: string
  monthSpendDisplay: string
  totalSpendDisplay: string
  currencyLabel: string
  currencyEnabled: boolean
}) {
  const { t } = useTranslation()

  return [
    {
      key: 'todayUsage',
      title: t('Last 24h usage'),
      value: totals.todayUsageDisplay,
      description: totals.currencyEnabled
        ? `${t('Consumed in the last 24 hours')} (${totals.currencyLabel})`
        : t('Consumed in the last 24 hours'),
      icon: Flame,
    },
    {
      key: 'usage',
      title: t('Historical Usage'),
      value: totals.usedDisplay,
      description: totals.currencyEnabled
        ? `${t('Total consumed')} (${totals.currencyLabel})`
        : t('Total consumed quota'),
      icon: TrendingUp,
    },
    {
      key: 'requests',
      title: t('Request Count'),
      value: totals.requestCountDisplay,
      description: t('Total requests made'),
      icon: Activity,
    },
    // Conduit: 花费（元），含按量付费和订阅费
    {
      key: 'spend',
      title: t('Spend this month'),
      value: totals.monthSpendDisplay,
      description: t('{{amount}} in total', { amount: totals.totalSpendDisplay }),
      icon: Coins,
    },
  ]
}
