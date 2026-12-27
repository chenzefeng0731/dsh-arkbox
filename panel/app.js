/* ArkBox 面板 v4（A6 单页档案流）· 数据层
 * 数据源：同源 /arkbox/api/*（Host 侧）。凭证永不进路由。
 * 视觉以 docs/demos/redesign-20261226/设计规范-v2.md §9 定稿为准。
 */
'use strict'

import { pickLanePools } from './pick.js'

const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const AVATAR = (cid) => `/arkbox/avatars/${encodeURIComponent(cid)}.png`
const AVATAR_CDN = ['https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main/avatar/', 'https://cdn.jsdelivr.net/gh/yuanyan3060/ArknightsGameResource@main/avatar/']
function avatarErr(img, cid, ch) {
  img._s = (img._s || 0) + 1
  if (img._s <= AVATAR_CDN.length) { img.src = AVATAR_CDN[img._s - 1] + cid + '.png'; return }
  avatarFallback(img, ch)
}
function avatarFallback(img, ch) { const d = document.createElement('div'); d.style.cssText = 'width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:var(--t3);background:var(--bg-active)'; d.textContent = ch; img.replaceWith(d) }
function prefetchAvatars(status) {
  const ids = new Set()
  const terra = status.terra && status.terra.terra
  if (terra && terra.regions) for (const r of terra.regions) for (const o of r.ops || []) ids.add(o.id)
  const rep = status.stats && status.stats.report
  if (rep && rep.pools && rep.pools.all) for (const p of rep.pools.all) for (const e of p.events || []) e.char_id && ids.add(e.char_id)
  const q = [...ids].filter(Boolean)
  let i = 0
  const run = () => {
    const batch = q.slice(i, i + 8)
    i += batch.length
    for (const id of batch) fetch(AVATAR(id), { cache: 'no-store' }).catch(() => {})
    if (i < q.length) setTimeout(run, 120)
  }
  run()
}
const tsVal = (v) => {
  const s = String(v ?? '')
  if (!s) return 0
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return new Date(s).getTime() || 0
  const n = Number(s)
  return Number.isFinite(n) ? n : 0
}
const pityOf = (p) => p.display_pity ?? p.current_pity ?? 0
const lastTsOf = (p) => p.last_ts_ms ?? tsVal(p.last_ts)
const upBadge = (e) => (e.is_up === true
  ? '<span class="upb up">UP</span>'
  : (e.is_up === false ? '<span class="upb miss">歪</span>' : '<span class="upb unknown">待核</span>'))
const fmtDate = (ts) => {
  if (!ts) return '—'
  const s = String(ts)
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(5)
  const d = new Date(Number(ts) * (s.length > 11 ? 1 : 1000))
  return isNaN(d.getTime()) ? '—' : `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`
}
// 泳道段色：金快 / 青中 / 红慢（浅填充 + 描边，规范 v3 §9.3）
const gapColor = (g) => (g <= 20 ? 'var(--arkgold)' : (g <= 34 ? 'var(--arkblue)' : 'var(--arkred)'))

let STATUS = null
let loginTimer = null
const BANNERS = new Map()

/* ---------- 基础交互 ---------- */
let toastT
function toast(s) { const t = $('toast'); t.textContent = s; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2200) }
function toggleFoot(el) { const open = el.getAttribute('aria-expanded') === 'true'; el.setAttribute('aria-expanded', String(!open)); el.nextElementSibling.classList.toggle('open', !open) }
const MAP_BASE_H = 430
function mapZoom(f, fit) {
  const el = ($('terra-map-mount') && $('terra-map-mount').querySelector('svg')) || $('terra-img')
  if (!el) return
  if (fit) { el.dataset.z = '1'; el.style.height = Math.min(MAP_BASE_H, Math.round(innerWidth * 0.56)) + 'px'; return }
  const cur = parseFloat(el.dataset.z || '1'); const nz = Math.min(2.5, Math.max(0.4, cur * f))
  el.dataset.z = nz; el.style.height = Math.round(Math.min(MAP_BASE_H, innerWidth * 0.56) * nz) + 'px'
}
let lastFocus = null
function openViewer(title, kind, url) {
  lastFocus = document.activeElement
  $('viewer-title').textContent = title
  const vo = $('viewer-open')
  vo.href = url
  vo.setAttribute('download', url.split('/').pop() || 'arkbox')
  vo.textContent = kind === 'img' ? '下载 PNG' : '下载 HTML'
  $('viewer-body').innerHTML = kind === 'img'
    ? `<img src="${url}" alt="${esc(title)}" style="display:block;height:auto;background:#fff">`
    : `<iframe src="${url}" title="${esc(title)}" sandbox="allow-scripts allow-downloads"></iframe>`
  $('modal-viewer').classList.add('show')
  const mx = document.querySelector('#modal-viewer .mx'); if (mx) mx.focus()
}
function closeModal() { $('modal-viewer').classList.remove('show'); if (lastFocus && lastFocus.focus) lastFocus.focus() }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal() })
document.querySelector('.modal').addEventListener('click', (e) => { if (e.target.classList.contains('modal')) closeModal() })
function startPrompt(prompt) {
  parent.postMessage({ type: 'arkbox:start', prompt }, location.origin)
  toast('已在新对话填入草稿，请补充发送')
}
addEventListener('message', (e) => {
  if (e.origin !== location.origin || e.source !== parent) return
  const m = e.data
  if (m && m.type === 'arkbox:scheme') {
    const dark = m.scheme === 'dark' || m.scheme === 1 || m.scheme === '1' || m.scheme === true
    document.body.toggleAttribute('data-ds-dark-theme', dark)
  }
  if (m && m.type === 'arkbox:start-failed') toast('开新对话失败：' + (m.message || '未知错误'))
})

