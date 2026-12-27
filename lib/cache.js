// 面板数据缓存：sync 工具把 analyze 的报告模型落在 ~/.arkbox/cache/，
// web API 离线直读（面板加载不触网、不跑 Python 重算）。
// 报告模型按主线设计不含 UID；凭证永不进缓存。
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'

export const ARKBOX_DIR = join(homedir(), '.arkbox')
export const CACHE_DIR = join(ARKBOX_DIR, 'cache')
export const REPORTS_DIR = join(ARKBOX_DIR, 'reports')
export const AVATARS_DIR = join(CACHE_DIR, 'avatars')
export const STATS_CACHE = join(CACHE_DIR, 'dsh_stats.json')
export const TERRA_CACHE = join(CACHE_DIR, 'dsh_terra.json')

export function writeJsonAtomic(path, obj) {
  mkdirSync(join(path, '..'), { recursive: true })
  const tmp = path + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8)
  writeFileSync(tmp, JSON.stringify(obj))
  renameSync(tmp, path)
}

// 供面板渲染的报告模型（analyze --json 的 report 字段，原样缓存）
export function readStats() {
  try {
    if (!existsSync(STATS_CACHE)) return null
    const d = JSON.parse(readFileSync(STATS_CACHE, 'utf8'))
    return d && d.report ? d : null
  } catch { return null }
}

export function readTerra() {
  try {
    if (!existsSync(TERRA_CACHE)) return null
    const d = JSON.parse(readFileSync(TERRA_CACHE, 'utf8'))
    return d && d.terra ? d : null
  } catch { return null }
}

// 按当前登录账号读取缓存：UID 不符一律返回 null，避免切换账号后把旧账号数据展示在新昵称下。
// 兼容早期无 uid 字段的缓存：仅当昵称与当前账号一致时认领并原子回填 uid。
function readForAccount(path, uid, nick, pickNick) {
  try {
    if (!existsSync(path)) return null
    const d = JSON.parse(readFileSync(path, 'utf8'))
    if (!d || typeof d !== 'object') return null
    if (d.uid != null && d.uid !== '') {
      return uid && String(d.uid) === String(uid) ? d : null
    }
    const cacheNick = pickNick(d)
    if (uid && nick && cacheNick === nick) {
      const tagged = { ...d, uid: String(uid) }
      try { writeJsonAtomic(path, tagged) } catch { /* 回填失败不影响本次读取 */ }
      return tagged
    }
    return null
  } catch { return null }
}

export function readStatsFor(uid, nick) {
  return readForAccount(STATS_CACHE, uid, nick, (d) => d.report && d.report.doctor && d.report.doctor.nick)
}

export function readTerraFor(uid, nick) {
  return readForAccount(TERRA_CACHE, uid, nick, (d) => d.terra && d.terra.meta && d.terra.meta.nick)
}

// 报告/海报目录清单（白名单后缀，API 用；面板作品页走 listWorks 配对视图）
export const REPORT_EXTS = new Set(['.html', '.png'])
// 兼容旧版 _YYYYMMDD_HHMM 与新版 _YYYYMMDD_HHMMSS（可带 _2 防重名后缀）
export const WORK_FILE_RE = /^(poster|gacha)_(\d{8}_\d{4}(?:\d{2})?(?:_\d+)?)\.(png|html)$/

export function listReports(base = '/arkbox/reports/', cap = 200) {
  try {
    if (!existsSync(REPORTS_DIR)) return []
    return readdirSync(REPORTS_DIR)
      .filter((f) => REPORT_EXTS.has(extname(f).toLowerCase()) && !f.startsWith('.'))
      .map((f) => {
        const s = statSync(join(REPORTS_DIR, f))
        return { file: f, url: base + encodeURIComponent(f), mtime: s.mtimeMs, bytes: s.size }
      })
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, cap)
  } catch { return [] }
}

// 作品 = 一次报告：海报（PNG 或无 Chrome 降级的 poster_*.html）+ 同时间戳的 gacha_*.html。
// 配对优先按文件名时间戳精确匹配，旧文件再按 mtime ≤3 分钟兜底；
// 未配对的海报与单独生成的 gacha_*.html 都独立成卡，绝不静默吞掉。
export function pairWorksFromReports(reports) {
  const posters = [], htmls = []
  for (const f of reports || []) {
    const m = f.file.match(WORK_FILE_RE)
    if (!m) continue
    const item = { ...f, kind: f.file.endsWith('.png') ? 'img' : 'html', tsKey: m[2], legacyMin: m[2].length === 13 }
    ;(m[1] === 'poster' ? posters : htmls).push(item)
  }
  posters.sort((a, b) => b.mtime - a.mtime)
  htmls.sort((a, b) => b.mtime - a.mtime)
  const used = new Set()
  const works = posters.map((p) => {
    let best = htmls.find((h) => !used.has(h) && h.tsKey === p.tsKey) || null
    // 秒级文件名（_YYYYMMDD_HHMMSS）只允许精确配对，防止 1 分钟内连出两份报告互相串配；
    // 仅旧版分钟级文件名（_YYYYMMDD_HHMM）跨分钟出图时用 mtime ≤3 分钟兜底。
    if (!best && p.legacyMin) {
      let bestDt = Infinity
      for (const h of htmls) {
        if (used.has(h) || !h.legacyMin) continue
        const dt = Math.abs(h.mtime - p.mtime)
        if (dt < bestDt) { bestDt = dt; best = h }
      }
      if (best && bestDt > 3 * 60 * 1000) best = null
    }
    if (best) used.add(best)
    return {
      id: p.tsKey,
      ts: p.tsKey,
      poster: p,
      html: best,
      mtime: Math.max(p.mtime, best ? best.mtime : 0),
    }
  })
  for (const h of htmls) {
    if (!used.has(h)) {
      works.push({ id: h.tsKey, ts: h.tsKey, poster: null, html: h, mtime: h.mtime })
    }
  }
  return works.sort((a, b) => b.mtime - a.mtime)
}

export function listWorks(base = '/arkbox/reports/') {
  return pairWorksFromReports(listReports(base, 100000))
}

// 删除作品：只允许 WORK_FILE_RE 命中的裸文件名，拒绝任何路径分隔符与目录穿越
export function deleteWorkFiles(files) {
  const deleted = []
  for (const raw of Array.isArray(files) ? files : []) {
    const name = basename(String(raw || ''))
    if (name !== raw || !WORK_FILE_RE.test(name)) continue
    const full = join(REPORTS_DIR, name)
    try {
      if (existsSync(full) && statSync(full).isFile()) {
        unlinkSync(full)
        deleted.push(name)
      }
    } catch { /* 单个删除失败不阻断其余 */ }
  }
  return deleted
}

export function reportKind(file) {
  return extname(file).toLowerCase() === '.png' ? 'poster' : 'html'
}
