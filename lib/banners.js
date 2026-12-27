// 卡池宣传图管线（设计规范 v3 §9.2 红线：整图不裁 / 本地缓存 / 缺图回退纸白）
// 来源：PRTS 维基活动页"标题图文件名"字段 → media.prts.wiki 图床。
// 按池名搜索解析为主，近池手工映射兜底；下载落 ~/.arkbox/cache/banners/ 一次成功永久复用。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { CACHE_DIR } from './cache.js'

export const BANNERS_DIR = join(CACHE_DIR, 'banners')

// 手工映射兜底：池显示名 → PRTS 页面标题（自动搜索命中率低的池登记于此；null = 确认无图，直接回退）
const POOL_PAGE = {
  将雪投火: '将雪投火',
}

const PRTS_API = 'https://prts.wiki/api.php'
const MAX_BYTES = 2 * 1024 * 1024
const SEARCH_TIMEOUT = 12_000
const DOWNLOAD_TIMEOUT = 20_000

const inflight = new Map()

async function getJson(url, fetchImpl, timeoutMs) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const r = await fetchImpl(url, { signal: ctrl.signal, headers: { 'user-agent': 'arkbox-dsh/0.1 (local archive tool)' } })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    return await r.json()
  } finally {
    clearTimeout(timer)
  }
}

async function getImage(url, fetchImpl) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT)
  try {
    const r = await fetchImpl(url, { signal: ctrl.signal, headers: { 'user-agent': 'arkbox-dsh/0.1 (local archive tool)' } })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const ct = r.headers.get('content-type') || ''
    if (!/^image\//.test(ct)) throw new Error('not-image')
    const buf = Buffer.from(await r.arrayBuffer())
    if (!buf.length || buf.length > MAX_BYTES) throw new Error('bad-size')
    const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[ct] || 'jpg'
    return { buf, ext }
  } finally {
    clearTimeout(timer)
  }
}

const enc = (s) => encodeURIComponent(s)

// PRTS：按池名找页面（活动页或 寻访模拟/池名 页）→ 依次解析
// "标题图文件名"（活动 banner）→ "gachaBannerFile"（游戏内卡池 banner）→ 首个图片文件引用 → imageinfo 取原图 URL
const PATTERNS = [
  /标题图文件名\s*=\s*([^\n|}]+)/,
  /gachaBannerFile\s*=\s*([^\n|}]+)/,
  /(?:File|文件|档案):([^|\]]+\.(?:png|jpe?g|webp))/i,
]

// 文件名变体：wiki 字段常写 "池名·x.jpg" 而实际文件用空格；互相补全
export function bannerVariants(fname) {
  const base = fname.trim()
  const out = [base]
  if (/[·・]/.test(base)) out.push(base.replace(/[·・]/g, ' '))
  if (/\s/.test(base)) out.push(base.replace(/\s/g, '·'))
  return [...new Set(out)]
}

// File 命名空间搜索结果取迭代号最大者（跨年欢庆 中坚01→04 这类系列池）
export function pickLatestFile(titles) {
  const scored = (titles || [])
    .map((t) => ({ t, n: parseInt((t.match(/(\d+)(?=\.[a-z]+$)/i) || [0, 0])[1], 10) || 0 }))
  scored.sort((a, b) => b.n - a.n)
  return scored.length ? scored[0].t.replace(/^(文件:|File:)/i, '') : null
}

async function imageInfoUrl(fname, fetchImpl) {
  const ii = await getJson(`${PRTS_API}?action=query&titles=${enc('File:' + fname.trim())}&prop=imageinfo&iiprop=url&format=json`, fetchImpl, SEARCH_TIMEOUT)
  for (const pg of Object.values(ii?.query?.pages || {})) {
    const u = pg?.imageinfo?.[0]?.url
    if (u) return u
  }
  return null
}

async function imageUrlOf(fname, fetchImpl) {
  for (const v of bannerVariants(fname)) {
    const u = await imageInfoUrl(v, fetchImpl)
    if (u) return u
  }
  // 字段引用的文件不存在（未上传/改名）：File 命名空间搜索，取迭代最新
  const stem = fname.trim().replace(/\.[a-z]+$/i, '').replace(/[·・]/g, ' ')
  const s = await getJson(`${PRTS_API}?action=query&list=search&srnamespace=6&srsearch=${enc(stem)}&format=json&srlimit=6`, fetchImpl, SEARCH_TIMEOUT)
  const latest = pickLatestFile((s?.query?.search || []).map((h) => h.title))
  if (latest) return await imageInfoUrl(latest, fetchImpl)
  return null
}

export async function resolveBannerImageUrl(pool, fetchImpl) {
  let candidates = []
  if (pool in POOL_PAGE) {
    candidates = [POOL_PAGE[pool]].filter(Boolean)
  } else {
    const s = await getJson(`${PRTS_API}?action=query&list=search&srsearch=${enc(pool)}&format=json&srlimit=5`, fetchImpl, SEARCH_TIMEOUT)
    candidates = (s?.query?.search || []).map((h) => h.title).filter(Boolean)
  }
  for (const page of candidates) {
    try {
      const p = await getJson(`${PRTS_API}?action=parse&page=${enc(page)}&prop=wikitext&format=json`, fetchImpl, SEARCH_TIMEOUT)
      const wt = p?.parse?.wikitext?.['*'] || ''
      for (const re of PATTERNS) {
        const m = wt.match(re)
        if (!m) continue
        const u = await imageUrlOf(m[1], fetchImpl)
        if (u) return u
      }
    } catch { /* 下一个候选页 */ }
  }
  return null
}

// 面板用主入口：缓存命中直接返回；否则解析+下载+原子落盘。任何失败都回退 { ok:false }（纸白底）。
export function bannerFor(pool, { fetchImpl = globalThis.fetch, cacheDir = BANNERS_DIR } = {}) {
  if (!pool || typeof pool !== 'string') return Promise.resolve({ ok: false })
  const key = createHash('md5').update(pool).digest('hex').slice(0, 12)
  const cached = ['jpg', 'png', 'webp', 'gif'].map((e) => join(cacheDir, `${key}.${e}`)).find(existsSync)
  // Windows 下 join 产生反斜杠路径，split('/') 会取错——必须用 basename（曾致缓存命中后 URL 404、banner 秒丢）
  if (cached) return Promise.resolve({ ok: true, url: `/arkbox/banners/${basename(cached)}` })
  if (inflight.has(key)) return inflight.get(key)
  const job = (async () => {
    try {
      const imgUrl = await resolveBannerImageUrl(pool, fetchImpl)
      if (!imgUrl) return { ok: false, error: 'PRTS 未找到该卡池的宣传图' }
      const { buf, ext } = await getImage(imgUrl, fetchImpl)
      mkdirSync(cacheDir, { recursive: true })
      const tmp = join(cacheDir, key + '.tmp-' + process.pid)
      writeFileSync(tmp, buf)
      renameSync(tmp, join(cacheDir, `${key}.${ext}`))
      return { ok: true, url: `/arkbox/banners/${key}.${ext}` }
    } catch (e) {
      return { ok: false, error: String(e?.message || e).slice(0, 160) }
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, job)
  return job
}
