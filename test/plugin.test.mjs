// ArkBox 插件基础测试：node --test test/*.test.mjs
// 覆盖：包元数据合规、工具 schema 合规、安全纯函数（safeFile 思路/白名单）、
//      登录状态机单例、Python 运行器探测（fail-open）。
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const ROOT = new URL('..', import.meta.url).pathname
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

test('package.json：dsh 插件元数据合规', () => {
  assert.equal(pkg.name, 'dsh-arkbox')
  assert.equal(pkg.license, 'MIT')
  assert.ok(pkg.dsh?.bundle?.patch, '缺少 dsh.bundle.patch')
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.ok(pkg.engines?.dsh, '缺少 engines.dsh 声明')
  assert.ok(pkg.files.includes('core') && pkg.files.includes('panel'), 'files 需含 core 与 panel')
  assert.equal(pkg.icon, './icon.svg')
})

test('cordis.patch.yml 插入 id 与包名一致', () => {
  const yml = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  assert.match(yml, /id:\s*arkbox/)
  assert.match(yml, /name:\s*'dsh-arkbox'/)
})

test('locale 双语 meta 齐全', () => {
  for (const l of ['zh', 'en']) {
    const j = JSON.parse(readFileSync(join(ROOT, 'locale', `${l}.json`), 'utf8'))
    assert.ok(j.meta?.title && j.meta?.description, `${l} 缺 meta`)
    assert.ok(j.meta.description.length > 80, `${l} description 应说明用法与限制`)
  }
})

test('P2：插件详情文档与预览 SVG 合规（存在、打包、无 text/script 标签）', () => {
  assert.ok(pkg.files.includes('docs'), 'package.json files 需包含 docs')
  for (const l of ['zh', 'en']) {
    const j = JSON.parse(readFileSync(join(ROOT, 'locale', `${l}.json`), 'utf8'))
    const rel = j.meta.detail
    assert.ok(rel && rel.startsWith('docs/'), `${l} 缺少 meta.detail`)
    const md = readFileSync(join(ROOT, rel), 'utf8').trim()
    const m = md.match(/^!\[[^\]]+\]\(([^)]+)\)$/)
    assert.ok(m, `${rel} 应为单图文档`)
    const svg = readFileSync(join(ROOT, 'docs', m[1]), 'utf8')
    assert.match(svg, /width="640" height="300" viewBox="0 0 640 300"/)
    assert.doesNotMatch(svg, /<text\b|<script\b|foreignObject|@font-face/)
  }
})

test('P2：报告路由带 CSP 沙箱与 no-referrer，面板预览 iframe 带 sandbox', () => {
  const hostSrc = readFileSync(join(ROOT, 'lib/index.js'), 'utf8')
  assert.match(hostSrc, /Content-Security-Policy.*sandbox allow-scripts allow-downloads/)
  assert.match(hostSrc, /Referrer-Policy.*no-referrer/)
  const panelSrc = readFileSync(join(ROOT, 'panel/app.js'), 'utf8')
  assert.match(panelSrc, /sandbox="allow-scripts allow-downloads"/)
})

