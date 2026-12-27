// 寻访同步与报告生成单例：面板按钮与 arkbox_sync / arkbox_report 工具共用同一把互斥锁，
// 避免并发 analyze 同时读写本地归档。stderr 流式进度 → state.message；
// 同步成功后写报告缓存（单池筛选不覆盖全量缓存），并等待图鉴缓存刷新完成再置 done。
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'

import { STATS_CACHE, writeJsonAtomic } from './cache.js'
import { localAuthInfo } from './login.js'
import { CORE_SCRIPTS, ensurePython, killTree, pythonGuide, runHelper, spawnPython } from './runner.js'

const state = { phase: 'idle', job: null, message: '', error: '', since: null, pool: null }
let current = null

export function syncState() {
  return { ...state, running: state.phase === 'running' }
}

export function isSyncRunning() {
  return state.phase === 'running'
}

function _runLocked({ job, args, pool = null, timeoutMs = 190_000, onDone }) {
  if (current) return { done: current.promise, already: true }

  // 预检：缺 Python（常见于全新 Windows 机器）直接给出安装指引
  let child
  try {
    ensurePython()
    child = spawnPython([join(CORE_SCRIPTS, args[0]), ...args.slice(1)], { cwd: CORE_SCRIPTS })
  } catch (e) {
    Object.assign(state, { phase: 'error', job, message: e.message, error: e.message, since: Date.now(), pool: pool || null })
    return { done: Promise.resolve({ ok: false, error: state.message }), already: false }
  }
  Object.assign(state, {
    phase: 'running',
    job,
    message: job === 'report' ? '正在生成分享产物…' : '正在拉取寻访记录…',
    error: '',
    since: Date.now(),
    pool: pool || null,
  })
  let out = '', err = '', spawnFailed = false
  child.stdout.on('data', (c) => { out += c })
  child.stderr.on('data', (c) => {
    err += c
    const line = err.trim().split('\n').filter(Boolean).pop()
    if (line) state.message = line.replace(/^.*\r/, '').slice(0, 90)
  })

  const promise = new Promise((resolve) => {
    const timer = setTimeout(() => killTree(child), timeoutMs)
    child.on('error', (e) => {
      clearTimeout(timer)
      spawnFailed = true
      const msg = e && e.code === 'ENOENT' ? pythonGuide() : `进程启动失败：${e.message}`
      Object.assign(state, { phase: 'error', message: msg, error: e.message })
      current = null
      resolve({ ok: false, error: state.message })
    })
    child.on('close', async (code) => {
      clearTimeout(timer)
      if (spawnFailed) return resolve({ ok: false, error: state.message })
      try {
        if (code !== 0) {
          const reason = (err || out).trim().split('\n').filter(Boolean).slice(-2).join('；').slice(0, 240)
          Object.assign(state, { phase: 'error', message: reason || `执行失败（exit ${code}）`, error: reason })
          current = null
          resolve({ ok: false, error: state.message, code })
          return
        }
        const extra = await onDone(out, err)
        Object.assign(state, { phase: 'done', message: '完成' })
        current = null
        resolve({ ok: true, ...extra })
      } catch (e) {
        Object.assign(state, { phase: 'error', message: String(e.message || e).slice(0, 200), error: String(e.message || e) })
        current = null
        resolve({ ok: false, error: state.message })
      }
    })
  })

  current = { child, promise }
  return { done: promise, already: false }
}

// 发起（或加入进行中的）同步；pool 为可选卡池关键词
export function syncStart({ pool = null } = {}) {
  return _runLocked({
    job: 'sync',
    pool,
    args: ['ark_gacha.py', 'analyze', '--json', ...(pool ? ['--pool', String(pool)] : [])],
    timeoutMs: 190_000,
    async onDone(out) {
      let terraError = null
      let data
      try {
        data = JSON.parse(out)
      } catch {
        throw new Error(`同步结果解析失败：${out.trim().slice(0, 120) || '空输出'}`)
      }
      const report = data.report || {}
      // 记录账号 UID：切换账号后旧账号缓存不会被误当成新账号数据展示
      if (!pool) writeJsonAtomic(STATS_CACHE, { uid: localAuthInfo().uid || null, generated_at: new Date().toISOString(), report })
      state.message = '正在刷新泰拉图鉴…'
      const terraR = await runHelper('dsh_status.py', ['terra'], { timeoutMs: 120_000 }).catch((e) => e)
      terraError = terraR && (terraR instanceof Error || terraR.code !== 0) ? String(terraR.message || terraR.stderr || `terra exit ${terraR.code}`).slice(0, 160) : null
      return { terraError, report, filtered: Boolean(pool) }
    },
  })
}

// 发起（或加入进行中的）报告生成：与同步共用互斥锁，返回结构化产物路径
export function reportStart({ kind = 'both', theme = 'B', pool = null } = {}) {
  const safeKind = ['poster', 'html', 'both'].includes(kind) ? kind : 'both'
  const safeTheme = theme === 'A' ? 'A' : 'B'
  const args = ['ark_gacha.py', 'analyze', '--quiet', '--theme', safeTheme]
  if (safeKind !== 'html') args.push('--poster')
  if (safeKind !== 'poster') args.push('--html')
  if (pool) args.push('--pool', String(pool))

  return _runLocked({
    job: 'report',
    pool,
    args,
    timeoutMs: 265_000,
    async onDone(_out, err) {
      const files = []
      const posterPng = err.match(/海报已生成: (.+)/)
      const posterHtml = err.match(/海报 HTML 已生成（未找到 Chrome[^:]*）: (.+)/)
      const htmlReport = err.match(/HTML 报告已生成: ([^（\n]+)/)
      let degraded = false
      if (posterPng) files.push({ path: posterPng[1].trim(), role: 'poster', kind: 'img' })
      if (posterHtml) {
        degraded = true
        files.push({ path: posterHtml[1].trim(), role: 'poster', kind: 'html' })
      }
      if (htmlReport) files.push({ path: htmlReport[1].trim(), role: 'html', kind: 'html' })
      if (!files.length) throw new Error(`未解析到产物路径：${err.slice(-240)}`)
      for (const f of files) {
        if (!existsSync(f.path)) throw new Error(`产物文件不存在：${f.path}`)
        f.name = basename(f.path)
        f.url = '/arkbox/reports/' + encodeURIComponent(f.name)
      }
      return { files, degraded, theme: safeTheme, kind: safeKind }
    },
  })
}
