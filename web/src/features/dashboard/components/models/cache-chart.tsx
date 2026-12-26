/**
 * Conduit 新增：每个时段的缓存命中情况。默认看命中 / 未命中的输入 token，可以切到各模型的命中率。
 */
import { VChart } from '@visactor/react-vchart'
import { DatabaseZap } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { IconBadge } from '@/components/ui/icon-badge'
import { useTheme } from '@/context/theme-provider'
import { buildCacheChartSpecs } from '@/features/dashboard/lib'
import type { CacheChartView, QuotaDataItem } from '@/features/dashboard/types'
import type { TimeGranularity } from '@/lib/time'
import { VCHART_OPTION } from '@/lib/vchart'

interface CacheChartProps {
  data: QuotaDataItem[]
  loading?: boolean
  timeGranularity: TimeGranularity
}

const VIEWS: { value: CacheChartView; labelKey: string }[] = [
  { value: 'tokens', labelKey: 'By tokens' },
  { value: 'rate', labelKey: 'By hit rate' },
]

export function CacheChart(props: CacheChartProps) {
  const { t } = useTranslation()
  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === 'dark'
  const [view, setView] = useState<CacheChartView>('tokens')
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

  const specs = useMemo(
    () => buildCacheChartSpecs(props.loading ? [] : props.data, props.timeGranularity, t, isDark),
    [props.data, props.loading, props.timeGranularity, t, isDark]
  )

  return (
    <div className='overflow-hidden rounded-lg border'>
      <div className='flex w-full flex-col gap-1.5 border-b px-3 py-2 sm:gap-3 sm:px-5 sm:py-3 lg:flex-row lg:items-center lg:justify-between'>
        <div className='flex flex-wrap items-center gap-2'>
          <IconBadge tone='success' size='sm'>
            <DatabaseZap />
          </IconBadge>
          <div className='text-sm font-semibold'>{t('Cache Usage')}</div>
          <span className='text-muted-foreground text-xs'>
            {t('Requests without cache data are excluded')}
          </span>
        </div>
        <div className='bg-muted/60 inline-flex h-7 w-full overflow-x-auto rounded-lg border p-0.5 sm:h-8 sm:w-auto'>
          {VIEWS.map((item) => (
            <button
              key={item.value}
              type='button'
              aria-pressed={view === item.value}
              onClick={() => setView(item.value)}
              className={`inline-flex shrink-0 items-center rounded-md px-3 text-xs font-medium transition-colors ${
                view === item.value
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {t(item.labelKey)}
            </button>
          ))}
        </div>
      </div>
      <div className='h-[300px] p-1.5 sm:h-96 sm:p-2'>
        {!props.loading && specs.isEmpty && (
          <div className='text-muted-foreground flex h-full items-center justify-center text-sm'>
            {t('No cache data in this period')}
          </div>
        )}
        {!props.loading && !specs.isEmpty && readyTheme === resolvedTheme && (
          <VChart
            key={`${view}-${resolvedTheme}-${props.timeGranularity}-${props.data.length}`}
            spec={{ ...specs[view], theme: isDark ? 'dark' : 'light' }}
            option={VCHART_OPTION}
          />
        )}
      </div>
    </div>
  )
}