test('账号切换：统计与图鉴缓存按 UID 隔离，旧版缓存仅同昵称认领并回填 UID', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync: readF, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { spawnSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 'arkbox-uid-'))
  try {
    mkdirSync(join(home, '.arkbox', 'cache'), { recursive: true })
    writeFileSync(join(home, '.arkbox', 'cache', 'dsh_stats.json'), JSON.stringify({
      generated_at: '2026-12-13T13:00:00', report: { doctor: { nick: '账号A' }, totals: { pulls: 100 } },
    }))
    const script = `import { readStatsFor } from ${JSON.stringify(join(ROOT, 'lib/cache.js'))};
const forB = readStatsFor('222', '账号B');
const forA = readStatsFor('111', '账号A');
console.log(JSON.stringify({ forB, forA: !!forA, savedUid: JSON.parse(require('node:fs').readFileSync(${JSON.stringify(join(home, '.arkbox', 'cache', 'dsh_stats.json'))}, 'utf8')).uid }));`
    // ESM 无 require，改用 fs 读取
    const scriptEsm = script.replace("require('node:fs').readFileSync", "(await import('node:fs')).readFileSync")
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', scriptEsm], {
      env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 10_000,
    })
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout.trim())
    assert.equal(out.forB, null, '账号B不得读到账号A的统计缓存')
    assert.equal(out.forA, true)
    assert.equal(out.savedUid, '111', '同昵称旧缓存应回填 UID')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('账号切换：/api/status 不泄露 uid，新账号不串旧缓存且标记 needsSync', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { spawnSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 'arkbox-status-'))
  try {
    mkdirSync(join(home, '.arkbox', 'cache'), { recursive: true })
    writeFileSync(join(home, '.arkbox', 'credentials.json'), JSON.stringify({
      hg_token: 'x', cred: 'y', uid: '222', nick_name: '账号B',
    }))
    writeFileSync(join(home, '.arkbox', 'cache', 'dsh_stats.json'), JSON.stringify({
      uid: '111', generated_at: '2026-12-13T13:00:00', report: { doctor: { nick: '账号A' }, totals: { pulls: 100 } },
    }))
    const script = `import { apply } from ${JSON.stringify(join(ROOT, 'lib/index.js'))};
let route;
const ctx = { tools: { register() {} }, webServer: { register(r) { route = r.handler } }, effect(fn) { fn() } };
apply(ctx, {});
let body = '';
const res = { writeHead() {}, end(s) { body = s }, setHeader() {} };
await route({ method: 'GET', url: '/arkbox/api/status', headers: {} }, res);
const j = JSON.parse(body);
console.log(JSON.stringify({ nick: j.auth.nick, hasUid: 'uid' in j.auth, stats: j.stats, needsSync: j.needsSync, hasWorks: Array.isArray(j.works) }));`
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 15_000,
    })
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout.trim())
    assert.equal(out.nick, '账号B')
    assert.equal(out.hasUid, false, 'UID 绝不随 /api/status 下发给前端')
    assert.equal(out.stats, null, '新账号不得继承旧账号统计')
    assert.equal(out.needsSync, true, '新账号无缓存时应标记 needsSync 触发自动同步')
    assert.equal(out.hasWorks, true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('账号切换：二维码异步生成后 waitForQr 与 loginState 能拿到新码', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { spawnSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'arkbox-qr-flow-'))
  try {
    // 复制 lib 到临时目录，并用桩 skland_core.py 替代真实网络登录
    const { cpSync } = await import('node:fs')
    cpSync(join(ROOT, 'lib'), join(dir, 'lib'), { recursive: true })
    mkdirSync(join(dir, 'core', 'scripts'), { recursive: true })
    writeFileSync(join(dir, 'core', 'scripts', 'skland_core.py'), [
      'import sys, time, os',
      'time.sleep(0.4)',
      'out = sys.argv[2]',
      'os.makedirs(os.path.dirname(out), exist_ok=True)',
      'open(out, "wb").write(b"\\x89PNG\\r\\n\\x1a\\n")',
      'print("QR_SAVED: " + out, flush=True)',
      'time.sleep(0.5)',
    ].join('\n'))
    const home = join(dir, 'home')
    mkdirSync(join(home, '.arkbox'), { recursive: true })
    writeFileSync(join(home, '.arkbox', 'credentials.json'), JSON.stringify({ hg_token: 'x', cred: 'y', uid: '111', nick_name: '账号A' }))
    const script = `import { loginStart, waitForQr, loginState } from ${JSON.stringify(join(dir, 'lib/login.js'))};
const r = loginStart({ force: true });
const first = loginState().qr;
const ok = await waitForQr(4000);
const after = loginState().qr;
process.exit(0);
console.log(JSON.stringify({ first, ok, after }));`
    // process.exit 前要输出，调整顺序
    const script2 = script.replace('process.exit(0);\nconsole.log', 'console.log').replace("console.log(JSON.stringify({ first, ok, after }));", "console.log(JSON.stringify({ first, ok, after })); process.exit(0);")
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script2], {
      env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 10_000,
    })
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout.trim())
    assert.equal(out.first, null, '启动瞬间旧码已清除，不展示旧二维码')
    assert.equal(out.ok, true, 'waitForQr 应等到新二维码落盘')
    assert.equal(out.after, '/arkbox/qr.png', '落盘后 loginState 返回可渲染的二维码地址')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('icon.svg 存在且为候选 A 档案单稿', () => {
  const svg = readFileSync(join(ROOT, 'icon.svg'), 'utf8')
  assert.match(svg, /M5\.5 3\.5h8l5 5v12h-13z/)
  assert.match(svg, /18\.4 14\.9l2\.1 1\.25v2\.5/)
})

test('core/MANIFEST.json 记录主线 commit', () => {
  const m = JSON.parse(readFileSync(join(ROOT, 'core', 'MANIFEST.json'), 'utf8'))
  assert.equal(m.source, 'arknights-arkbox')
  assert.match(m.source_commit || '', /^[0-9a-f]{40}$/)
  assert.ok(m.files.length >= 20)
})

