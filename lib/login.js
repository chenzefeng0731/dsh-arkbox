// 扫码登录状态机：arkbox_login 工具与 /arkbox/api/login/* 路由共用同一进程，
// 避免并发双登录互相踩凭证。流式读 stdout，实时推进：
// running → scanned（已扫码待手机确认）→ confirmed / timeout / error / cancelled
// 二维码 PNG 固定在 ~/.arkbox/cache/dsh_login_qr.png，只含一次性 scanId，
// 不含任何凭证；凭证文件本身永不进路由。
import { existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CORE_SCRIPTS, ensurePython, killTree, pythonGuide, spawnPython } from './runner.js'

export const QR_PATH = join(homedir(), '.arkbox', 'cache', 'dsh_login_qr.png')
const CRED_PATH = join(homedir(), '.arkbox', 'credentials.json')

const state = { phase: 'idle', message: '', since: null, qrReady: false } // phase 见头注释
let current = null

// 纯本地检查是否已有可用凭证（不联网；uid 仅供 Host 内部隔离缓存，绝不进路由）
export function localAuthInfo() {
  try {
    const c = JSON.parse(readFileSync(CRED_PATH, 'utf8'))
    if (!c || !c.hg_token || !c.cred) return { logged_in: false, broken: true }
    let broken = false
    try { broken = JSON.parse(readFileSync(CRED_PATH + '.health.json', 'utf8')).broken === true } catch { /* 无健康记录 */ }
    const nick = c.nick_name && String(c.nick_name) !== String(c.uid) ? String(c.nick_name) : '博士'
    return { logged_in: !broken, healthy: broken ? false : undefined, nick, uid: c.uid != null ? String(c.uid) : '' }
  } catch {
    return { logged_in: false }
  }
}

// 等待本次登录的二维码 PNG 落盘（通常 <1s），让 /api/login/start 首帧即带回二维码
export function waitForQr(timeoutMs = 8000) {
  if (state.qrReady && existsSync(QR_PATH)) return Promise.resolve(true)
  if (!current) return Promise.resolve(false)
  return new Promise((resolve) => {
    const t0 = Date.now()
    const timer = setInterval(() => {
      if (state.qrReady && existsSync(QR_PATH)) { clearInterval(timer); resolve(true) }
      else if (!current || Date.now() - t0 >= timeoutMs) { clearInterval(timer); resolve(false) }
    }, 80)
  })
}

export function loginState() {
  const fresh = state.qrReady && state.since != null && existsSync(QR_PATH)
    && statSync(QR_PATH).isFile() && statSync(QR_PATH).mtimeMs >= state.since - 1500
  return {
    ...state,
    qr: (state.phase === 'running' || state.phase === 'scanned') && fresh ? '/arkbox/qr.png' : null,
  }
}

export function isLoginRunning() {
  return state.phase === 'running' || state.phase === 'scanned'
}

function clearStaleQr() {
  for (const p of [QR_PATH, QR_PATH.replace(/\.png$/i, '.html')]) {
    try { if (existsSync(p)) unlinkSync(p) } catch { /* 忽略清理失败 */ }
  }
}

// 发起（或加入进行中的）登录。force=true 用于已登录状态下主动切换账号。
// 返回 { done, already, alreadyLoggedIn, nick }
export function loginStart({ force = false } = {}) {
  if (current) return { done: current.promise, already: true }
  const local = localAuthInfo()
  if (!force && local.logged_in) {
    return {
      already: true,
      alreadyLoggedIn: true,
      nick: local.nick,
      done: Promise.resolve({ ok: true, alreadyLoggedIn: true, nick: local.nick, text: '已登录', stdout: '' }),
    }
  }

  // 预检：缺 Python（常见于全新 Windows 机器）直接给出安装指引，不进入 spawn 黑盒
  try {
    ensurePython()
  } catch (e) {
    Object.assign(state, { phase: 'error', message: e.message, since: Date.now(), qrReady: false })
    return { done: Promise.resolve({ ok: false, text: state.message, stdout: '' }), already: false, alreadyLoggedIn: false }
  }

  clearStaleQr()
  let child
  try {
    child = spawnPython([join(CORE_SCRIPTS, 'skland_core.py'), 'login-scan', QR_PATH], {
      cwd: CORE_SCRIPTS,
    })
  } catch (e) {
    Object.assign(state, { phase: 'error', message: e.message, since: Date.now(), qrReady: false })
    return { done: Promise.resolve({ ok: false, text: state.message, stdout: '' }), already: false, alreadyLoggedIn: false }
  }

  let out = '', err = '', spawnFailed = false
  Object.assign(state, { phase: 'running', message: '二维码已生成，等待扫码…', since: Date.now(), qrReady: false })
  child.stdout.on('data', (c) => {
    out += c
    if (/QR_SAVED:/.test(out) && existsSync(QR_PATH)) state.qrReady = true
    if (/已扫码/.test(out) && state.phase === 'running') {
      Object.assign(state, { phase: 'scanned', message: '已扫码，请在手机上点「确认登录」' })
    }
  })
  child.stderr.on('data', (c) => { err += c })

  const promise = new Promise((resolve) => {
    const timer = setTimeout(() => killTree(child), 125_000)
    child.on('error', (e) => {
      clearTimeout(timer)
      spawnFailed = true
      const msg = e && e.code === 'ENOENT' ? pythonGuide() : `登录进程启动失败: ${e.message}`
      Object.assign(state, { phase: 'error', message: msg, qrReady: false })
      current = null
      resolve({ ok: false, text: state.message, stdout: out })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      state.qrReady = false
      // Windows 上 ENOENT 会先后触发 error 与 close（code -4058）：close 不得覆盖已给出的指引
      if (spawnFailed) return resolve({ ok: false, text: state.message, stdout: out })
      if (state.phase === 'cancelled') return resolve({ ok: false, text: state.message, stdout: out })
      if (code === 0) Object.assign(state, { phase: 'confirmed', message: '登录成功，凭证已保存到本机 ~/.arkbox/' })
      else if (code === 3) Object.assign(state, { phase: 'timeout', message: '二维码超时或未确认，请重新发起' })
      else Object.assign(state, { phase: 'error', message: `登录失败（exit ${code}）: ${(err || out).slice(-240)}` })
      current = null
      resolve({ ok: state.phase === 'confirmed', text: state.message, stdout: out })
    })
  })

  current = { child, promise }
  return { done: promise, already: false, alreadyLoggedIn: false }
}

// 取消进行中的登录：login-scan 在确认前被杀不会写凭证，安全
export function loginCancel() {
  if (!current) return false
  Object.assign(state, { phase: 'cancelled', message: '已取消本次登录', qrReady: false })
  killTree(current.child)
  return true
}
