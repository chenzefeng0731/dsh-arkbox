// ArkBox DSH 插件 · Python 运行器
// 探测 py -3 / python / python3（Windows 优先 py -3 并避开商店占位符，要求 Python ≥ 3.9），
// spawn 包内 core/scripts 的脚本，UTF-8 安全解码，隔离 stdout(JSON) 与 stderr(进度)，超时杀进程树。
// 所有产物/写操作都发生在 Host 进程（模型 bash 沙箱外）。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('..', import.meta.url))
export const CORE_SCRIPTS = join(ROOT, 'core', 'scripts')
export const PY_HELPERS = join(ROOT, 'py')

const IS_WIN = process.platform === 'win32'
const CANDIDATES = IS_WIN ? [['py', '-3'], 'python', 'python3'] : ['python3', 'python']

let cached = null

// 便携版 Python（pybootstrap 一键配置的产物）：免安装、免管理员，仅 Windows 有意义
export const EMBED_DIR = join(homedir(), '.arkbox', 'runtime', 'python')
export const EMBED_PY = join(EMBED_DIR, 'python.exe')

export function resetPythonCache() { cached = null }

function embeddedPython() {
  if (process.platform !== 'win32' || !existsSync(EMBED_PY)) return null
  return { bin: EMBED_PY, pre: [], version: 'embedded', tooOld: false }
}

export function pythonEnv(extra = {}) {
  return {
    ...process.env,
    ARKBOX_NO_OPEN: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONUTF8: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    ...extra,
  }
}

// 给 stdout/stderr 挂上 StringDecoder：跨 chunk 的多字节中文字符不会被切出 U+FFFD
export function attachUtf8(streams) {
  for (const s of streams) if (s && typeof s.setEncoding === 'function') s.setEncoding('utf8')
}

// Windows 下 SIGKILL 只杀直接子进程（py 启动器/无头 Chrome 会残留），用 taskkill 清整棵树
export function killTree(child) {
  if (!child || child.killed || !child.pid) return
  if (IS_WIN) {
    try { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }) } catch { /* 已退出 */ }
  } else {
    try { child.kill('SIGKILL') } catch { /* 已退出 */ }
  }
}

export function parseVersion(text) {
  const m = String(text || '').match(/Python\s+(\d+)\.(\d+)(?:\.(\d+))?/i)
  return m ? { major: +m[1], minor: +m[2], patch: +(m[3] || 0) } : null
}

// 版本探测失败不阻断（fail-open）：直接返回第一个候选，spawn 时报错更直观
// Windows 已知安装位置兜底：经典安装器（Programs\Python）、系统级、新版 Python Manager（Local\Python\bin）
// 覆盖"装了但没进 PATH"（含 python.org 新版管理器安装的 %LOCALAPPDATA%\Python 布局）
// 已知安装位置的候选收集与排序（纯逻辑，注入 readdir 供测试）
export function collectKnownExes(dirs, listDir, existsFn = existsSync) {
  const exes = []
  for (const d of dirs) {
    let names = []
    try { names = listDir(d) || [] } catch { /* 目录不存在 */ }
    for (const name of names) {
      const p = join(d, name)
      if (/^python(\d+\.\d+)?\.exe$/i.test(name)) exes.push(p)
      else if (existsFn(join(p, 'python.exe'))) exes.push(join(p, 'python.exe'))
    }
  }
  // 版本号大的优先（python3.12.exe > python3.11.exe > python.exe）
  const ver = (s2) => { const m = s2.match(/(\d+)\.(\d+)/); return m ? (+m[1]) * 100 + (+m[2]) : -1 }
  exes.sort((a, b) => ver(b) - ver(a))
  return exes
}

function probeWellKnown() {
  if (process.platform !== 'win32') return null
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const dirs = [
    join(local, 'Programs', 'Python'),
    process.env['ProgramFiles'] || '',
    join(local, 'Python', 'bin'),
    join(local, 'Python'),
  ].filter(Boolean)
  const exes = collectKnownExes(dirs, readdirSync)
  for (const bin of exes) {
    try {
      const r = spawnSync(bin, ['--version'], { timeout: 8000, windowsHide: true })
      if (r.status === 0) {
        const text = (r.stdout || r.stderr || '').toString().trim().split('\n')[0]
        const ver = parseVersion(text)
        if (ver && (ver.major > 3 || (ver.major === 3 && ver.minor >= 9))) return { bin, pre: [], version: text || 'known', tooOld: false }
      }
    } catch { /* 试下一个 */ }
  }
  return null
}

export function findPython() {
  if (cached) return cached
  const emb = embeddedPython()
  if (emb) { cached = emb; return cached }
  for (const cand of CANDIDATES) {
    const [bin, ...pre] = Array.isArray(cand) ? cand : [cand]
    try {
      const r = spawnSync(bin, [...pre, '--version'], { timeout: 8000, windowsHide: true })
      if (r.status === 0) {
        const text = (r.stdout || r.stderr || '').toString().trim().split('\n')[0]
        const ver = parseVersion(text)
        if (ver && (ver.major < 3 || (ver.major === 3 && ver.minor < 9))) {
          cached = { bin, pre, version: text, tooOld: true }
          return cached
        }
        const where = spawnSync(IS_WIN ? 'where' : 'which', [bin], { encoding: 'utf8', windowsHide: true, timeout: 3000 })
        const firstPath = String(where.stdout || '').split(/\r?\n/)[0]
        if (IS_WIN && /\\WindowsApps\\/i.test(firstPath)) continue
        cached = { bin, pre, version: text || 'unknown', tooOld: false }
        return cached
      }
    } catch { /* 试下一个 */ }
  }
  const known = probeWellKnown()
  if (known) { cached = known; return cached }
  cached = { bin: CANDIDATES[0][0] || 'python3', pre: Array.isArray(CANDIDATES[0]) ? CANDIDATES[0].slice(1) : [], version: null, tooOld: false }
  return cached
}

