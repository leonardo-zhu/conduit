/** Conduit 新增：金额（元）的显示。单次请求常常不到一分钱，小金额多留几位 */
export function formatCost(yuan: number): string {
  if (yuan === 0) return '¥0'
  if (yuan < 0.0001) return '<¥0.0001'
  if (yuan < 1) return `¥${yuan.toFixed(4)}`
  return `¥${yuan.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
