/**
 * Conduit 新增：按模型填单价，每个模型可以按输入长度分几档。
 */
import { Plus, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

import { EMPTY_TIER, type FreeQuotaForm, type PriceForm, type TierForm } from '../../lib/prices'

interface ModelPricesProps {
  models: string[]
  value: PriceForm
  onChange: (value: PriceForm) => void
  freeQuotas: FreeQuotaForm
  onFreeQuotasChange: (value: FreeQuotaForm) => void
  /** 已保存的额度和现在的余量，有额度的模型才能校准 */
  savedQuotas: Record<string, { remaining: number }>
  calibrations: Record<string, string>
  onCalibrationsChange: (value: Record<string, string>) => void
}

const GRID = 'grid grid-cols-[repeat(4,minmax(0,1fr))_1.75rem] items-center gap-1.5'

export function ModelPrices(props: ModelPricesProps) {
  const { t } = useTranslation()
  const columns: { key: keyof TierForm; label: string; placeholder: string }[] = [
    { key: 'upToK', label: t('Input up to (K)'), placeholder: t('No limit') },
    { key: 'input', label: t('Input'), placeholder: '0' },
    { key: 'cached', label: t('Cached input'), placeholder: t('Same as input') },
    { key: 'output', label: t('Output'), placeholder: '0' },
  ]

  if (!props.models.length) {
    return <p className='text-muted-foreground text-xs'>{t('Add models above first, then fill in their prices')}</p>
  }

  return (
    <div className='space-y-4'>
      {props.models.map((model) => {
        const tiers = props.value[model]?.length ? props.value[model] : [EMPTY_TIER]
        const update = (next: TierForm[]) => props.onChange({ ...props.value, [model]: next })
        return (
          <div key={model} role='group' aria-label={model} className='space-y-1.5'>
            <div className='font-mono text-xs font-medium break-all'>{model}</div>
            <div className={`${GRID} text-muted-foreground text-[11px]`}>
              {columns.map((column) => (
                <span key={column.key}>{column.label}</span>
              ))}
            </div>
            {tiers.map((tier, index) => (
              <div key={index} className={GRID}>
                {columns.map((column) => (
                  <Input
                    key={column.key}
                    inputMode='decimal'
                    aria-label={`${model} ${column.label} ${index + 1}`}
                    placeholder={column.placeholder}
                    className='h-8 px-2 text-xs'
                    value={tier[column.key]}
                    onChange={(e) =>
                      update(tiers.map((item, i) => (i === index ? { ...item, [column.key]: e.target.value } : item)))
                    }
                  />
                ))}
                {tiers.length > 1 && (
                  <Button
                    type='button'
                    variant='ghost'
                    size='icon'
                    className='size-7'
                    aria-label={t('Remove tier')}
                    onClick={() => update(tiers.filter((_, i) => i !== index))}
                  >
                    <X className='size-3.5' />
                  </Button>
                )}
              </div>
            ))}
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <Button
                type='button'
                variant='ghost'
                size='sm'
                className='text-muted-foreground h-7 px-2 text-xs'
                onClick={() => update([...tiers, EMPTY_TIER])}
              >
                <Plus className='size-3.5' />
                {t('Add tier by input length')}
              </Button>
              <label className='text-muted-foreground flex items-center gap-1.5 text-xs'>
                {t('Free quota (10K tokens)')}
                <Input
                  inputMode='decimal'
                  aria-label={`${model} ${t('Free quota (10K tokens)')}`}
                  placeholder={t('None')}
                  className='text-foreground h-8 w-20 px-2 text-xs'
                  value={props.freeQuotas[model] ?? ''}
                  onChange={(e) => props.onFreeQuotasChange({ ...props.freeQuotas, [model]: e.target.value })}
                />
              </label>
            </div>
            {props.savedQuotas[model] && (
              <div className='text-muted-foreground flex flex-wrap items-center justify-between gap-2 text-xs'>
                <span>
                  {t('{{tokens}} free tokens left by our count', {
                    tokens: props.savedQuotas[model].remaining.toLocaleString('en-US'),
                  })}
                </span>
                <label className='flex items-center gap-1.5'>
                  {t('Correct to')}
                  <Input
                    inputMode='numeric'
                    aria-label={`${model} ${t('Correct to')}`}
                    placeholder={t("Provider's number")}
                    className='text-foreground h-8 w-32 px-2 text-xs'
                    value={props.calibrations[model] ?? ''}
                    onChange={(e) => props.onCalibrationsChange({ ...props.calibrations, [model]: e.target.value })}
                  />
                </label>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
