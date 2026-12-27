// 便携 Python 一键配置（Windows）：检测无 Python 时，从 python.org 官方下载
// embeddable package（~11MB zip，免安装/免管理员/不写注册表），解压到 ~/.arkbox/runtime/python，
// 供 findPython() 优先选用。下载用 PowerShell Invoke-WebRequest（走系统代理），
// 解压优先系统自带 tar（Win10+），失败回退 Expand-Archive。全程由用户在登录页显式点击发起。
import { existsSync, mkdirSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

import { EMBED_DIR, EMBED_PY, killTree, parseVersion, resetPythonCache } from './runner.js'

// 版本回退链 × 下载源回退链：国内镜像优先，官方最后（国内直连 python.org 经常超时）
const VERSIONS = ['3.11.9', '3.11.8', '3.11.7', '3.10.11']
const MIRRORS = [
  'https://registry.npmmirror.com/-/binary/python',
  'https://mirrors.huaweicloud.com/python',
  'https://www.python.org/ftp/python',
]
const MAX_BYTES = 40 * 1024 * 1024
const IS_WIN = process.platform === 'win32'

const state = { phase: 'idle', message: '', percent: 0, since: null, supported: IS_WIN }
let running = null

export function pyBootstrapState() {
  return { ...state, running: Boolean(running) }
}

function ps(args, timeoutMs) {
  return spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ...args], { windowsHide: true, timeout: timeoutMs })
}

// 传输命令构造（纯函数，供测试断言形状）：curl 走 CDN/重定向友好参数；IWR 用 -Uri（-LiteralPath 不存在于 IWR）
const CURL_BIN = process.platform === 'win32' ? 'curl.exe' : 'curl'
export function curlArgs(url, dest) { return ['-fsSL', '-o', dest, url] }
export function iwrScript(url, dest) {
  return `$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri "${url}" -OutFile "${dest}" -UseBasicParsing`
}

// 异步执行并回收：spawnSync 会阻塞事件循环，而本进程还伺服面板（下载期间轮询会冻结），必须让出
function runCollect(cmd, args, { timeoutMs = 300_000, env = process.env } = {}) {
  return new Promise((resolve) => {
    let child
    try { child = spawn(cmd, args, { windowsHide: true, env }) } catch (e) { resolve({ code: -1, stderr: String(e.message || e) }); return }
    let stderr = ''
    const timer = setTimeout(() => killTree(child), timeoutMs)
    child.stderr.on('data', (c) => { stderr += c })
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stderr: String(e.message || e) }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stderr }) })
  })
}

async function download(url, dest, env = process.env) {
  // 双传输回退：curl（Win10+ 自带 curl.exe；POSIX 亦有；尊重代理环境变量）→ Invoke-WebRequest（走系统代理）
  let lastErr = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    const c = await runCollect(CURL_BIN, curlArgs(url, dest), { timeoutMs: 300_000, env })
    if (c.code === 0 && existsSync(dest) && statSync(dest).size > 0) return
    lastErr = c.stderr || `curl exit ${c.code}`
    try { if (existsSync(dest)) unlinkSync(dest) } catch { /* 忽略 */ }
    const r = await runCollect('powershell', ['-NoProfile', '-NonInteractive', '-Command', iwrScript(url, dest)], { timeoutMs: 300_000, env })
    if (r.code === 0 && existsSync(dest) && statSync(dest).size > 0) return
    lastErr = r.stderr || `iwr exit ${r.code}`
    try { if (existsSync(dest)) unlinkSync(dest) } catch { /* 忽略 */ }
  }
  throw new Error(`网络下载失败（已尝试国内镜像与官方源）：${lastErr.slice(0, 120)}`)
}
// 测试钩子：仅测试用
export const _test = { download }

function extract(zip, dest) {
  mkdirSync(dest, { recursive: true })
  const tar = spawnSync('tar', ['-xf', zip, '-C', dest], { windowsHide: true, timeout: 120_000 })
  if (tar.status === 0 && existsSync(EMBED_PY)) return
  const r = ps([`Expand-Archive -LiteralPath "${zip}" -DestinationPath "${dest}" -Force`], 120_000)
  if (r.status !== 0 || !existsSync(EMBED_PY)) throw new Error('解压失败')
}

export function startPyBootstrap() {
  if (!IS_WIN) return Promise.resolve({ ok: false, error: '一键配置仅支持 Windows；请手动安装 Python 3.9+（python.org）' })
  if (running) return running
  Object.assign(state, { phase: 'downloading', message: '准备下载…', percent: 5, since: Date.now() })
  running = (async () => {
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64'
    const tmp = join(EMBED_DIR, `py-embed-${process.pid}.zip`)
    try {
      mkdirSync(EMBED_DIR, { recursive: true })
      let lastErr = null
      outer:
      for (const v of VERSIONS) {
        for (const base of MIRRORS) {
          const url = `${base}/${v}/python-${v}-embed-${arch}.zip`
          try {
            Object.assign(state, { message: `下载便携 Python ${v}（约 11MB）…`, percent: 10 })
            await download(url, tmp)
            if (statSync(tmp).size > MAX_BYTES) throw new Error('下载文件异常过大')
            Object.assign(state, { phase: 'extracting', message: '解压到本机目录…', percent: 70 })
            extract(tmp, EMBED_DIR)
            break outer
          } catch (e) {
            lastErr = e
            try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* 忽略 */ }
          }
        }
      }
      if (!existsSync(EMBED_PY)) throw lastErr || new Error('下载失败')
      Object.assign(state, { phase: 'verifying', message: '校验 Python …', percent: 90 })
      const ver = spawnSync(EMBED_PY, ['--version'], { windowsHide: true, timeout: 30_000 })
      const text = ((ver.stdout || '') + (ver.stderr || '')).toString().trim()
      const parsed = parseVersion(text)
      if (!parsed || parsed.major < 3 || (parsed.major === 3 && parsed.minor < 9)) throw new Error(`便携版校验异常：${text || '无输出'}`)
      Object.assign(state, { phase: 'done', message: `Python ${parsed.major}.${parsed.minor} 就绪`, percent: 100 })
      return { ok: true, version: text }
    } catch (e) {
      Object.assign(state, { phase: 'error', message: `自动配置失败：${e.message}（已尝试国内镜像与官方源）。可点下方重试，或改用手动安装。` })
      return { ok: false, error: state.message }
    } finally {
      try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* 忽略 */ }
      resetPythonCache() // 让 findPython 重新探测以识别便携版
      running = null
    }
  })()
  return running
}