const { TOOLS } = await import('../lib/tools.js')

test('三工具齐全且命名规范', () => {
  const names = TOOLS.map((t) => t.name)
  assert.deepEqual(names.sort(), ['arkbox_login', 'arkbox_report', 'arkbox_sync'])
})

test('工具 schema 合规（原始 JSON Schema 自检）', () => {
  for (const t of TOOLS) {
    assert.ok(t.description.length > 30, `${t.name} description 过短`)
    assert.equal(t.parameters.type, 'object')
    assert.ok(t.output?.schema && Array.isArray(t.output.render({}, { text: 'x', files: [], pulls: 0, six: 0, title: '' })), `${t.name} output.render`)
    assert.ok(t.timeoutMs >= 60_000, `${t.name} 长任务需显式 timeoutMs`)
  }
  const sync = TOOLS.find((t) => t.name === 'arkbox_sync')
  assert.ok(!sync.parameters.required?.length, 'sync 参数应全可选')
  const report = TOOLS.find((t) => t.name === 'arkbox_report')
  assert.deepEqual(report.parameters.properties.kind.enum, ['poster', 'html', 'both'])
})

test('工具 description 含隐私与凭证提示', () => {
  const login = TOOLS.find((t) => t.name === 'arkbox_login')
  assert.match(login.description, /凭证/)
  for (const t of TOOLS) assert.match(t.description, /arkbox/i)
})

test('报告白名单：只允许 .html/.png', async () => {
  const { REPORT_EXTS } = await import('../lib/cache.js')
  assert.ok(REPORT_EXTS.has('.html') && REPORT_EXTS.has('.png'))
  assert.ok(!REPORT_EXTS.has('.json') && !REPORT_EXTS.has('.py') && !REPORT_EXTS.has(''))
})

test('登录状态机：单例与状态形状', async () => {
  const { loginState, loginCancel, isLoginRunning } = await import('../lib/login.js')
  const s = loginState()
  assert.ok(['idle', 'running', 'scanned', 'confirmed', 'timeout', 'error', 'cancelled'].includes(s.phase))
  assert.equal(typeof isLoginRunning(), 'boolean')
  assert.equal(loginCancel(), false, '无进行中的登录时 cancel 返回 false')
})

test('Python 探测 fail-open 与包内路径', async () => {
  const { findPython, pythonInfo, CORE_SCRIPTS } = await import('../lib/runner.js')
  const p = findPython()
  assert.ok(p.bin, '总有兜底候选（fail-open）')
  const info = pythonInfo()
  assert.equal(typeof info.ok, 'boolean')
  assert.ok(CORE_SCRIPTS.endsWith(join('core', 'scripts')))
})

test('sync_core 幂等：二次运行不产生差异清单（干跑校验文件镜像）', () => {
  // 同步脚本自身由 Python 侧测试；此处校验当前 core 与 MANIFEST 一致
  const m = JSON.parse(readFileSync(join(ROOT, 'core', 'MANIFEST.json'), 'utf8'))
  for (const f of m.files) {
    const st = statSync(join(ROOT, 'core', f.path))
    assert.equal(st.size, f.bytes, `${f.path} 大小与 MANIFEST 不符（先跑 tools/sync_core.py）`)
  }
})