/* ---------- API ---------- */
async function api(path, body) {
  const r = await fetch(path, body !== undefined
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }
    : undefined)
  if (!r.ok) throw new Error(`${path} → ${r.status}`)
  const data = await r.json()
  if (data && data.ok === false && data.error) throw new Error(data.error)
  return data
}

/* ---------- 登录流（沿用） ---------- */
function renderLogin(status) {
  $('panel-out').style.display = ''
  $('panel-in').style.display = 'none'
  const unhealthy = status && status.auth && status.auth.logged_in === true && status.auth.healthy === false
  $('out-note').textContent = unhealthy ? '本机凭证已失效（或已过期），请重新扫码登录' : '登录后展示你的寻访档案与泰拉图鉴'
  $('badge-auth-out').textContent = unhealthy ? '凭证失效' : '未授权'
  // 缺 Python（常见于全新 Windows 机器）：整卡切换为引导页（不再塞进二维码小框）
  const pi = status && status.python
  $('login-top').style.display = pi && pi.ok === false ? 'none' : ''
  const pm = $('py-missing')
  if (pi && pi.ok === false) {
    pm.style.display = ''
    pm.innerHTML = `
      <div class="pym-head">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--warn)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v4"/><path d="M12 16h.01"/></svg>
        <b>缺少 Python 运行环境</b>
      </div>
      <div class="pym-desc">ArkBox 的登录与同步依赖本机 Python，当前系统未检测到。推荐一键配置<b>官方便携版</b>：约 11MB · 免安装 · 免管理员权限 · 仅本插件使用，不影响系统。</div>
      <div class="pym-acts">
        ${pi.bootstrap
          ? '<button class="btn pym-btn" id="pym-btn" onclick="startPyBootstrap()">一键配置 Python 环境</button>'
          : '<button class="btn" disabled>自动配置暂不支持当前系统</button>'}
        <span class="pym-status" id="pyb-line"></span>
      </div>
      <div class="pym-progress"><i id="pyb-bar" style="width:0%"></i></div>
      <details class="pym-manual">
        <summary>手动安装（备用）</summary>
        <ol>
          <li>打开 python.org/downloads → Windows → 下载安装器并运行（新版管理器终端里一路回车即可）</li>
          <li>看到 <b>Add directory to your PATH now? [y/N]</b> 时输入 <b>Y</b> 回车</li>
          <li>装完重启 DeepSeek Harness；插件会自动扫描常见安装位置，无需其他配置</li>
        </ol>
      </details>`
    if (pi.bootstrap) pollPyBootstrap()
    return
  }
  pm.style.display = 'none'
  pm.innerHTML = ''
  if (status && (status.login.phase === 'running' || status.login.phase === 'scanned')) {
    showQr(status.login)
  } else {
    startLogin()
  }
}
let renderedQrKey = null
function paintQr(s) {
  if (s && s.qr && renderedQrKey !== s.since) {
    renderedQrKey = s.since
    $('qr-box').innerHTML = `<img src="${s.qr}?t=${Date.now()}" alt="森空岛登录二维码">`
  }
}
async function startLogin(force = false) {
  renderedQrKey = null
  $('panel-out').style.display = ''
  $('panel-in').style.display = 'none'
  $('qr-box').innerHTML = '<span class="qr-wait">正在获取二维码…</span>'
  $('ls-text').textContent = '准备中…'
  $('qr-ttl').textContent = ''
  try {
    const s = await api('/arkbox/api/login/start', { start: true, force: force === true })
    if (s.alreadyLoggedIn) { toast(`当前已登录：${s.nick || '博士'}`); boot(); return }
    if (force) {
      $('badge-auth-out').textContent = '切换账号中'
      $('out-note').textContent = '正在为新账号扫码；手机确认前不会覆盖当前账号的凭证与档案'
    }
    showQr(s)
  } catch (e) {
    $('qr-box').innerHTML = `<span class="qr-wait">二维码获取失败<br>${esc(e.message)}<br>点「重新生成」重试</span>`
    $('ls-text').textContent = '启动失败'
  }
}
async function switchAccount() {
  if (!confirm('切换账号需要用森空岛 App 重新扫码。\n新账号确认前，当前本地凭证不会被覆盖。确定继续吗？')) return
  await startLogin(true)
}
function showQr(login) {
  paintQr(login)
  $('ls-text').textContent = login.message || '等待扫码…'
  clearInterval(loginTimer)
  const since = login.since || Date.now()
  loginTimer = setInterval(async () => {
    const left = Math.max(0, 115 - Math.round((Date.now() - since) / 1000))
    $('qr-ttl').textContent = left > 0 ? `${left}s 后过期` : '已过期'
    try {
      const s = await api('/arkbox/api/login/status')
      $('ls-text').textContent = s.message || '—'
      paintQr(s)
      if (s.phase === 'scanned' || s.phase === 'running') return
      clearInterval(loginTimer)
      if (s.phase === 'confirmed') { toast('登录成功，正在拉取该账号的寻访档案…'); boot() }
      else if (s.phase === 'timeout' || s.phase === 'error') { $('qr-box').innerHTML = '<span class="qr-wait">二维码已失效<br>点「重新生成」</span>' }
      else if (s.phase === 'cancelled') { /* 停留当前页 */ }
    } catch { /* 轮询网络抖动：下一轮再试 */ }
  }, 1800)
}

