// ArkBox 三工具：arkbox_login / arkbox_sync / arkbox_report。
// 注册形态照 guizang 范式：原始 JSON Schema + 手写 check()，
// execute 在 Host 进程跑（写 ~/.arkbox 不走模型 bash 沙箱）。
import { basename } from 'node:path'

import { isLoginRunning, loginStart, loginState, QR_PATH } from './login.js'
import { reportStart, syncStart } from './sync.js'

const str = (description, extra = {}) => ({ type: 'string', description, ...extra })
const text = (value) => [{ type: 'text', text: value }]

// 参数校验（schema 是手写原始 JSON Schema，没有 defineTool 兜底）
function check(args, schema) {
  const errs = []
  for (const k of schema.required || []) if (args?.[k] === undefined || args[k] === '') errs.push(`缺少 ${k}`)
  for (const [k, v] of Object.entries(args || {})) {
    const p = schema.properties[k]
    if (!p) errs.push(`未知参数 ${k}`)
    else if (typeof v !== 'string' && p.type === 'string') errs.push(`${k} 应该是字符串`)
    else if (typeof v !== 'boolean' && p.type === 'boolean') errs.push(`${k} 应该是布尔值`)
    else if (p.enum && !p.enum.includes(v)) errs.push(`${k} 只能是 ${p.enum.join(' / ')}`)
  }
  if (errs.length) throw new Error(errs.join('；'))
}

// —— 口径文案（与主线一致，三处共用）——————————————————
const CAVEAT = [
  '口径：池内间隔均值 = 各池可见六星间隔的均值（含未证实首段，首段可能承接档案外垫抽）。',
  '「优于约 X%」为同段数理论样本分位（2% 基础 / 50 抽后递增 / 99 硬保底的理论模型），不是全服玩家排名。',
  '分享产物（海报 / HTML）不含 UID。',
].join('\n')

function fmtCoverage(cov) {
  if (!cov) return ''
  return cov.line || cov.label || ''
}

/* ===================== arkbox_login ===================== */
export const loginTool = {
  name: 'arkbox_login',
  description: '森空岛扫码登录 ArkBox（明日方舟寻访档案）。本机已有登录凭证时直接返回已登录状态；未登录或 force=true 时生成一次性二维码（对话内直出 ASCII 码 + ArkBox 面板同步显示 PNG，两者可扫其一），最长等待约 115 秒。凭证只保存本机 ~/.arkbox/credentials.json（权限 600），等同账号钥匙，切勿分享。仅国服官服账号；登录成功后才可同步寻访记录。',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      force: { type: 'boolean', description: '已登录时仍强制重新扫码（用于切换账号或凭证失效）；缺省 false' },
    },
  },
  timeoutMs: 135_000,
  output: {
    schema: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } } },
    render: (_a, v) => text(v.text),
  },
  async execute(args) {
    check(args, loginTool.parameters)
    const { done, already, alreadyLoggedIn, nick } = loginStart({ force: args?.force === true })
    if (alreadyLoggedIn) {
      return { text: `本机已保存登录凭证（${nick || '博士'}），无需重复扫码。\n接下来可以对我说「用 arkbox 同步我的寻访档案」；若要切换账号，请说「强制重新登录 arkbox」。` }
    }
    const r = await Promise.race([
      done,
      new Promise((res) => setTimeout(() => res({ ok: false, timeout: true, stdout: '' }), 128_000)),
    ])
    if (r.timeout) {
      return { text: `登录仍在进行中：二维码已在侧栏「ArkBox」面板显示（亦在 ${QR_PATH}），最长再等约 115 秒；手机确认后对我说「用 arkbox 同步我的寻访档案」即可。` }
    }
    const lines = []
    if (!already && r.stdout) {
      // ASCII 二维码块很长，成功/失败后只保留有效状态行，避免刷屏
      const tail = r.stdout.trim().split('\n').filter((l) => !/^[█▀▄\s]+$/.test(l) && l.trim()).slice(-6).join('\n')
      if (tail) lines.push(tail)
    }
    lines.push(r.text || (r.ok ? '登录成功' : '登录未完成'))
    if (r.ok) lines.push('接下来可以对我说「用 arkbox 同步我的寻访档案」。')
    return { text: lines.join('\n') }
  },
}

/* ===================== arkbox_sync ===================== */
const SYNC_PARAMS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    pool: str('只同步并分析名字含此关键词的卡池，例如「限定」「标准」或池名片段。缺省为全部卡池。'),
  },
}

