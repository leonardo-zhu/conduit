/**
 * 请求结束后记账：写一条用量记录，同时给令牌和应用扣额度。
 *
 * 单进程，一个 SQLite 事务里完成，同一令牌的并发请求不会少扣。
 * 只记请求到达上游之后的结果；鉴权、额度不足等在网关就被拒绝的请求不记。
 * 记完再做异常检测（alerts.ts），有问题记事件。
 */
import { db, nowSeconds, transaction } from '../db'
import { afterFreeQuota, costOf, parseFreeQuotas, parsePriceTable, remainingQuota } from '../pricing'
import { checkAfterRequest } from './alerts'
import type { GatewayAuth, RouteTarget } from './context'

/**
 * 错误信息最多存这么多字。服务商的报错正文常带很长的链接（方舟订阅过期的报错有 300 多字），
 * 原来各处截到 300 字，message 会断在半句；错误日志很少，多存一些不占地方。
 */
const ERROR_TEXT_LIMIT = 2000

export interface UsageEntry {
  requestId: string
  auth: GatewayAuth
  target: RouteTarget
  isStream: boolean
  statusCode: number
  /** 空字符串表示成功 */
  error: string
  inputTokens: number
  outputTokens: number
  /** 输入里命中服务商缓存的部分，服务商没返回时不填 */
  cachedTokens?: number
  estimated: boolean
  firstTokenMs: number
  durationMs: number
  ip: string
}

export function recordUsage(input: UsageEntry) {
  const entry = { ...input, error: input.error.slice(0, ERROR_TEXT_LIMIT) }
  const charge = entry.inputTokens + entry.outputTokens
  const { upstream, upstreamModel } = entry.target
  const listCost = upstream.metered
    ? costOf(parsePriceTable(upstream.prices)[upstreamModel], {
        input: entry.inputTokens,
        output: entry.outputTokens,
        cached: entry.cachedTokens ?? null,
      })
    : null
  const now = nowSeconds()
  const quota = parseFreeQuotas(upstream.free_quotas)[upstreamModel]
  transaction(() => {
    const cost =
      listCost === null
        ? null
        : afterFreeQuota(listCost, charge, remainingQuota(upstream.id, upstreamModel, quota))
    db()
      .prepare(
        `INSERT INTO usage_logs (request_id, app_id, app_slug, token_id, token_name, alias, upstream_id, upstream_name,
           upstream_model, input_tokens, output_tokens, is_stream, status_code, error, first_token_ms, duration_ms,
           estimated, ip, created_at, cached_tokens, cost, list_cost)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.requestId,
        entry.auth.app.id,
        entry.auth.app.slug,
        entry.auth.token.id,
        entry.auth.token.name,
        entry.target.alias,
        entry.target.upstream.id,
        entry.target.upstream.name,
        entry.target.upstreamModel,
        entry.inputTokens,
        entry.outputTokens,
        entry.isStream ? 1 : 0,
        entry.statusCode,
        entry.error,
        entry.firstTokenMs,
        entry.durationMs,
        entry.estimated ? 1 : 0,
        entry.ip,
        now,
        entry.cachedTokens ?? null,
        cost,
        listCost
      )
    db()
      .prepare('UPDATE tokens SET used = used + ?, last_used_at = ? WHERE id = ?')
      .run(charge, now, entry.auth.token.id)
    db()
      .prepare('UPDATE apps SET used = used + ?, request_count = request_count + ? WHERE id = ?')
      .run(charge, entry.error ? 0 : 1, entry.auth.app.id)
  })
  checkAfterRequest({ auth: entry.auth, target: entry.target, statusCode: entry.statusCode, error: entry.error, charge })
}

/**
 * 拿不到上游 usage 时的粗略估算：按字符数折算，中英文混合大约 2 个字符一个 token。
 * 记录上会标“估算”，以上游控制台的账单为准。
 */
export function estimateTokens(chars: number): number {
  return Math.ceil(chars / 2)
}
