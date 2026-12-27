// ArkBox 插件 banner 管线测试（PRTS 解析 + 本地缓存 + 回退）
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const { bannerFor, resolveBannerImageUrl } = await import('../lib/banners.js')

const SEARCH_JSON = JSON.stringify({
  query: { search: [{ title: '将雪投火' }] },
})
const PARSE_JSON = JSON.stringify({
  parse: { wikitext: { '*': '|标题图文件名=活动预告 感谢庆典2026 05.JPG\n{{xx}}' } },
})
const IMAGEINFO_JSON = JSON.stringify({
  query: { pages: { '1': { imageinfo: [{ url: 'https://media.prts.wiki/x/y/banner.JPG' }] } } },
})
const IMG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

function stubFetch(routes) {
  const calls = []
  const fn = async (url, opts) => {
    calls.push(String(url))
    for (const [pat, res] of routes) {
      if (String(url).includes(pat)) {
        if (res instanceof Error) throw res
        return res
      }
    }
    throw new Error('unexpected url: ' + url)
  }
  return { fn, calls }
}

const imgResponse = () => ({
  ok: true,
  headers: { get: (h) => (h === 'content-type' ? 'image/jpeg' : null) },
  arrayBuffer: async () => IMG.buffer.slice(IMG.byteOffset, IMG.byteOffset + IMG.byteLength),
})
const jsonResponse = (s) => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => JSON.parse(s) })

test('bannerFor：缓存命中短路，不发请求', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arkb-'))
  // 第一次写入缓存
  const { fn, calls } = stubFetch([
    ['list=search', jsonResponse(SEARCH_JSON)],
    ['action=parse', jsonResponse(PARSE_JSON)],
    ['prop=imageinfo', jsonResponse(IMAGEINFO_JSON)],
    ['media.prts.wiki', imgResponse()],
  ])
  const r1 = await bannerFor('将雪投火', { fetchImpl: fn, cacheDir: dir })
  assert.equal(r1.ok, true)
  assert.match(r1.url, /^\/arkbox\/banners\/[a-f0-9]+\.jpg$/)
  // 缓存命中分支的 URL 必须由 basename 构成（Windows 反斜杠路径回归）
  const r1b = await bannerFor('将雪投火', { fetchImpl: fn, cacheDir: dir })
  assert.equal(r1b.url, r1.url)
  const n = calls.length
  // 第二次必须命中缓存、零请求
  const r2 = await bannerFor('将雪投火', { fetchImpl: fn, cacheDir: dir })
  assert.equal(r2.url, r1.url)
  assert.equal(calls.length, n)
})

test('bannerFor：解析失败回退 {ok:false}，不抛错、不落盘', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arkb-'))
  const { fn } = stubFetch([['list=search', jsonResponse(JSON.stringify({ query: { search: [] } }))]])
  const r = await bannerFor('不存在的池', { fetchImpl: fn, cacheDir: dir })
  assert.equal(r.ok, false)
  assert.equal(existsSync(dir), true)
})

test('bannerFor：非图片内容被拒绝', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'arkb-'))
  const bad = { ok: true, headers: { get: (h) => (h === 'content-type' ? 'text/html' : null) }, arrayBuffer: async () => new Uint8Array([1]) }
  const { fn, calls } = stubFetch([
    ['list=search', jsonResponse(SEARCH_JSON)],
    ['action=parse', jsonResponse(PARSE_JSON)],
    ['prop=imageinfo', jsonResponse(IMAGEINFO_JSON)],
    ['media.prts.wiki', bad],
  ])
  const r = await bannerFor('将雪投火', { fetchImpl: fn, cacheDir: dir })
  assert.equal(r.ok, false)
})

test('resolveBannerImageUrl：标题图文件名优先于兜底 File 引用', async () => {
  const { fn } = stubFetch([
    ['action=parse', jsonResponse(PARSE_JSON)],
    ['prop=imageinfo', jsonResponse(IMAGEINFO_JSON)],
  ])
  const u = await resolveBannerImageUrl('将雪投火', fn)
  assert.equal(u, 'https://media.prts.wiki/x/y/banner.JPG')
})

test('bannerVariants：点号与空格互转补全', async () => {
  const { bannerVariants } = await import('../lib/banners.js')
  assert.deepEqual(bannerVariants('跨年欢庆·中坚.jpg'), ['跨年欢庆·中坚.jpg', '跨年欢庆 中坚.jpg'])
  assert.deepEqual(bannerVariants('将雪投火.JPG'), ['将雪投火.JPG'])
})

test('pickLatestFile：系列池取迭代号最大者并剥前缀', async () => {
  const { pickLatestFile } = await import('../lib/banners.js')
  const hit = pickLatestFile(['文件:跨年欢庆 中坚01.jpg', '文件:跨年欢庆 中坚04.jpg', '文件:跨年欢庆 中坚02.jpg'])
  assert.equal(hit, '跨年欢庆 中坚04.jpg')
  assert.equal(pickLatestFile(['文件:将雪投火.JPG', '随机']), '将雪投火.JPG')
  assert.equal(pickLatestFile([]), null)
})