/* ---------- 刊头 + DOCTOR 行 ---------- */
function renderMast(status) {
  const nick = (status.auth && status.auth.nick) || '博士'
  $('id-name').textContent = nick
  const cov = (status.stats && status.stats.report && status.stats.report.coverage) || status.archive
  const tenure = status.stats && status.stats.report && status.stats.report.tenure
  const tt = tenure ? (tenure.label || tenure.date || '') : ''
  $('id-tenure').textContent = tt ? `入职 ${tt}` : ''
  const pulls = (status.stats && status.stats.report && status.stats.report.totals && status.stats.report.totals.pulls) || (status.archive && status.archive.total) || '—'
  $('doc-no').innerHTML = `FILE NO. R-${esc(pulls)}<br>官服 · 更新 ${esc((status.archive && status.archive.updated_at) || '—')}`
  const now = new Date()
  $('seal-date').textContent = `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, '0')}`
  $('id-coverage').textContent = cov && cov.line
    ? cov.line.replace(/^数据档案：/, '').replace('（仅部分历史，完整性未知）', '')
    : '尚未同步寻访档案'
  const pill = $('pill-sync')
  const arch = status.archive
  if (arch && arch.updated_at) {
    pill.innerHTML = `<span class="st"></span>档案更新 ${esc(arch.updated_at)}`
    pill.classList.remove('warn')
  } else if (status.stats && status.stats.generated_at) {
    pill.innerHTML = `<span class="st"></span>上次同步 ${esc(status.stats.generated_at.slice(0, 16).replace('T', ' '))}`
    pill.classList.remove('warn')
  } else {
    pill.innerHTML = '<span class="st" style="background:var(--warn)"></span>尚未同步'
    pill.classList.add('warn')
  }
  const gaps = (cov && (cov.failed_pools || []).concat(cov.truncated_pools || [])) || []
  $('gap-chip').style.display = gaps.length ? '' : 'none'
  $('gap-chip').textContent = gaps.length ? `本次缺口：${gaps.join('、')}` : ''
  const commit = (status.manifest && status.manifest.commit) ? status.manifest.commit.slice(0, 7) : null
  $('panel-foot').textContent = `ArkBox v${status.version || '—'}${commit ? ' · core ' + commit : ''} · 非官方玩家工具，与鹰角网络无关`
}

/* ---------- 鉴定：胶带 + 故事 + 英雄数字 + 高光横带 ---------- */
function emptyCard(title, sub, btnText, prompt) {
  return `<div class="empty-card"><b>${esc(title)}</b><span>${esc(sub)}</span>${btnText ? `<button class="btn" style="background:var(--t1);color:var(--bg);border-color:var(--t1)" onclick='ctaSync(this, ${JSON.stringify(prompt || btnText)})'>${esc(btnText)}</button>` : ''}</div>`
}
// 空态 CTA：点击后给出明确反馈（新会话已填好草稿），避免"点了没反应"的错觉
function ctaSync(btn, prompt) {
  startPrompt(prompt)
  if (btn) { btn.disabled = true; btn.textContent = '✓ 已在新对话填好，发送即开始'; btn.style.opacity = '.75' }
}

function renderVerdict(status) {
  const rep = status.stats && status.stats.report
  const body = $('ov-verdict-body')
  if (!rep || !rep.totals || !rep.totals.pulls) {
    if (status.sync && status.sync.running) {
      body.innerHTML = `<div class="empty-card" style="padding:26px 20px">
        <div class="spin" style="margin:0 auto"></div>
        <b>正在拉取寻访档案…</b>
        <span style="font-size:12px;color:var(--tc)">首次同步约 1 分钟（含干员头像下载），完成后本页自动填满</span>
      </div>`
      $('ov-foot-detail').innerHTML = '统计口径与首段证据说明将在首次同步后展示。'
      return
    }
    body.innerHTML = emptyCard('还没有档案数据', '同步后这里给出本次寻访鉴定：称号、平均间隔、最欧最非', '同步我的寻访档案', '用 arkbox 同步我的寻访档案')
    $('ov-foot-detail').innerHTML = '统计口径与首段证据说明将在首次同步后展示。'
    return
  }
  const m = rep.metrics || {}, t = rep.totals, title = rep.title || {}
  const luck = rep.luck || {}
  const better = luck.better_than
  const story = title.caption || title.evidence || ''
  // 高光横带五格（全"大数字+小字"）
  const dups = m.duplicates || []
  const bestTen = rep.best_ten || (rep.ten_pulls && rep.ten_pulls[0])
  const cells = []
  if (m.best_gap != null) cells.push(`<div><div class="k">最欧</div><div class="v">${esc(m.best_gap)}<small> 抽 · ${esc(m.best_gap_name || '')}</small></div></div>`)
  if (m.max_gap != null) cells.push(`<div><div class="k">最非</div><div class="v">${esc(m.max_gap)}<small> 抽 · ${esc(m.max_gap_name || '')}</small></div></div>`)
  if (m.up_total) cells.push(`<div><div class="k">UP 命中</div><div class="v">${esc(m.up_hits)}/${esc(m.up_total)}</div></div>`)
  if (bestTen && bestTen.six_count >= 2) cells.push(`<div><div class="k">双金</div><div class="v">${esc(bestTen.pulls || 10)}<small> 抽 · ${esc(bestTen.pool)}</small></div></div>`)
  if (dups[0] && dups[0].count >= 3) cells.push(`<div><div class="k">三顾茅庐</div><div class="v">×${esc(dups[0].count)}<small> · ${esc(dups[0].name)}</small></div></div>`)
  body.innerHTML = `
    <div class="verdict">
      <span class="tape">${esc(title.label || '—')}</span>
      <div class="story">${esc(story)}
        <small>平均 ${esc(m.mean_gap ?? '—')} 抽一个六星 · 期望 ${esc(luck.expected_gap ?? '—')}${m.overall_efficiency ? ` · 整体效率 ${esc(m.overall_efficiency)}（含垫抽）` : ''}</small>
      </div>
    </div>
    <div class="heroes">
      <div class="hero"><div class="hv mono">${esc(m.mean_gap ?? '—')}<small> 抽</small></div><div class="hk">平均几抽出一个六星</div></div>
      <div class="hero"><div class="hv mono gold">${better != null ? esc(better) + '%' : '—'}</div><div class="hk">欧气超过的同游博士*</div></div>
      <div class="hero"><div class="hv mono">${esc(t.pulls)}<small> 抽</small></div><div class="hk">本档案区间 · ${t.six} 名六星</div></div>
    </div>
    ${cells.length ? `<div class="band" style="grid-template-columns:repeat(${cells.length},1fr)">${cells.join('')}</div>` : ''}`
  $('ov-foot-detail').innerHTML = [
    `${esc(m.mean_gap ?? '—')} 抽 = ${m.gap_count ?? '?'} 段可见六星间隔均值（首段自档案首条记录起算，可能含档案外垫抽）。`,
    m.overall_efficiency ? `整体效率 ${esc(m.overall_efficiency)} 抽 = 本区间 ${t.pulls} 抽 ÷ ${t.six} 六星（含当前垫抽）。` : '',
    better != null ? `* 运气超过 ${esc(better)}%：与按官方概率（2% 基础 / 50 抽后递增 / 99 硬保底）模拟的理论样本比较，<b>不是全服玩家排名</b>。` : '',
  ].filter(Boolean).join('<br>')
}

