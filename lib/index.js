// ArkBox · DeepSeek Harness 插件：Host 半边
// 1. 三工具（lib/tools.js）：login 扫码 / sync 同步统计 / report 海报·HTML
// 2. /arkbox/api/*      面板 JSON API（状态、登录控制、作品清单）——只派生数据，凭证绝不进路由
// 3. /arkbox/qr.png     登录二维码（一次性 scanId，不含凭证）
// 4. /arkbox/reports/*  报告/海报文件（safeFile 防穿越 + .html/.png 白名单）
// 5. /arkbox/           面板静态页（panel/）
// 6. systemPrompt 段注入使用口径与工具说明（config.systemPrompt === false 可关）
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { deleteWorkFiles, listReports, listWorks, readStatsFor, readTerraFor, AVATARS_DIR, REPORTS_DIR, reportKind } from './cache.js'
import { localAuthInfo, loginCancel, loginStart, loginState, waitForQr, QR_PATH } from './login.js'
import { pythonInfo, runHelper } from './runner.js'
import { reportStart, syncStart, syncState } from './sync.js'
import { BANNERS_DIR, bannerFor } from './banners.js'
import { pyBootstrapState, startPyBootstrap } from './pybootstrap.js'
import { TOOLS } from './tools.js'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PANEL = join(ROOT, 'panel')
const BASE = '/arkbox'
const QR_ABS = QR_PATH

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.woff2': 'font/woff2',
}

export const name = 'arkbox'
export const inject = ['webServer', 'tools']

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}
function notFound(res) {
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
  res.end('not found')
}

// 只在 dir 里面找文件：拒绝 ..、点文件和目录外符号链接（照 guizang 实战范式）
function safeFile(dir, rel) {
  if (!dir || rel.split('/').some((p) => p.startsWith('.'))) return null
  let base
  try { base = realpathSync(dir) } catch { return null }
  const file = normalize(join(base, rel))
  if (!file.startsWith(base + sep) || !existsSync(file)) return null
  const real = realpathSync(file)
  return real.startsWith(base + sep) && statSync(real).isFile() ? real : null
}

function serveFile(req, res, file, { noStore = false } = {}) {
  const type = MIME[extname(file).toLowerCase()] || 'application/octet-stream'
  res.writeHead(200, {
    'content-type': type,
    'content-length': statSync(file).size,
    // 面板 HTML/CSS/JS 禁用缓存：避免 dsh-app:// 自定义协议下插件更新后仍渲染旧界面
    'cache-control': noStore ? 'no-store, must-revalidate' : 'no-cache',
  })
  if (req.method === 'HEAD') return res.end()
  createReadStream(file).pipe(res)
}

// 只接受同源页面发来的 JSON（method/content-type/Origin/16KB 上限）
function readJson(req, max = 16 * 1024) {
  return new Promise((resolve, reject) => {
    const origin = req.headers.origin
    if (req.method !== 'POST') return reject(Object.assign(new Error('method'), { status: 405 }))
    if (!/^application\/json\b/.test(req.headers['content-type'] || '')) return reject(Object.assign(new Error('type'), { status: 415 }))
    if (origin && origin.replace(/^https?:\/\//, '') !== req.headers.host) return reject(Object.assign(new Error('origin'), { status: 403 }))
    let size = 0
    const chunks = []
    req.on('data', (c) => { size += c.length; if (size > max) req.destroy(); else chunks.push(c) })
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) } catch (e) { reject(Object.assign(e, { status: 400 })) } })
    req.on('error', reject)
  })
}

function manifest() {
  try { return JSON.parse(readFileSync(join(ROOT, 'core', 'MANIFEST.json'), 'utf8')) } catch { return null }
}

function pluginVersion() {
  try { return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version } catch { return '0.0.0' }
}

// 离线状态：本地凭证 + 档案覆盖（dsh_status.py status，纯本地不联网，~100ms）
async function arkboxStatus() {
  try {
    const r = await runHelper('dsh_status.py', ['status'], { timeoutMs: 8_000 })
    if (r.code === 0) return JSON.parse(r.stdout)
  } catch { /* 探测失败不阻断，降级返回 */ }
  return null
}