export const syncTool = {
  name: 'arkbox_sync',
  description: '同步明日方舟寻访档案：拉取官方可查寻访记录 → 本地归档去重（~/.arkbox/archive）→ 按池独立统计。返回覆盖区间、各池六星间隔均值、当前垫抽与理论样本位次。需要已登录（arkbox_login）。数据只落本机。',
  parameters: SYNC_PARAMS,
  timeoutMs: 200_000,
  output: {
    schema: {
      type: 'object', additionalProperties: false,
      required: ['text', 'pulls', 'six', 'title'],
      properties: { text: { type: 'string' }, pulls: { type: 'integer' }, six: { type: 'integer' }, title: { type: 'string' } },
    },
    render: (_a, v) => text(v.text),
  },
  async execute(args) {
    check(args, SYNC_PARAMS)
    const r = await syncStart({ pool: args.pool || null }).done
    if (!r.ok) throw new Error(r.error || '同步失败')
    const report = r.report || {}

    const totals = report.totals || {}
    const m = report.metrics || {}
    if (!totals.pulls) {
      return {
        text: `同步完成，但${args.pool ? `「${args.pool}」` : '该账号'}在官方可查窗口与本地归档中均暂无寻访记录。`,
        pulls: 0, six: 0, title: report.title?.label || '档案新建',
      }
    }
    const pityList = (m.current_pity_by_pool || []).filter((p) => p.current > 0)
    const lines = [
      `同步完成${args.pool ? `（仅卡池「${args.pool}」，面板全量档案不受影响）` : ''}：${fmtCoverage(report.coverage)}`,
      `鉴定：${report.title?.label || '—'}｜${totals.pulls ?? '?'} 抽 ${totals.six ?? '?'} 名六星`,
      `池内可见间隔均值 ${m.mean_gap ?? '—'} 抽（${m.gap_count ?? '?'} 段，按池独立）` +
        (m.better_than != null ? `，优于约 ${m.better_than}% 的同段数理论样本` : '') +
        (m.overall_efficiency ? `；整体效率 ${m.overall_efficiency} 抽/六星（含当前垫抽）` : ''),
      pityList.length
        ? `各池当前垫抽（按池独立，不跨池相加）：${pityList.map((p) => `${p.pool} ${p.current} 抽`).join(' · ')}`
        : '当前各池均无未结算垫抽。',
      CAVEAT,
      '想要海报或 HTML 报告，对我说「用 arkbox 出一张海报」。',
    ]
    return { text: lines.join('\n'), pulls: totals.pulls ?? 0, six: totals.six ?? 0, title: report.title?.label || '' }
  },
}

/* ===================== arkbox_report ===================== */
const REPORT_PARAMS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: str('产物类型', { enum: ['poster', 'html', 'both'], default: 'both' }),
    theme: str('海报主题：B = 生产布局（默认），A = 黄黑警示风格', { enum: ['A', 'B'], default: 'B' }),
    pool: str('只分析名字含此关键词的卡池'),
  },
}

export const reportTool = {
  name: 'arkbox_report',
  description: '生成 ArkBox 寻访档案产物：竖版海报 PNG（2160×2880 @2x，需本机 Chrome/Edge，缺失时降级交海报 HTML）和/或全能 HTML 报告页（寻访分析 + 泰拉图鉴 + 分享图，本机 Chrome 存在时内嵌分享 PNG）。产物存 ~/.arkbox/reports/，并在 ArkBox 面板「作品」页可浏览下载。分享产物不含 UID。需要已登录。',
  parameters: REPORT_PARAMS,
  timeoutMs: 280_000,
  output: {
    schema: {
      type: 'object', additionalProperties: false,
      required: ['text', 'files'],
      properties: { text: { type: 'string' }, files: { type: 'array', items: { type: 'string' } } },
    },
    render: (_a, v) => text(v.text),
  },
  async execute(args) {
    check(args, { ...REPORT_PARAMS, required: [] })
    const r = await reportStart({ kind: args.kind, theme: args.theme, pool: args.pool || null }).done
    if (!r.ok) throw new Error(`报告生成失败：${r.error}`)
    const lines = []
    if (r.degraded) lines.push('未找到 Chrome/Edge，海报已降级为 HTML（可打开后自行截图）。')
    for (const f of r.files) {
      const label = f.role === 'poster' ? (f.kind === 'img' ? '寻访海报 PNG' : '寻访海报 HTML') : '完整 HTML 档案报告'
      lines.push(`- [${label}：${f.name}](${f.url})（本地路径：${f.path}）`)
    }
    lines.push(CAVEAT)
    lines.push('已同步到侧栏「ArkBox → 作品」页；请用 present 工具把上述本地产物文件交付给用户。')
    return { text: lines.join('\n'), files: r.files.map((f) => f.path) }
  },
}

export const TOOLS = [loginTool, syncTool, reportTool]

// 供 /api/status 复用：是否登录中
export { isLoginRunning, loginState }
