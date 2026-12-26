#!/usr/bin/env node
/**
 * 一次性脚本：给加 cached_tokens 列之前的 OpenClaw 用量记录补上缓存命中数。
 *
 * Conduit 当时没存，但 OpenClaw 的会话记录里有每次调用的 usage。分两步，因为两边在不同的容器里：
 *
 *   node scripts/backfill-cached-tokens.mjs extract <OpenClaw 的 agents 目录> > cached.jsonl
 *   node scripts/backfill-cached-tokens.mjs import cached.jsonl            # 预览
 *   node scripts/backfill-cached-tokens.mjs import cached.jsonl --apply    # 写入，一个事务
 *
 * extract 只输出别名、时间和 token 数，不含对话内容。
 * import 按别名、输入、输出 token 数都相等且时间相差不超过 60 秒来匹配；有多个候选的跳过，不猜。
 * 只改 cached_tokens 为 NULL 的成功记录，不动额度，可以重复运行。写之前先备份 conduit.db。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const APP = 'openclaw'
const PROVIDER = 'conduit' // openclaw.json 里指向 Conduit 的服务商名
const MAX_SECONDS = 60

const [mode, source, flag] = process.argv.slice(2)
if (!['extract', 'import'].includes(mode) || !source || !existsSync(source) || (flag && flag !== '--apply')) {
  console.error('用法：backfill-cached-tokens.mjs extract <agents 目录> | import <cached.jsonl> [--apply]')
  process.exit(1)
}
if (mode === 'extract') extract(source)
else importSamples(source, flag === '--apply')

function extract(agentsDir) {
  const seen = new Set() // 会话重置、压缩时同一条消息会出现在多个文件里
  for (const agent of readdirSync(agentsDir)) {
    const dir = path.join(agentsDir, agent, 'sessions')
    if (!existsSync(dir)) continue
    for (const file of readdirSync(dir)) {
      if (!file.includes('.jsonl') || file.includes('trajectory')) continue
      for (const line of readFileSync(path.join(dir, file), 'utf8').split('\n')) {
        if (!line.includes('"usage"')) continue
        let entry
        try {
          entry = JSON.parse(line)
        } catch {
          continue
        }
        const { message } = entry
        const usage = message?.usage
        if (message?.role !== 'assistant' || message.provider !== PROVIDER || !usage) continue
        const cached = usage.cacheRead ?? 0
        // OpenClaw 的 input 不含缓存部分
        const input = (usage.input ?? 0) + cached + (usage.cacheWrite ?? 0)
        const key = `${entry.id} ${entry.timestamp}`
        if (!input || seen.has(key)) continue
        seen.add(key)
        const at = Math.round(Date.parse(entry.timestamp) / 1000)
        console.log(JSON.stringify({ alias: message.model, at, input, output: usage.output ?? 0, cached }))
      }
    }
  }
}

function importSamples(file, apply) {
  const dbPath = path.resolve(process.env.CONDUIT_DATA_DIR || '.data', 'conduit.db')
  if (!existsSync(dbPath)) {
    console.error(`找不到 ${dbPath}，用 CONDUIT_DATA_DIR 指定数据目录`)
    process.exit(1)
  }
  const samples = new Map()
  const keyOf = (alias, input, output) => `${alias} ${input} ${output}`
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    const s = JSON.parse(line)
    const key = keyOf(s.alias, s.input, s.output)
    samples.set(key, [...(samples.get(key) ?? []), s])
  }

  const db = new DatabaseSync(dbPath, { readOnly: !apply })
  db.exec('PRAGMA busy_timeout = 5000')
  const rows = db
    .prepare(
      `SELECT id, alias, input_tokens, output_tokens, created_at FROM usage_logs
       WHERE app_slug = ? AND error = '' AND estimated = 0 AND cached_tokens IS NULL`
    )
    .all(APP)
  const near = (a, b) => Math.abs(a - b) <= MAX_SECONDS
  const rowsByKey = Map.groupBy(rows, (r) => keyOf(r.alias, r.input_tokens, r.output_tokens))
  const matched = []
  let missing = 0
  let ambiguous = 0
  for (const row of rows) {
    const key = keyOf(row.alias, row.input_tokens, row.output_tokens)
    const candidates = (samples.get(key) ?? []).filter((s) => near(s.at, row.created_at))
    const rivals = rowsByKey.get(key).filter((r) => near(r.created_at, row.created_at))
    if (candidates.length === 0) missing += 1
    else if (candidates.length > 1 || rivals.length > 1) ambiguous += 1
    else matched.push({ id: row.id, input: row.input_tokens, cached: candidates[0].cached })
  }
  const sum = (field) => matched.reduce((total, m) => total + m[field], 0)
  const rate = matched.length ? ((sum('cached') / sum('input')) * 100).toFixed(1) : '0'
  console.log(`待补 ${rows.length} 条：匹配 ${matched.length}，找不到 ${missing}，有歧义跳过 ${ambiguous}；命中率 ${rate}%`)
  if (!apply) return console.log('这是预览，加 --apply 才写入')

  const update = db.prepare('UPDATE usage_logs SET cached_tokens = ? WHERE id = ? AND cached_tokens IS NULL')
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const m of matched) update.run(m.cached, m.id)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
  console.log(`已写入 ${matched.length} 条`)
}