async function collectStatus() {
  const st = await arkboxStatus()
  const local = localAuthInfo()
  // Python 探测失败时回退到 Node 本地凭证检查，绝不因运行时抖动把已登录用户踢回扫码页
  const rawAuth = st?.auth || local
  const uid = rawAuth.uid || local.uid || ''
  // UID 只在 Host 内部用于隔离缓存，绝不随 /api/status 下发给浏览器
  const { uid: _omit, ...auth } = rawAuth
  const stats = readStatsFor(uid, auth.nick)
  const terra = readTerraFor(uid, auth.nick)
  return {
    version: pluginVersion(),
    manifest: manifest() && { commit: manifest().source_commit, synced_at: manifest().synced_at },
    python: pythonInfo(),
    auth,
    needsSync: Boolean(auth.logged_in && auth.healthy !== false && !stats),
    archive: st?.archive || null,
    stats,
    terra,
    reports: listReports().map((r) => ({ ...r, kind: reportKind(r.file) })),
    works: listWorks(),
    login: loginState(),
    sync: syncState(),
  }
}

const PROMPT_TEXT = [
  'ArkBox（明日方舟寻访档案）插件已装：',
  '- 用户提到明日方舟/寻访/抽卡/垫刀/海报时，用 arkbox_sync 同步统计，用 arkbox_report 出海报 PNG / HTML 报告；未登录先 arkbox_login（二维码直出对话，亦在侧栏「ArkBox」面板显示）。',
  '- 口径铁律：首段=档案内可见值（可能承接档案外垫抽）；「优于约 X%」= 同段数理论样本分位（2% 基础/50 抽后递增/99 硬保底模型），禁止说成全服排名；池内垫抽按池独立不跨池合并，不要把各池垫抽相加成一个总保底数误导玩家。',
  '- 分享产物（海报/HTML）不含 UID；凭证仅存本机 ~/.arkbox/，绝不外发、不经任何路由。',
  '- 网络出口仅：as.hypergryph.com、binding-api-account-prod.hypergryph.com、ak.hypergryph.com、zonai.skland.com、weedy.prts.wiki、raw.githubusercontent.com、cdn.jsdelivr.net。',
].join('\n')

