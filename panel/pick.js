// 泳道选池策略（纯函数，app.js 与测试共用）
// 原则：有六星的池优先（玩家来看的是"出货故事"），不足 3 个时用当前垫抽最多的池补位，再不足按最近记录补。
// 避免"新玩家近 3 池全是 1~3 抽空池、331 抽六星折叠进一行"的干瘪观感。

// lastTs/pity 由调用方注入取值函数，保持纯函数可测
export function pickLanePools(pools, { lastTsOf, pityOf, limit = 3 } = {}) {
  const ts = lastTsOf || ((p) => p.last_ts_ms ?? 0)
  const pity = pityOf || ((p) => p.display_pity ?? p.current_pity ?? 0)
  const sorted = [...pools].sort((a, b) => ts(b) - ts(a))
  const top = sorted.filter((p) => (p.six_count || 0) > 0).slice(0, limit)
  if (top.length < limit) {
    const inTop = new Set(top)
    const byPityDesc = sorted.filter((p) => !inTop.has(p)).sort((a, b) => pity(b) - pity(a))
    for (const p of byPityDesc) {
      if (top.length >= limit) break
      top.push(p)
    }
  }
  const inTop = new Set(top)
  return { top, rest: sorted.filter((p) => !inTop.has(p)) }
}