test('P0：已登录时 loginStart 直接短路，不生成二维码也不残留旧码', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { spawnSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 'arkbox-p0-'))
  try {
    mkdirSync(join(home, '.arkbox', 'cache'), { recursive: true })
    writeFileSync(join(home, '.arkbox', 'credentials.json'), JSON.stringify({
      hg_token: 'dummy', cred: 'dummy', cred_token: 'dummy', uid: '123', nick_name: '测试博士',
    }))
    const staleQr = join(home, '.arkbox', 'cache', 'dsh_login_qr.png')
    writeFileSync(staleQr, 'stale')
    const script = `import { loginStart, loginState } from ${JSON.stringify(join(ROOT, 'lib/login.js'))};
const r = loginStart();
const out = { alreadyLoggedIn: r.alreadyLoggedIn, nick: r.nick, qr: loginState().qr };
console.log(JSON.stringify(out));`
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 10_000,
    })
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout.trim())
    assert.equal(out.alreadyLoggedIn, true)
    assert.equal(out.nick, '测试博士')
    assert.equal(out.qr, null, '空闲态不应暴露旧二维码')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('P0：dsh_status.py status 纯离线读取，网络全断也不误判登出', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { spawnSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 'arkbox-offline-'))
  try {
    mkdirSync(join(home, '.arkbox'), { recursive: true })
    writeFileSync(join(home, '.arkbox', 'credentials.json'), JSON.stringify({
      hg_token: 'dummy', cred: 'dummy', cred_token: 'dummy', uid: '123', nick_name: '离线博士',
    }))
    const t0 = Date.now()
    const r = spawnSync('python3', [join(ROOT, 'py/dsh_status.py'), 'status'], {
      env: { ...process.env, HOME: home, PYTHONPATH: join(ROOT, 'core/scripts') },
      encoding: 'utf8', timeout: 5000,
    })
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout)
    assert.equal(out.auth.logged_in, true)
    assert.equal(out.auth.nick, '离线博士')
    assert.notEqual(out.auth.healthy, false, '未在线核验时不得标 healthy=false')
    assert.ok(Date.now() - t0 < 3000, 'status 应秒回，不阻塞网络请求')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('P0：runJson 对非 JSON 输出给出可读错误而非 Unexpected token', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { runJson } = await import('../lib/runner.js')
  const dir = mkdtempSync(join(tmpdir(), 'arkbox-json-'))
  try {
    writeFileSync(join(dir, 'bad.py'), 'import sys\nprint("没有匹配「xx」的卡池目录")\nsys.exit(2)\n')
    writeFileSync(join(dir, 'zero.py'), 'print("没有匹配「xx」的卡池目录")\n')
    await assert.rejects(() => runJson('bad.py', [], { scriptsDir: dir }), /没有匹配/)
    // stdout 非 JSON 但 exit 0 时也不抛 Unexpected token
    await assert.rejects(() => runJson('zero.py', [], { scriptsDir: dir }), /同步未返回有效数据：没有匹配/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P1：作品配对支持纯 HTML 报告、无 Chrome 降级 HTML，并按时间戳精确配对', async () => {
  const { pairWorksFromReports } = await import('../lib/cache.js')
  const reports = [
    { file: 'poster_20261213_130000.png', mtime: 1000, bytes: 800, url: '/p1' },
    { file: 'gacha_20261213_130000.html', mtime: 1001, bytes: 2000, url: '/h1' },
    { file: 'poster_20261213_130100.html', mtime: 2000, bytes: 500, url: '/p2' }, // 无 Chrome 降级
    { file: 'gacha_20261213_130200.html', mtime: 3000, bytes: 2100, url: '/h3' }, // 纯 HTML 报告
    { file: 'poster_20261213_130300.png', mtime: 4000, bytes: 900, url: '/p4' },
    { file: 'gacha_20261213_130259.html', mtime: 4001, bytes: 2200, url: '/h5' }, // 秒级不同时间戳不串配，独立成卡
    { file: 'poster_20261101_1334.png', mtime: 5000, bytes: 900, url: '/p6' },
    { file: 'gacha_20261101_1335.html', mtime: 5001, bytes: 2200, url: '/h7' }, // 旧版分钟级跨分钟兜底配对
  ]
  const works = pairWorksFromReports(reports)
  assert.equal(works.length, 6)
  const byId = Object.fromEntries(works.map((w) => [w.id, w]))
  assert.equal(byId['20261101_1334'].html.file, 'gacha_20261101_1335.html')
  assert.equal(byId['20261213_130000'].html.file, 'gacha_20261213_130000.html')
  assert.equal(byId['20261213_130300'].html, null, '秒级不同时间戳不串配')
  assert.equal(byId['20261213_130259'].poster, null)
  assert.equal(byId['20261213_130200'].poster, null, '纯 HTML 报告必须独立成卡')
  assert.equal(byId['20261213_130100'].poster.kind, 'html', '降级 poster_*.html 不得当作 PNG 渲染')
  assert.equal(byId['20261213_130100'].html, null, '不得跨时间戳抢配其他报告的 HTML')
})

test('P1：删除作品拒绝路径穿越与非白名单文件', async () => {
  const { deleteWorkFiles } = await import('../lib/cache.js')
  const deleted = deleteWorkFiles(['../../credentials.json', '../cache/dsh_stats.json', '/etc/hosts', 'random.html'])
  assert.deepEqual(deleted, [])
})

test('P1：reportStart 与 syncStart 共用互斥锁', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { spawnSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 'arkbox-lock-'))
  try {
    mkdirSync(join(home, '.arkbox'), { recursive: true })
    writeFileSync(join(home, '.arkbox', 'credentials.json'), JSON.stringify({ hg_token: 'x', cred: 'x', uid: '1', nick_name: 't' }))
    const script = `import { syncStart, reportStart } from ${JSON.stringify(join(ROOT, 'lib/sync.js'))};
const a = syncStart();
const b = reportStart({ theme: 'A' });
console.log(JSON.stringify({ aAlready: a.already, bAlready: b.already, same: a.done === b.done }));`
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 10_000,
    })
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout.trim())
    assert.equal(out.aAlready, false)
    assert.equal(out.bAlready, true, '同步进行中时报告请求应加入同一任务而不是并发写归档')
    assert.equal(out.same, true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('Python 缺失指引：pythonGuide 含安装要点，ensurePython 在可用环境返回解释器', async () => {
  const { pythonGuide, ensurePython, pythonInfo } = await import('../lib/runner.js')
  const g = pythonGuide()
  assert.match(g, /Python 3\.9/)
  assert.match(g, /PATH/)
  assert.match(g, /python\.org/)
  const p = ensurePython()
  assert.ok(p && typeof p.bin === 'string')
  const info = pythonInfo()
  assert.equal(typeof info.ok, 'boolean')
  assert.equal(info.ok, true, '开发机应装有可用 Python')
})

test('便携 Python 引导：状态形状与 bootstrap 标记', async () => {
  const { pythonInfo, EMBED_PY } = await import('../lib/runner.js')
  const { pyBootstrapState, startPyBootstrap } = await import('../lib/pybootstrap.js')
  const info = pythonInfo()
  assert.equal(typeof info.bootstrap, 'boolean')
  assert.equal(info.bootstrap, false, '开发机有 Python，不应提示一键配置')
  const st = pyBootstrapState()
  assert.equal(typeof st.supported, 'boolean')
  assert.equal(st.phase, 'idle')
  assert.match(EMBED_PY, /runtime[\\/]python[\\/]python\.exe$/)
  const r = await startPyBootstrap()
  assert.equal(r.ok, false, '非 Windows 一键配置应直接拒绝')
})

test('P0：sync.js 使用的 runner 导出必须全部在 import 中（runHelper 回归）', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(join(ROOT, 'lib/sync.js'), 'utf8')
  const imp = src.match(/import \{([^}]+)\} from '\.\/runner\.js'/)
  assert.ok(imp, 'sync.js 缺少 runner.js 导入行')
  const imported = imp[1].split(',').map((s) => s.trim())
  const used = [...src.matchAll(/\b(spawnPython|runHelper|killTree|pythonInfo|ensurePython|pythonGuide|CORE_SCRIPTS|PY_HELPERS|parseVersion)\b/g)].map((m) => m[1])
  for (const name of [...new Set(used)]) assert.ok(imported.includes(name), `${name} 在 sync.js 使用但未从 runner.js 导入`)
})