/* ---------- 卡池宣传图：按展示中的泳道异步拉取，状态可视（加载中转圈/失败可重试） ---------- */
const BANNER_STATE = new Map() // pool → loading | ok | fail
function fetchBanners(status) {
  const rep = status.stats && status.stats.report
  const pools = rep && rep.pools && rep.pools.all ? [...rep.pools.all].sort((a, b) => lastTsOf(b) - lastTsOf(a)) : []
  if (!pools.length) return
  const { top } = pickLanePools(pools, { lastTsOf, pityOf })
  for (const p of top) if (!BANNERS.has(p.pool)) BANNER_STATE.set(p.pool, 'loading')
  renderPools(status)
  Promise.allSettled(top.map(async (p) => {
    try {
      const r = await api('/arkbox/api/banner?pool=' + encodeURIComponent(p.pool))
      if (r && r.ok && r.url) { BANNERS.set(p.pool, r.url); BANNER_STATE.set(p.pool, 'ok'); return }
      BANNER_STATE.set(p.pool, 'fail')
      console.warn('[arkbox] banner 失败', p.pool, r && r.error)
    } catch (e) { BANNER_STATE.set(p.pool, 'fail'); console.warn('[arkbox] banner 失败', p.pool, e.message) }
  })).then(() => {
    try { localStorage.setItem('arkbox_banners', JSON.stringify([...BANNERS.entries()])) } catch { /* 存储不可用时忽略 */ }
    renderPools(STATUS || status)
  })
}
function refetchBanners() { if (STATUS) fetchBanners(STATUS) }

