/**
 * SQLite 存储，用 Node 内置的 node:sqlite（不引入原生依赖，ARM 镜像不用编译）。
 *
 * 库文件在 CONDUIT_DATA_DIR（默认 web/.data/）下的 conduit.db。
 * 表结构用 user_version 做迁移：MIGRATIONS 只追加，不改已有的条目。
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const MIGRATIONS = [
  `CREATE TABLE passkeys (
    id            TEXT PRIMARY KEY,        -- 凭据 ID（base64url）
    public_key    BLOB NOT NULL,           -- COSE 公钥
    counter       INTEGER NOT NULL DEFAULT 0,
    transports    TEXT NOT NULL DEFAULT '[]',
    name          TEXT NOT NULL,
    device_type   TEXT NOT NULL,           -- singleDevice / multiDevice
    backed_up     INTEGER NOT NULL DEFAULT 0,
    created_at    INTEGER NOT NULL,        -- unix 秒
    last_used_at  INTEGER
  )`,
  // 应用、上游、别名、令牌、用量记录。额度单位都是 token（输入 + 输出），0 表示不限
  `CREATE TABLE apps (
    id            INTEGER PRIMARY KEY,
    slug          TEXT NOT NULL UNIQUE,    -- 应用标识，如 vita；也是别名和令牌名的前缀
    name          TEXT NOT NULL,
    status        INTEGER NOT NULL DEFAULT 1,  -- 1 启用，2 禁用
    quota         INTEGER NOT NULL DEFAULT 0,
    quota_period  TEXT NOT NULL DEFAULT 'none',  -- none 不重置 / month 每月 1 日重置
    used          INTEGER NOT NULL DEFAULT 0,    -- 当前周期已用
    period_start  INTEGER NOT NULL DEFAULT 0,    -- 当前周期开始（unix 秒），按月重置时用
    request_count INTEGER NOT NULL DEFAULT 0,
    remark        TEXT NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL
  );
  CREATE TABLE upstreams (
    id            INTEGER PRIMARY KEY,
    name          TEXT NOT NULL,
    type          INTEGER NOT NULL,        -- NewAPI 的渠道类型编号，已不用（新建固定为 1），保留列只为兼容
    base_url      TEXT NOT NULL DEFAULT '',
    key_enc       TEXT NOT NULL,           -- 用 CONDUIT_MASTER_KEY 加密，见 crypto.ts
    key_last4     TEXT NOT NULL,
    models        TEXT NOT NULL DEFAULT '[]',  -- 上游提供的模型名（JSON 数组），别名从中选
    test_model    TEXT NOT NULL DEFAULT '',
    status        INTEGER NOT NULL DEFAULT 1,  -- 1 启用，2 禁用
    remark        TEXT NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL,
    test_time     INTEGER NOT NULL DEFAULT 0,
    response_time INTEGER NOT NULL DEFAULT 0   -- 最近一次测试的耗时（毫秒）
  );
  CREATE TABLE aliases (
    id             INTEGER PRIMARY KEY,
    app_id         INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,          -- 如 vita-chat，应用之间互不影响
    upstream_id    INTEGER NOT NULL REFERENCES upstreams(id) ON DELETE RESTRICT,
    upstream_model TEXT NOT NULL,
    UNIQUE (app_id, name)
  );
  CREATE TABLE tokens (
    id            INTEGER PRIMARY KEY,
    app_id        INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    key_hash      TEXT NOT NULL UNIQUE,    -- sha256(去掉 sk- 的密钥)，明文只在创建时返回一次
    key_prefix    TEXT NOT NULL,           -- 前 4 位和后 4 位，列表里显示用
    key_last4     TEXT NOT NULL,
    status        INTEGER NOT NULL DEFAULT 1,  -- 1 启用，2 禁用（过期、额度用尽按字段现算）
    expires_at    INTEGER NOT NULL DEFAULT -1, -- -1 不过期
    quota         INTEGER NOT NULL DEFAULT 0,  -- 迁移 7 起不用
    used          INTEGER NOT NULL DEFAULT 0,
    models        TEXT NOT NULL DEFAULT '[]',  -- 迁移 7 起不用，令牌能用应用的全部别名
    allow_ips     TEXT NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX tokens_app ON tokens(app_id);
  -- 用量记录只记元数据，不记请求和响应内容。不加外键：删掉应用或令牌后记录保留
  CREATE TABLE usage_logs (
    id             INTEGER PRIMARY KEY,
    request_id     TEXT NOT NULL,
    app_id         INTEGER,
    app_slug       TEXT NOT NULL,
    token_id       INTEGER,
    token_name     TEXT NOT NULL,
    alias          TEXT NOT NULL,
    upstream_id    INTEGER,
    upstream_name  TEXT NOT NULL DEFAULT '',
    upstream_model TEXT NOT NULL DEFAULT '',
    input_tokens   INTEGER NOT NULL DEFAULT 0,
    output_tokens  INTEGER NOT NULL DEFAULT 0,
    is_stream      INTEGER NOT NULL DEFAULT 0,
    status_code    INTEGER NOT NULL DEFAULT 200,
    error          TEXT NOT NULL DEFAULT '',   -- 空表示成功
    first_token_ms INTEGER NOT NULL DEFAULT 0,
    duration_ms    INTEGER NOT NULL DEFAULT 0,
    estimated      INTEGER NOT NULL DEFAULT 0, -- 拿不到上游 usage、按收到的输出估算
    ip             TEXT NOT NULL DEFAULT '',
    created_at     INTEGER NOT NULL
  );
  CREATE INDEX usage_logs_created ON usage_logs(created_at);
  CREATE INDEX usage_logs_app ON usage_logs(app_id, created_at);
  CREATE INDEX usage_logs_token ON usage_logs(token_id, created_at);`,
  // 上游的协议：responses 原生支持 Responses API，直接透传；chat 只支持 Chat Completions，由网关转换
  `ALTER TABLE upstreams ADD COLUMN protocol TEXT NOT NULL DEFAULT 'chat';
  UPDATE upstreams SET protocol = 'responses' WHERE type = 45;`,
  // 顶栏铃铛的事件：上游异常、额度告急、错误率突增。同一类型同一对象的事件合并计数，见 events.ts
  `CREATE TABLE events (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL,           -- 事件类型，见 events.ts 的 EventKind
    level         TEXT NOT NULL,           -- warning / error
    subject_type  TEXT NOT NULL,           -- upstream / app / token
    subject_id    INTEGER NOT NULL,
    subject_name  TEXT NOT NULL,
    title         TEXT NOT NULL,
    detail        TEXT NOT NULL DEFAULT '',
    link          TEXT NOT NULL DEFAULT '', -- 后台里查看详情的页面路径
    count         INTEGER NOT NULL DEFAULT 1,
    first_at      INTEGER NOT NULL,
    last_at       INTEGER NOT NULL,
    read_at       INTEGER NOT NULL DEFAULT 0  -- 0 未读
  );
  CREATE INDEX events_subject ON events(kind, subject_type, subject_id, last_at);
  CREATE INDEX events_last ON events(last_at);`,
  // 上游提供哪些接口：Chat Completions 默认都有；Responses API 分原生（native）、由网关从 Chat 转换（convert）、
  // 不提供（none）。取代 protocol 列（保留不用），已有上游按原来的 protocol 迁移，行为不变
  `ALTER TABLE upstreams ADD COLUMN responses_mode TEXT NOT NULL DEFAULT 'none';
  UPDATE upstreams SET responses_mode = CASE protocol WHEN 'responses' THEN 'native' ELSE 'convert' END;`,
  // Anthropic 兼容地址（选填）：填了就提供 /v1/messages，直接转发到 <地址>/v1/messages，不做和 OpenAI 格式的转换。
  // 同一家的 OpenAI 和 Anthropic 接口通常是不同地址、同一个密钥
  `ALTER TABLE upstreams ADD COLUMN anthropic_base_url TEXT NOT NULL DEFAULT '';`,
  // 令牌不再单独设额度和模型白名单：额度只在应用上，令牌能用所属应用的全部别名。
  // 列保留不用（used 仍按令牌累计，看板和日志用得到）
  `UPDATE tokens SET quota = 0, models = '[]';`,
  // 服务商标识：应用可以不配别名，直接用“标识/模型名”调用（如 minimax/MiniMax-M2）。
  // 已有服务商先用名称转小写、空格换连字符，重名或为空时加上 id；不合规的在后台编辑时再改
  `ALTER TABLE upstreams ADD COLUMN slug TEXT NOT NULL DEFAULT '';
  UPDATE upstreams SET slug = lower(replace(trim(name), ' ', '-'));
  UPDATE upstreams SET slug = 'provider-' || id WHERE slug = '' OR instr(slug, '/') > 0;
  UPDATE upstreams SET slug = slug || '-' || id
    WHERE slug IN (SELECT slug FROM upstreams GROUP BY slug HAVING COUNT(*) > 1);
  CREATE UNIQUE INDEX upstreams_slug ON upstreams(slug);`,
  // 配置变更记录：后台对应用、别名、密钥、服务商、Passkey 的增删改，见 changes.ts。不加外键，对象删掉后记录保留
  `CREATE TABLE config_changes (
    id            INTEGER PRIMARY KEY,
    at            INTEGER NOT NULL,          -- unix 秒
    actor         TEXT NOT NULL DEFAULT '',  -- 登录方式：password / passkey
    ip            TEXT NOT NULL DEFAULT '',
    subject_type  TEXT NOT NULL,             -- app / alias / token / upstream / passkey
    subject_id    TEXT NOT NULL,             -- 别名记的是所属应用的 id；Passkey 的 id 是字符串
    subject_name  TEXT NOT NULL,
    action        TEXT NOT NULL,             -- create / update / delete / enable / disable / regenerate_key / copy
    changes       TEXT NOT NULL DEFAULT '[]' -- JSON：[{ label, from?, to?, time? }]
  );
  CREATE INDEX config_changes_at ON config_changes(at);
  CREATE INDEX config_changes_subject ON config_changes(subject_type, subject_id, at);`,
  // 输入里命中服务商缓存的 token 数（已包含在 input_tokens 里）。NULL 表示不知道：服务商没返回，或加这一列之前的记录
  `ALTER TABLE usage_logs ADD COLUMN cached_tokens INTEGER;`,
  // 按量付费：metered 打开的服务商按 prices（JSON：模型名 → 各档单价，见 pricing.ts）给每个请求算钱。
  // 默认不计费，订阅套餐不用管。cost 是元，NULL 表示没算过（不计费，或当时没有单价）
  `ALTER TABLE upstreams ADD COLUMN metered INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE upstreams ADD COLUMN prices TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE usage_logs ADD COLUMN cost REAL;`,
  // 服务商的订阅费用（JSON 数组，见 subscriptions.ts），扣费记录查询时按规则现算
  `ALTER TABLE upstreams ADD COLUMN subscriptions TEXT NOT NULL DEFAULT '[]';`,
  // 免费额度（JSON：模型名 → 额度和校准记录）先于计费抵扣，见 pricing.ts。list_cost 是抵扣前的标价金额，
  // cost 是实际要付的。索引用来算某个模型已经用了多少
  `ALTER TABLE upstreams ADD COLUMN free_quotas TEXT NOT NULL DEFAULT '{}';
  ALTER TABLE usage_logs ADD COLUMN list_cost REAL;
  UPDATE usage_logs SET list_cost = cost WHERE cost IS NOT NULL;
  CREATE INDEX usage_logs_upstream_model ON usage_logs(upstream_id, upstream_model, created_at);`,
]

function open(): DatabaseSync {
  const dir = path.resolve(process.env.CONDUIT_DATA_DIR || '.data')
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, 'conduit.db'))
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  return db
}

function migrate(db: DatabaseSync) {
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as {
    user_version: number
  }
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN')
    try {
      db.exec(MIGRATIONS[i])
      db.exec(`PRAGMA user_version = ${i + 1}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

// 开发时热更新会重新执行模块，连接挂在 globalThis 上避免重复打开；
// 记下已迁移到的版本，热更新后 MIGRATIONS 变长了就补跑新的迁移
const globalRef = globalThis as typeof globalThis & {
  __conduitDb?: DatabaseSync
  __conduitDbVersion?: number
}

export function db(): DatabaseSync {
  globalRef.__conduitDb ??= open()
  if (globalRef.__conduitDbVersion !== MIGRATIONS.length) {
    migrate(globalRef.__conduitDb)
    globalRef.__conduitDbVersion = MIGRATIONS.length
  }
  return globalRef.__conduitDb
}

// ---------------------------------------------------------------------------
// passkeys
// ---------------------------------------------------------------------------

export interface PasskeyRow {
  id: string
  public_key: Uint8Array
  counter: number
  transports: string
  name: string
  device_type: string
  backed_up: number
  created_at: number
  last_used_at: number | null
}

export function listPasskeys(): PasskeyRow[] {
  return db().prepare('SELECT * FROM passkeys ORDER BY created_at').all() as unknown as PasskeyRow[]
}

export function countPasskeys(): number {
  const row = db().prepare('SELECT COUNT(*) AS n FROM passkeys').get() as { n: number }
  return row.n
}

export function getPasskey(id: string): PasskeyRow | undefined {
  return db().prepare('SELECT * FROM passkeys WHERE id = ?').get(id) as PasskeyRow | undefined
}

export function insertPasskey(row: Omit<PasskeyRow, 'last_used_at'>) {
  db()
    .prepare(
      `INSERT INTO passkeys (id, public_key, counter, transports, name, device_type, backed_up, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.id,
      row.public_key,
      row.counter,
      row.transports,
      row.name,
      row.device_type,
      row.backed_up,
      row.created_at
    )
}

export function touchPasskey(id: string, counter: number, backedUp: boolean, now: number) {
  db()
    .prepare('UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ?')
    .run(counter, backedUp ? 1 : 0, now, id)
}

export function deletePasskey(id: string): boolean {
  return db().prepare('DELETE FROM passkeys WHERE id = ?').run(id).changes > 0
}

// ---------------------------------------------------------------------------
// 通用
// ---------------------------------------------------------------------------

export function transaction<T>(run: () => T): T {
  const conn = db()
  conn.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    conn.exec('COMMIT')
    return result
  } catch (error) {
    conn.exec('ROLLBACK')
    throw error
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && error.message.includes('UNIQUE constraint failed')
}

export function isForeignKeyViolation(error: unknown): boolean {
  return error instanceof Error && error.message.includes('FOREIGN KEY constraint failed')
}

export const nowSeconds = () => Math.floor(Date.now() / 1000)

export function parseJsonArray(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}
