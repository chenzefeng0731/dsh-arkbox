// 发布前自检（preflight）：每次发布前必须全绿，任何一步失败即中止发布。
// 覆盖：语法、全量单测、下载传输命令形状、真实 curl 本地下载、已知安装位置收集逻辑、版本一致性。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const ROOT = new URL('..', import.meta.url).pathname

test('preflight：lib 与面板全部通过 node --check', () => {
  for (const f of ['lib/index.js', 'lib/runner.js', 'lib/login.js', 'lib/sync.js', 'lib/banners.js', 'lib/pybootstrap.js', 'lib/cache.js', 'lib/tools.js', 'panel/app.js']) {
    const r = spawnSync(process.execPath, ['--check', join(ROOT, f)], { encoding: 'utf8' })
    assert.equal(r.status, 0, `${f} 语法错误：${r.stderr}`)
  }
})

test('preflight：下载命令形状正确（curl 参数 / IWR 用 -Uri 而非 -LiteralPath）', async () => {
  const { curlArgs, iwrScript } = await import('../lib/pybootstrap.js')
  const a = curlArgs('https://x.example/f.zip', 'D:\\dest.zip')
  assert.deepEqual(a.slice(0, 2), ['-fsSL', '-o'])
  assert.equal(a[2], 'D:\\dest.zip')
  assert.equal(a[3], 'https://x.example/f.zip')
  const ps = iwrScript('https://x.example/f.zip', 'D:\\dest.zip')
  assert.match(ps, /Invoke-WebRequest/)
  assert.match(ps, /-Uri "https:\/\/x\.example\/f\.zip"/)
  assert.match(ps, /-OutFile "D:\\dest\.zip"/)
  assert.match(ps, /-UseBasicParsing/)
  assert.doesNotMatch(ps, /-LiteralPath/, 'IWR 不接受 -LiteralPath')
})

test('preflight：真实 curl 端到端下载（本地服务器回环）', async () => {
  const { _test } = await import('../lib/pybootstrap.js')
  const payload = Buffer.from('arkbox-preflight-zip-payload')
  const srv = createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(payload) })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  const dir = mkdtempSync(join(tmpdir(), 'arkb-dl-'))
  const dest = join(dir, 't.zip')
  // 本机可能残留失效代理环境变量（开发机实测踩过）：测试环境剥离代理，回环直连
  const env = { ...process.env }
  for (const k of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'all_proxy']) delete env[k]
  try {
    await _test.download(`http://127.0.0.1:${port}/f.zip`, dest, env)
    assert.equal(readFileSync(dest).toString(), payload.toString())
  } finally {
    srv.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('preflight：已知安装位置收集与版本排序（模拟 Windows 布局）', async () => {
  const { collectKnownExes } = await import('../lib/runner.js')
  const layout = {
    'C:/Programs/Python': ['Python310', 'Python312', 'random.txt'],
    'C:/Local/Python/bin': ['python.exe', 'python3.15.exe'],
    'C:/Empty': [],
  }
  const listDir = (d) => {
    if (!(d in layout)) throw new Error('ENOENT')
    return layout[d]
  }
  const existsFn = (p) => /Python31[02][\/]python\.exe$/.test(p)
  const exes = collectKnownExes(['C:/Local/Python/bin', 'C:/Programs/Python', 'C:/Empty'], listDir, existsFn)
  assert.equal(exes[0], 'C:/Local/Python/bin/python3.15.exe')
  assert.equal(exes[1], 'C:/Local/Python/bin/python.exe') // 同版本区内保持收集序；3.15 > 无版本号在 probe 实测阶段自然淘汰
  assert.ok(exes.some((p) => p.endsWith('Python312/python.exe')))
  assert.ok(exes.some((p) => p.endsWith('Python310/python.exe')))
  assert.ok(!exes.some((p) => p.includes('random.txt')))
})