/* ---------- 卡池泳道（有六星优先 + 更早行） ---------- */
function laneHtml(p, i, bestTen) {
  const total = p.total || 0
  const events = p.events || []
  const banner = BANNERS.get(p.pool)
  // 色段（累计定位，gap 着色）
  const segs = []
  let prev = 0
  for (const e of events) {
    const at = e.at_pull || 0
    const w = total ? (at - prev) / total * 100 : 0
    segs.push(`<span class="seg" style="width:${w.toFixed(1)}%;background:color-mix(in srgb,${gapColor(e.gap ?? 99)} 22%,var(--bg));border-color:${gapColor(e.gap ?? 99)}"></span>`)
    prev = at
  }
  const pw = total ? (total - prev) / total * 100 : 0
  if (pw > 0.5) segs.push(`<span class="seg pity" style="width:${pw.toFixed(1)}%"></span>`)
  // 里程碑（密集时上下错层）
  // 里程碑规则（规范 v3.1 §9.4）：同池同名干员合并为一个标记（抽数以 · 连接，天然表达"抽到多次"）；
  // 不同名相邻时整组刚性平移（nudgeLabels），刻度与头像的内部对齐永不拆散。
  const groups = []
  for (const e of events) {
    const g = groups.find((x) => x.char_id === e.char_id)
    if (g) { g.pulls.push(e.at_pull); g.gaps.push(e.gap ?? e.at_pull); if (e.is_up === false) g.wai = true }
    else groups.push({ name: e.name, char_id: e.char_id, pulls: [e.at_pull], gaps: [e.gap ?? e.at_pull], wai: e.is_up === false })
  }
  const mks = groups.map((g) => {
    const at = g.pulls[g.pulls.length - 1]
    const pos = total ? (at / total * 100) : 0
    const color = gapColor(Math.min(...g.gaps))
    const wai = g.wai ? '<i>歪</i>' : ''
    const pulls = g.pulls.join('·') + '抽'
    const title = g.pulls.length > 1 ? ` title="${esc(g.name || '?')}：第 ${g.pulls.join(' / ')} 抽各出一次"` : ''
    return `<span class="mk" style="left:${pos.toFixed(1)}%"${title}>
      <span class="pin"><span class="mka" style="border-color:${color}"><img src="${AVATAR(g.char_id)}" onerror="avatarErr(this,'${esc(g.char_id)}','${esc((g.name || '?')[0])}')" alt=""></span></span>
      <span class="lb"><b>${esc(g.name || '?')}${wai}</b><small style="color:${color}">${esc(pulls)}</small></span>
    </span>`
  }).join('')
  const chip = (bestTen && bestTen.six_count >= 2 && bestTen.pool === p.pool) ? '<span class="ptag hi">双金</span>'
    : (p.conclusion && /三顾茅庐/.test(p.conclusion)) ? '<span class="ptag hi">三顾茅庐</span>' : ''
  return `
  <div class="pool ${banner ? 'has-art' : 'no-art'}" data-pool="${esc(p.pool)}">
    ${banner ? `<div class="bg" style="background-image:url('${banner}')"></div><div class="veil"></div>` : ''}
    <div class="in">
      <div class="ph">
        ${(!banner && BANNER_STATE.get(p.pool) === 'loading') ? '<span class="pl-spin" title="宣传图下载中…"></span>' : ''}
        <b>${esc(p.pool)}</b>
        <span class="ptag">${esc(p.pool_type_label === '池型待核' ? '类型未知' : (p.pool_type_label || p.domain || ''))}</span>
        ${chip}
        ${i === 0 ? '<span class="ptag hi" style="background:var(--arkgold);border-color:var(--arkgold);color:#fff">最近记录</span>' : ''}
        <span class="ptag pity">垫 ${pityOf(p)}</span>
        <span class="tot">共 ${total} 抽 · ${p.six_count} 六星</span>
      </div>
      <div class="lane">
        <div class="bar">${segs.join('')}</div>
        <div class="mks">${mks || '<span style="font-size:12px;color:var(--tc)">本池暂未见六星</span>'}</div>
      </div>
    </div>
  </div>`
}

function renderPools(status) {
  const rep = status.stats && status.stats.report
  const list = $('pool-list')
  const pools = rep && rep.pools && rep.pools.all ? [...rep.pools.all].sort((a, b) => lastTsOf(b) - lastTsOf(a)) : []
  if (!pools.length) { list.innerHTML = emptyCard('暂无卡池数据', '同步后按池展示节奏泳道', '', ''); $('pool-earlier').style.display = 'none'; return }
  // 选池策略：有六星的池优先（垫抽最多的空池补位），避免空池占屏、出货被折叠
  const picked = pickLanePools(pools, { lastTsOf, pityOf })
  const top = picked.top
  const rest = picked.rest
  const bestTen = rep.best_ten || (rep.ten_pulls && rep.ten_pulls[0])
  list.innerHTML = top.map((p, i) => laneHtml(p, i, bestTen)).join('')
  const earlier = $('pool-earlier')
  if (rest.length) {
    const pulls = rest.reduce((s, p) => s + (p.total || 0), 0)
    const six = rest.reduce((s, p) => s + (p.six_count || 0), 0)
    earlier.style.display = ''
    earlier.textContent = `更早 ${rest.length} 池 · ${rest.map((p) => p.pool).join('、')} · 共 ${pulls} 抽 ${six} 名六星 · 完整档案见海报报告`
  } else {
    earlier.style.display = 'none'
  }
  nudgeLabels()
  // 重试宣传图：存在失败且没有进行中的请求时出现
  const failN = top.filter((p) => BANNER_STATE.get(p.pool) === 'fail' && !BANNERS.has(p.pool)).length
  const loadN = top.filter((p) => BANNER_STATE.get(p.pool) === 'loading').length
  const retry = $('banner-retry')
  if (retry) retry.style.display = failN > 0 && loadN === 0 ? '' : 'none'
}

// 里程碑防重叠：不同名相邻时整组（头像+文字）刚性平移，组内对齐永不拆散
function nudgeLabels() {
  requestAnimationFrame(() => {
    document.querySelectorAll('#pool-list .pool').forEach((pool) => {
      const lane = pool.querySelector('.lane')
      if (!lane) return
      const laneW = lane.clientWidth
      if (!laneW) return
      const GAP_PX = 84
      let prevEdge = -1e9
      pool.querySelectorAll('.mk').forEach((mk) => {
        const leftPx = parseFloat(mk.style.left) / 100 * laneW
        const nx = Math.min(Math.max(leftPx, prevEdge + GAP_PX), laneW - 46)
        prevEdge = nx
        mk.style.transform = `translateX(calc(-50% + ${(nx - leftPx).toFixed(0)}px))`
      })
    })
  })
}

/* ---------- 泰拉档案（chips 墙 + 地图默认展开） ---------- */
let TERRA = { meta: {}, regions: [] }
let curRegion = null, rdExpanded = false