export function pythonInfo() {
  const p = findPython()
  return {
    ok: p.version != null && !p.tooOld,
    version: p.version,
    bin: [p.bin, ...p.pre].join(' '),
    error: p.tooOld ? `需要 Python 3.9+，当前为 ${p.version}` : (p.version ? null : '未找到 Python 3.9+，请先安装 python.org 版本'),
    bootstrap: process.platform === 'win32' && (p.version == null || p.tooOld),
  }
}

// 缺 Python 时的统一人话指引（登录/同步/报告、面板、工具输出共用）
export function pythonGuide() {
  return '未检测到 Python 3.9+ 运行环境。ArkBox 的扫码登录与数据同步都依赖本机 Python：'
    + '请打开 python.org/downloads 下载安装（Windows 安装时务必勾选 "Add python.exe to PATH"），'
    + '安装完成后重启 DeepSeek Harness，再重新扫码。'
}

// 预检：缺 Python / 版本过低直接抛错（消息即安装指引），调用方无需再解析 ENOENT
export function ensurePython() {
  const p = findPython()
  if (p.tooOld) throw new Error(`Python 版本过低（当前 ${p.version}）。ArkBox 需要 Python 3.9+，请升级后重启 DSH。`)
  if (p.version == null) throw new Error(pythonGuide())
  return p
}

// 统一 spawn：windowsHide + UTF-8 环境 + 解码器
export function spawnPython(args, { cwd, env } = {}) {
  const p = findPython()
  if (p.tooOld) throw new Error(`Python 版本过低：${p.version}，ArkBox 需要 Python 3.9 或更高版本`)
  const child = spawn(p.bin, [...p.pre, ...args], {
    cwd: cwd || CORE_SCRIPTS,
    env: env || pythonEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  attachUtf8([child.stdout, child.stderr])
  return child
}

// 运行 core/scripts 里的脚本（ark_* / skland_core）
export function runCore(script, args = [], { timeoutMs = 60_000, scriptsDir = CORE_SCRIPTS } = {}) {
  return runScript(join(scriptsDir, script), args, { timeoutMs, cwd: scriptsDir })
}

// 运行插件自带 py/ 助手（自动注入 core/scripts 到 PYTHONPATH 供 import ark_*）
export function runHelper(script, args = [], { timeoutMs = 60_000 } = {}) {
  const sep = IS_WIN ? ';' : ':'
  const env = pythonEnv({
    PYTHONPATH: CORE_SCRIPTS + (process.env.PYTHONPATH ? sep + process.env.PYTHONPATH : ''),
  })
  return runScript(join(PY_HELPERS, script), args, { timeoutMs, cwd: CORE_SCRIPTS, env })
}

export function runScript(script, args = [], { timeoutMs = 60_000, cwd, env } = {}) {
  if (!existsSync(script)) {
    return Promise.reject(Object.assign(new Error(`脚本不存在: ${script}`), { code: 127 }))
  }
  let child
  try {
    child = spawnPython([script, ...args.map(String)], { cwd, env })
  } catch (e) {
    return Promise.reject(e)
  }
  return new Promise((resolve, reject) => {
    let out = '', err = ''
    let killed = false
    const timer = setTimeout(() => {
      killed = true
      killTree(child)
    }, timeoutMs)
    child.stdout.on('data', (c) => { out += c })
    child.stderr.on('data', (c) => { err += c })
    child.on('error', (e) => {
      clearTimeout(timer)
      if (e && e.code === 'ENOENT') e.message = `未找到 Python（${e.path || 'python3'}），请安装 Python 3.9+ 并加入 PATH`
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      const r = { code: code ?? -1, stdout: out, stderr: err, killed }
      if (killed) reject(Object.assign(new Error(`超时（${timeoutMs / 1000}s）`), { ...r, code: 124 }))
      else resolve(r)
    })
  })
}

// analyze --json 的 stdout 是纯 JSON；解析失败时优先给出可读原因，不把 JS 的 Unexpected token 甩给玩家
export async function runJson(script, args = [], opts = {}) {
  const r = await runCore(script, args, opts)
  if (r.code !== 0) {
    const reason = (r.stderr || r.stdout || '').trim().split('\n').filter(Boolean).slice(-2).join('；')
    throw Object.assign(new Error(reason || `脚本退出码 ${r.code}`), { ...r })
  }
  try {
    return { data: JSON.parse(r.stdout), raw: r }
  } catch {
    const plain = r.stdout.trim().split('\n')[0] || r.stderr.trim().split('\n')[0] || '空输出'
    throw Object.assign(new Error(`同步未返回有效数据：${plain.slice(0, 160)}`), { ...r })
  }
}