export function apply(ctx, config) {
  for (const tool of TOOLS) ctx.tools.register(tool)

  // 口径注入（cordis patch config 里 systemPrompt: false 可关闭；探测失败 fail-open）
  if (config?.systemPrompt !== false) {
    try {
      ctx.systemPrompt?.section?.({ name: 'arkbox', order: 60, text: PROMPT_TEXT })
    } catch (e) {
      console.warn('[arkbox] systemPrompt 注入失败（不影响工具与页面）:', e?.message || e)
    }
  }

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: BASE,
      async handler(req, res) {
        const url = new URL(req.url || '/', 'http://x')
        const rest = decodeURIComponent(url.pathname.slice(BASE.length)) || '/'

        if (rest === '/api/status') return sendJson(res, 200, await collectStatus())
        if (rest === '/api/pybootstrap') return sendJson(res, 200, pyBootstrapState())
        if (rest === '/api/pybootstrap/start') {
          try {
            await readJson(req)
            return sendJson(res, 200, { ok: true, ...pyBootstrapState(), ...(await startPyBootstrap()) })
          } catch (e) {
            return sendJson(res, 200, { ok: false, error: e.message, ...pyBootstrapState() })
          }
        }
        if (rest === '/api/banner') {
          const pool = url.searchParams.get('pool') || ''
          return sendJson(res, 200, await bannerFor(pool))
        }

        if (rest === '/api/login/start') {
          try {
            const body = await readJson(req)
            const { already, alreadyLoggedIn, nick } = loginStart({ force: body?.force === true })
            // 等二维码 PNG 落盘再返回（通常 <1s），前端首帧即可展示，无需手动点重新生成
            if (!alreadyLoggedIn) await waitForQr(8000)
            return sendJson(res, 200, { ok: true, already, alreadyLoggedIn, nick, ...loginState() })
          } catch (e) {
            return sendJson(res, e.status || 500, { ok: false, error: e.message })
          }
        }
        if (rest === '/api/login/status') return sendJson(res, 200, loginState())
        if (rest === '/api/auth/check') {
          try {
            await readJson(req)
            const r = await runHelper('dsh_status.py', ['check-auth'], { timeoutMs: 25_000 })
            if (r.code === 0) return sendJson(res, 200, { ok: true, ...JSON.parse(r.stdout) })
            const { uid: _omit, ...safeAuth } = localAuthInfo()
            return sendJson(res, 200, { ok: false, auth: safeAuth })
          } catch (e) {
            return sendJson(res, e.status || 500, { ok: false, error: e.message })
          }
        }
        if (rest === '/api/sync/status') return sendJson(res, 200, syncState())
        if (rest === '/api/sync/start') {
          try {
            const body = await readJson(req)
            const { already } = syncStart({ pool: typeof body?.pool === 'string' ? body.pool : null })
            return sendJson(res, 200, { ok: true, already, ...syncState() })
          } catch (e) {
            return sendJson(res, e.status || 500, { ok: false, error: e.message })
          }
        }
        if (rest === '/api/report/start') {
          try {
            const body = await readJson(req)
            const { already } = reportStart({ kind: body?.kind, theme: body?.theme, pool: body?.pool || null })
            return sendJson(res, 200, { ok: true, already, ...syncState() })
          } catch (e) {
            return sendJson(res, e.status || 500, { ok: false, error: e.message })
          }
        }
        if (rest === '/api/works/delete') {
          try {
            const body = await readJson(req)
            const deleted = deleteWorkFiles(body?.files)
            return sendJson(res, 200, { ok: true, deleted, works: listWorks() })
          } catch (e) {
            return sendJson(res, e.status || 500, { ok: false, error: e.message })
          }
        }
        if (rest === '/api/login/cancel') {
          try {
            await readJson(req)
            return sendJson(res, 200, { ok: loginCancel(), ...loginState() })
          } catch (e) {
            return sendJson(res, e.status || 500, { ok: false, error: e.message })
          }
        }

        if (rest === '/qr.png') {
          const f = existsSync(QR_ABS) && statSync(QR_ABS).isFile() ? QR_ABS : null
          return f ? serveFile(req, res, f) : notFound(res)
        }

        // 干员头像本地缓存：命中直接伺服；缺失时服务端代拉 CDN 落盘（原子写），失败 404 → 面板降级链
        let am
        if ((am = rest.match(/^\/avatars\/(char_[a-z0-9_]{1,64})\.png$/)) && (req.method === 'GET' || req.method === 'HEAD')) {
          const f = safeFile(AVATARS_DIR, am[1] + '.png')
          if (f) return serveFile(req, res, f)
          try {
            const ctrl = new AbortController()
            const timer = setTimeout(() => ctrl.abort(), 15_000)
            const up = await fetch(`https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main/avatar/${am[1]}.png`, { signal: ctrl.signal })
            clearTimeout(timer)
            if (!up.ok || !/^image\//.test(up.headers.get('content-type') || '') || Number(up.headers.get('content-length') || 0) > 1024 * 1024) return notFound(res)
            const buf = Buffer.from(await up.arrayBuffer())
            mkdirSync(AVATARS_DIR, { recursive: true })
            const tmp = join(AVATARS_DIR, am[1] + '.png.tmp-' + process.pid)
            writeFileSync(tmp, buf)
            renameSync(tmp, join(AVATARS_DIR, am[1] + '.png'))
            return serveFile(req, res, join(AVATARS_DIR, am[1] + '.png'))
          } catch { return notFound(res) }
        }

        if (req.method !== 'GET' && req.method !== 'HEAD') return notFound(res)

        let m
        if ((m = rest.match(/^\/banners\/([A-Za-z0-9]+\.(?:jpg|png|webp|gif))$/))) {
          const f = safeFile(BANNERS_DIR, m[1])
          return f ? serveFile(req, res, f) : notFound(res)
        }

        if ((m = rest.match(/^\/reports\/(.+)$/))) {
          const f = safeFile(REPORTS_DIR, m[1])
          if (!f || !['.html', '.png'].includes(extname(f).toLowerCase())) return notFound(res)
          if (extname(f).toLowerCase() === '.html') {
            // 报告含内联脚本：同源直接打开时也用 CSP 沙箱隔离成独立源，禁止访问宿主 parent / 存储
            res.setHeader('Content-Security-Policy', "sandbox allow-scripts allow-downloads")
          }
          res.setHeader('Referrer-Policy', 'no-referrer')
          res.setHeader('X-Content-Type-Options', 'nosniff')
          return serveFile(req, res, f)
        }

        const f = safeFile(PANEL, rest === '/' ? 'index.html' : rest.slice(1))
        return f ? serveFile(req, res, f, { noStore: true }) : notFound(res)
      },
    }),
  )
}