async function loadTerraMap() {
  const mount = $('terra-map-mount')
  if (!mount) return
  if (mount.querySelector('svg')) { patchTerraMap(); return }
  try {
    const r = await fetch('terra-map.svg', { cache: 'no-cache' })
    if (!r.ok) throw new Error(String(r.status))
    mount.innerHTML = await r.text()
    const svg = mount.querySelector('svg')
    if (!svg) throw new Error('no svg')
    svg.removeAttribute('width'); svg.removeAttribute('height')
    svg.style.height = Math.min(MAP_BASE_H, Math.round(innerWidth * 0.56)) + 'px'
    svg.style.width = 'auto'; svg.style.maxWidth = '100%'; svg.style.display = 'block'; svg.dataset.z = '1'
    patchTerraMap()
  } catch {
    mount.innerHTML = '<img src="terra-map.svg" alt="泰拉地图" id="terra-img">'
  }
}
function patchTerraMap() {
  const svg = $('terra-map-mount') && $('terra-map-mount').querySelector('svg')
  if (!svg || !TERRA.regions) return
  const isFull = (r) => r.total6 > 0 && r.owned6 === r.total6
  TERRA.regions.forEach((r) => {
    const g = svg.querySelector('.tc-region[data-id="' + r.id + '"]')
    if (g) {
      g.setAttribute('aria-label', r.name + (r.total6 ? ' ' + r.owned6 + '/' + r.total6 : '（暂无六星）'))
      const ownedNames = new Set((r.ops || []).filter((o) => o.owned).map((o) => o.name))
      g.querySelectorAll('.hx').forEach((hx) => {
        const on = ownedNames.has(hx.dataset.name)
        hx.setAttribute('class', 'hx ' + (on ? (isFull(r) ? 'hx-f' : 'hx-o') : 'hx-m'))
      })
      if (!g.__wired) {
        g.__wired = 1
        g.style.cursor = 'pointer'
        g.setAttribute('tabindex', '0')
        g.setAttribute('role', 'button')
        g.addEventListener('click', () => showRegion(r.id))
        g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showRegion(r.id) } })
      }
    }
    const lbl = svg.querySelector('.tcl[data-id="' + r.id + '"]')
    if (lbl) {
      lbl.classList.toggle('is-full', isFull(r))
      lbl.classList.toggle('is-empty', r.total6 === 0)
      const rc = lbl.querySelector('.rcount')
      if (rc) rc.textContent = r.total6 ? (isFull(r) ? '◆ ' + r.owned6 + '/' + r.total6 : r.owned6 + '/' + r.total6) : '—'
      const bar = lbl.querySelector('.rbar'), bg = lbl.querySelector('.rbar-bg')
      if (bar && bg) bar.setAttribute('width', (parseFloat(bg.getAttribute('width')) * (r.total6 ? r.owned6 / r.total6 : 0)).toFixed(1))
      lbl.classList.toggle('on', curRegion === r.id)
      if (!lbl.__wired) {
        lbl.__wired = 1
        lbl.style.cursor = 'pointer'
        lbl.setAttribute('tabindex', '0')
        lbl.setAttribute('role', 'button')
        lbl.setAttribute('aria-label', '查看' + r.name + '干员')
        lbl.addEventListener('click', () => showRegion(r.id))
        lbl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showRegion(r.id) } })
      }
    }
  })
}
function terraReady(status) {
  TERRA = (status.terra && status.terra.terra) || { meta: {}, regions: [] }
  loadTerraMap()
  const meta = TERRA.meta || {}
  const terraEmpty = !meta.sixTotal
  document.querySelectorAll('.map-wrap,.map-legend').forEach((el) => el.classList.toggle('terra-empty', terraEmpty))
  $('terra-big').innerHTML = meta.sixTotal ? `${meta.sixOwned}<small style="font-size:14px;color:var(--t3)"> / ${meta.sixTotal}</small>` : '—'
  $('terra-sub').textContent = meta.sixTotal ? `缺 ${meta.sixTotal - meta.sixOwned} · 全干员 ${meta.allOwned}/${meta.allTotal}` : ''
  const chips = $('terra-chips')
  const items = (TERRA.regions || []).filter((r) => r.total6 > 0)
  chips.innerHTML = items.map((r) => {
    const full = r.total6 > 0 && r.owned6 === r.total6
    const v = full ? '✓齐' : `${r.owned6}/${r.total6}`
    return `<button class="tc ${full ? 'full' : ''} ${curRegion === r.id ? 'on' : ''}" data-rid="${esc(r.id)}" onclick="showRegion('${esc(r.id)}')">${esc(r.name)}<b>${v}</b></button>`
  }).join('') || '<span style="font-size:12px;color:var(--tc)">图鉴数据未生成：同步档案后自动刷新</span>'
  const near = meta.near || []
  $('terra-near').innerHTML = near.length
    ? `差一枚就全档案：${near.map((n) => `<button class="txtlink" onclick="showRegion('${esc(n.id)}')">${esc(n.name)}</button>`).join('、')}`
    : (meta.regionsTotal ? `地区齐收 ${meta.regionsFull}/${meta.regionsTotal}` : '')
  renderGuide()
}
function renderGuide() {
  $('region-detail').innerHTML = `<div class="rd-guide">
    <div class="g-t">选择地区查看干员持有与缺口</div>
    <div class="g-s">点上方地区 chips 或地图上的地区 · 缺失干员会置灰排在后面</div>
  </div>`
}
function showRegion(rid) {
  curRegion = rid; rdExpanded = false
  document.querySelectorAll('#terra-chips .tc').forEach((b) => b.classList.toggle('on', b.dataset.rid === rid))
  patchTerraMap()
  const r = TERRA.regions.find((x) => x.id === rid)
  if (r) {
    renderRegionDetail(r)
    const det = $('region-detail')
    if (det && det.getBoundingClientRect().bottom > innerHeight) {
      setTimeout(() => det.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40)
    }
  }
}
function renderRegionDetail(r) {
  const miss = r.total6 - r.owned6
  const ownedOps = (r.ops || []).filter((o) => o.owned), missOps = (r.ops || []).filter((o) => !o.owned)
  const allOps = [...ownedOps, ...missOps]
  const shown = rdExpanded ? allOps : allOps.slice(0, 12)
  const opCard = (o) => `<div class="op-card ${o.owned ? '' : 'miss'}"><div class="cav"><img src="${AVATAR(o.id)}" onerror="avatarErr(this,'${esc(o.id)}','${esc((o.name || '?')[0])}')" alt="${esc(o.name)}"><span class="r6 ${o.owned ? '' : 'miss'}">6★</span></div><div class="cn">${esc(o.name)}</div></div>`
  $('region-detail').innerHTML = `<div class="rd-h"><span class="rd-name">${esc(r.name)}</span><span class="rd-en">${esc(r.en || '')}</span>
    <span class="rd-nums"><b>${r.owned6}</b> / ${r.total6} 六星 · 还缺 ${miss}</span>
    <button class="rd-back" onclick="clearRegion()">← 返回全部</button></div>
    <div class="rd-summary"><span class="rs-chip">已持有 <b>${ownedOps.length}</b></span>${miss > 0 ? `<span class="rs-chip">还缺 <b>${miss}</b>（灰色）</span>` : ''}</div>
    ${allOps.length ? `<div class="rd-ops">${shown.map(opCard).join('')}</div>${allOps.length > 12 ? `<div class="rd-more"><button class="btn" style="font-size:12px;padding:4px 12px" onclick="toggleRdExpand()">${rdExpanded ? '收起' : '查看全部 ' + allOps.length + ' 名'}</button></div>` : ''}` : '<div style="padding:12px 0;font-size:12px;color:var(--tc)">本区暂无已实装六星</div>'}`
}
function clearRegion() { curRegion = null; rdExpanded = false; document.querySelectorAll('#terra-chips .tc').forEach((b) => b.classList.remove('on')); patchTerraMap(); renderGuide() }
function toggleRdExpand() { rdExpanded = !rdExpanded; const r = TERRA.regions.find((x) => x.id === curRegion); if (r) renderRegionDetail(r) }

