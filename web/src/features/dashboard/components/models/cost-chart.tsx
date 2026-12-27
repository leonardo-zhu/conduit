/**
 * Conduit 新增：每个时段花了多少钱：按量付费按模型分，订阅费算在扣费当天。
 */
import { VChart } from '@visactor/react-vchart'
import { Coins } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { IconBadge } from '@/components/ui/icon-badge'
import { useTheme } from '@/context/theme-provider'
import { buildCostChartSpec } from '@/features/dashboard/lib'
import type { QuotaDataItem, SubscriptionCharge } from '@/features/dashboard/types'
import type { TimeGranularity } from '@/lib/time'
import { VCHART_OPTION } from '@/lib/vchart'

interface CostChartProps {
  data: QuotaDataItem[]
  charges: SubscriptionCharge[]
  loading?: boolean
  timeGranularity: TimeGranularity
}

export function CostChart(props: CostChartProps) {
  const { t } = useTranslation()
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'
  const [readyTheme, setReadyTheme] = useState<string>()

  useEffect(() => {
    let active = true
    void import('@visactor/vchart').then(({ ThemeManager }) => {
      if (!active) return
      ThemeManager.setCurrentTheme(isDark ? 'dark' : 'light')
      setReadyTheme(resolvedTheme)
    })
    return () => {
      active = false
    }
  }, [isDark, resolvedTheme])

  const chart = useMemo(
    () => buildCostChartSpec(props.loading ? [] : props.data, props.loading ? [] : props.charges, props.timeGranularity, t),
    [props.data, props.charges, props.loading, props.timeGranularity, t]
  )

  return (
    <div className='overflow-hidden rounded-lg border'>
      <div className='flex flex-wrap items-center gap-2 border-b px-3 py-2 sm:px-5 sm:py-3'>
        <IconBadge tone='warning' size='sm'>
          <Coins />
        </IconBadge>
        <div className='text-sm font-semibold'>{t('Spend')}</div>
        <span className='text-muted-foreground text-xs'>{t('Subscription fees count on the day they are charged')}</span>
      </div>
      <div className='h-[300px] p-1.5 sm:h-96 sm:p-2'>
        {!props.loading && chart.isEmpty && (
          <div className='text-muted-foreground flex h-full items-center justify-center text-sm'>
            {t('No spend in this period')}
          </div>
        )}
        {!props.loading && !chart.isEmpty && readyTheme === resolvedTheme && (
          <VChart
            key={`${resolvedTheme}-${props.timeGranularity}-${props.data.length}-${props.charges.length}`}
            spec={{ ...chart.spec, theme: isDark ? 'dark' : 'light' }}
            option={VCHART_OPTION}
          />
        )}
      </div>
    </div>
  )
}
