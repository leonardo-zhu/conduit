/**
 * Conduit 新增：服务商的订阅费用，可以有多段（如优惠期和原价）。
 */
import { Plus, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'

import { CYCLES, EMPTY_SUBSCRIPTION, type SubscriptionCycle, type SubscriptionForm } from '../../lib/subscriptions'

interface SubscriptionFeesProps {
  value: SubscriptionForm[]
  onChange: (value: SubscriptionForm[]) => void
}

export function SubscriptionFees(props: SubscriptionFeesProps) {
  const { t } = useTranslation()
  const labels: Record<SubscriptionCycle, string> = {
    month: t('Every month'),
    quarter: t('Every quarter'),
    year: t('Every year'),
  }
  const update = (index: number, patch: Partial<SubscriptionForm>) =>
    props.onChange(props.value.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  const field = 'min-w-0 space-y-1'
  const caption = 'text-muted-foreground block text-[11px]'

  return (
    <div className='space-y-3'>
      {props.value.map((item, index) => (
        <div
          key={index}
          role='group'
          aria-label={`${t('Subscription fee')} ${index + 1}`}
          className='grid grid-cols-[1fr_1fr_1.75rem] items-end gap-1.5 sm:grid-cols-[6.5rem_5.5rem_1fr_1fr_1.75rem]'
        >
          <label className={field}>
            <span className={caption}>{t('Billing cycle')}</span>
            <NativeSelect
              className='w-full'
              size='sm'
              value={item.cycle}
              onChange={(e) => update(index, { cycle: e.target.value as SubscriptionCycle })}
            >
              {CYCLES.map((cycle) => (
                <NativeSelectOption key={cycle} value={cycle}>
                  {labels[cycle]}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
          <label className={`${field} col-span-2 sm:col-span-1`}>
            <span className={caption}>{t('Amount (yuan)')}</span>
            <Input
              inputMode='decimal'
              className='h-8 px-2 text-xs'
              value={item.amount}
              onChange={(e) => update(index, { amount: e.target.value })}
            />
          </label>
          <label className={field}>
            <span className={caption}>{t('First payment')}</span>
            <Input
              type='date'
              className='h-8 px-2 text-xs'
              value={item.start}
              onChange={(e) => update(index, { start: e.target.value })}
            />
          </label>
          <label className={field}>
            <span className={caption}>{t('Ends on (empty if it renews)')}</span>
            <Input
              type='date'
              className='h-8 px-2 text-xs'
              value={item.end}
              onChange={(e) => update(index, { end: e.target.value })}
            />
          </label>
          <Button
            type='button'
            variant='ghost'
            size='icon'
            className='size-7'
            aria-label={t('Remove subscription fee')}
            onClick={() => props.onChange(props.value.filter((_, i) => i !== index))}
          >
            <X className='size-3.5' />
          </Button>
        </div>
      ))}
      <Button
        type='button'
        variant='outline'
        size='sm'
        onClick={() => props.onChange([...props.value, EMPTY_SUBSCRIPTION])}
      >
        <Plus className='size-3.5' />
        {t('Add subscription fee')}
      </Button>
    </div>
  )
}