/* ---------- 便携 Python 一键配置（仅 Windows 缺 Python 时出现） ---------- */
let pybTimer = null
async function startPyBootstrap() {
  const btn = $('pym-btn')
  if (btn) { btn.disabled = true; btn.classList.add('loading') }
  const line = $('pyb-line'), bar = $('pyb-bar')
  if (line) { line.classList.remove('err'); line.textContent = '' }
  if (bar) bar.style.width = '4%'
  try {
    await api('/arkbox/api/pybootstrap/start', { start: true })
  } catch (e) {
    if (line) { line.classList.add('err'); line.textContent = '启动失败：' + e.message }
    if (btn) { btn.disabled = false; btn.classList.remove('loading') }
    return
  }
  pollPyBootstrap()
}
async function pollPyBootstrap() {
  clearTimeout(pybTimer)
  let st
  try { st = await api('/arkbox/api/pybootstrap') } catch { pybTimer = setTimeout(pollPyBootstrap, 1500); return }
  const line = $('pyb-line'), bar = $('pyb-bar'), btn = $('pym-btn')
  if (st.phase === 'done') {
    if (line) { line.classList.remove('err'); line.textContent = '✓ ' + (st.message || 'Python 就绪') + '，正在进入登录…' }
    if (bar) bar.style.width = '100%'
    toast('Python 环境就绪')
    setTimeout(() => boot(), 700)
    return
  }
  if (st.phase === 'error') {
    if (line) { line.classList.add('err'); line.textContent = st.message || '自动配置失败' }
    if (bar) bar.style.width = '0%'
    if (btn) { btn.disabled = false; btn.classList.remove('loading'); btn.textContent = '重试一键配置' }
    return
  }
  if (line) { line.classList.remove('err'); line.textContent = st.message || '配置中…' }
  if (bar) bar.style.width = (st.percent || 0) + '%'
  pybTimer = setTimeout(pollPyBootstrap, 800)
}

/* ---------- 分享海报（右下 FAB） ---------- */
async function sharePoster() {
  try {
    const status = await api('/arkbox/api/status')
    const w = (status.works || [])[0]
    // 档案比最新海报新（刷新过数据 / 抽了新卡）→ 直接生成新海报，不开旧图
    const archAt = status.archive && status.archive.updated_at ? new Date(String(status.archive.updated_at).replace(' ', 'T')).getTime() : 0
    if (w && w.poster && archAt && archAt > w.mtime) { toast('检测到新数据，正在生成新海报…'); genReport('B'); return }
    if (w && w.poster) { openViewer('寻访海报', w.poster.kind === 'img' ? 'img' : 'html', w.poster.url); return }
  } catch { /* 状态读取失败时走生成 */ }
  genReport('B')
}
async function genReport(theme) {
  if (syncTimer) { toast('已有任务进行中，请稍候…'); return }
  try {
    await api('/arkbox/api/report/start', { kind: 'both', theme: theme === 'A' ? 'A' : 'B' })
    toast(theme === 'A' ? '正在生成黄黑警示版海报…' : '正在生成档案海报，完成后自动弹出…')
    clearInterval(syncTimer)
    syncTimer = setInterval(pollPanelSync, 1500)
    pollPanelSync()
  } catch (e) { toast('启动失败：' + e.message) }
}
async function openLatestReport() {
  try {
    const status = await api('/arkbox/api/status')
    const w = (status.works || [])[0]
    if (!w) { toast('已生成，可在对话中查看产物路径'); return }
    if (w.poster) openViewer('寻访海报', w.poster.kind === 'img' ? 'img' : 'html', w.poster.url)
    else if (w.html) openViewer('寻访档案 HTML', 'html', w.html.url)
  } catch { /* 预览失败不影响主流程 */ }
}