test('泳道选池策略：有六星的池优先，空池按垫抽补位（朋友账号场景回归）', async () => {
  const { pickLanePools } = await import('../panel/pick.js')
  const ts = (p) => p.last_ts_ms
  const pity = (p) => p.display_pity ?? 0
  // 朋友账号形态：最近 3 池全是 1~3 抽空池，9 个六星全在更早池
  const pools = [
    { pool: '跨年欢庆·中坚', six_count: 0, display_pity: 3, last_ts_ms: 400 },
    { pool: '现实之上六百米', six_count: 0, display_pity: 1, last_ts_ms: 300 },
    { pool: '中坚寻访', six_count: 0, display_pity: 1, last_ts_ms: 200 },
    { pool: '将雪投火', six_count: 4, display_pity: 58, last_ts_ms: 150 },
    { pool: '惊奇幻想夜', six_count: 3, display_pity: 10, last_ts_ms: 140 },
    { pool: '海渊巡游', six_count: 2, display_pity: 2, last_ts_ms: 130 },
  ]
  const { top, rest } = pickLanePools(pools, { lastTsOf: ts, pityOf: pity })
  assert.deepEqual(top.map((p) => p.pool), ['将雪投火', '惊奇幻想夜', '海渊巡游'])
  assert.equal(rest.length, 3)
  assert.ok(rest.every((p) => p.six_count === 0))
  // 无六星账号：按垫抽补位
  const empty = [{ pool: 'A', six_count: 0, display_pity: 2, last_ts_ms: 3 }, { pool: 'B', six_count: 0, display_pity: 9, last_ts_ms: 2 }, { pool: 'C', six_count: 0, display_pity: 5, last_ts_ms: 1 }]
  const r2 = pickLanePools(empty, { lastTsOf: ts, pityOf: pity })
  assert.deepEqual(r2.top.map((p) => p.pool), ['B', 'C', 'A'])
})