/* ---------- 启动 ---------- */
async function boot() {
  let status
  try { status = await api('/arkbox/api/status') } catch (e) {
    $('pill-sync').innerHTML = '<span class="st" style="background:var(--err)"></span>状态读取失败'
    toast('状态读取失败：' + e.message)
    return
  }
  STATUS = status
  if (status.sync && status.sync.running) {
    $('btn-refresh').disabled = true; $('btn-refresh').classList.add('loading')
    clearInterval(syncTimer)
    syncTimer = setInterval(pollPanelSync, 1500)
  }
  const loggedIn = status.auth && (status.auth.healthy === true || (status.auth.logged_in === true && status.auth.healthy !== false))
  if (!loggedIn) { renderLogin(status); return }
  $('panel-out').style.display = 'none'
  $('panel-in').style.display = ''
  renderMast(status)
  renderVerdict(status)
  // 卡池宣传图：先恢复本地持久化的成功结果；按"展示中的泳道"异步拉取（与 renderPools 同一选池策略）
  try {
    for (const [k, v] of JSON.parse(localStorage.getItem('arkbox_banners') || '[]')) if (!BANNERS.has(k)) BANNERS.set(k, v)
  } catch { /* 无持久化数据 */ }
  fetchBanners(status)
  renderPools(status)
  terraReady(status)
  prefetchAvatars(status)
  if (status.needsSync && !(status.sync && status.sync.running) && !syncTimer) {
    toast(`已切换到 ${status.auth.nick || '博士'}，正在自动同步寻访档案…`)
    startPanelSync()
  }
}

/* ---------- 面板内同步 ---------- */
let syncTimer = null
async function startPanelSync() {
  const btn = $('btn-refresh')
  if (btn.disabled) return
  btn.disabled = true; btn.classList.add('loading')
  try { await api('/arkbox/api/sync/start', {}) } catch (e) {
    btn.disabled = false; btn.classList.remove('loading')
    toast('同步启动失败：' + e.message)
    return
  }
  clearInterval(syncTimer)
  syncTimer = setInterval(pollPanelSync, 1500)
  pollPanelSync()
}
async function pollPanelSync() {
  let st
  try { st = await api('/arkbox/api/sync/status') } catch { return }
  const pill = $('pill-sync')
  if (st.phase === 'running') {
    pill.innerHTML = `<span class="st" style="background:var(--arkblue);animation:arkpulse 1.2s infinite"></span>${esc(st.message || (st.job === 'report' ? '生成中…' : '同步中…'))}`
    pill.classList.remove('warn')
    return
  }
  clearInterval(syncTimer); syncTimer = null
  const btn = $('btn-refresh')
  btn.disabled = false; btn.classList.remove('loading')
  if (st.phase === 'done') {
    if (st.job === 'report') { toast('海报已生成'); boot(); openLatestReport() }
    else {
      toast('同步完成，档案已刷新')
      boot().then(() => {
        if (st.terraError) toast('泰拉图鉴生成失败（干员数据拉取受阻），再点一次「刷新数据」重试')
      })
    }
  }
  else if (st.phase === 'error') {
    pill.innerHTML = '<span class="st" style="background:var(--err)"></span>同步失败'
    pill.classList.add('warn')
    toast(st.message || '同步失败')
  }
}

/* ---------- 事件绑定 ---------- */
$('btn-refresh').addEventListener('click', startPanelSync)
$('btn-retry').addEventListener('click', startLogin)
$('btn-cancel').addEventListener('click', async () => {
  clearInterval(loginTimer)
  await api('/arkbox/api/login/cancel', { cancel: true }).catch(() => {})
  if (STATUS && STATUS.auth && STATUS.auth.logged_in) { toast('已取消切换账号'); boot(); return }
  $('ls-text').textContent = '已取消'
  $('qr-box').innerHTML = '<span class="qr-wait">已取消<br>点「重新生成二维码」重新开始</span>'
})
$('fab-top').addEventListener('click', () => $('panel-top').scrollTo({ top: 0, behavior: 'smooth' }))
// 回到顶部：滚出距离才现身，顶部时隐藏（不占地、不与分享键撞脸）
$('panel-top').addEventListener('scroll', () => {
  const show = $('panel-top').scrollTop > 320
  const fab = $('fab-top')
  fab.style.visibility = show ? 'visible' : 'hidden'
  fab.style.opacity = show ? '1' : '0'
}, { passive: true })
$('fab-share').addEventListener('click', sharePoster)

window.toggleFoot = toggleFoot; window.mapZoom = mapZoom; window.avatarFallback = avatarFallback; window.avatarErr = avatarErr
window.showRegion = showRegion; window.clearRegion = clearRegion; window.toggleRdExpand = toggleRdExpand
window.openViewer = openViewer; window.closeModal = closeModal; window.startPrompt = startPrompt
window.switchAccount = switchAccount; window.startPyBootstrap = startPyBootstrap; window.refetchBanners = refetchBanners; window.ctaSync = ctaSync

boot()
