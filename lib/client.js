// ArkBox · DeepSeek Harness 插件：浏览器半边
//  - 侧栏入口「ArkBox」+ 主区域 iframe 伺服 /arkbox/ 面板页
//  - 明暗主题经 postMessage 桥同步给面板（面板见 panel/app.js）
//  - 面板「在对话中继续」按钮：postMessage 草稿 → 开新对话填输入框（不直接发送）
window.__ModuleLoader__.load({
  id: 'dsh-arkbox',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')
    const h = React.createElement
    const PANEL = 'arkbox'
    const SRC = '/arkbox/'

    // 档案单 + 六边形章（与 icon.svg 同稿）。
    // 宿主把侧栏图标盒约束在 16px，显大全靠图形本身：图形铺满 viewBox（边距 2→22）、
    // 线宽 2、六边章填实——16px 下与同排面性图标视觉同重。
    function ArkIcon(props) {
      const s = (props && props.size) || 18
      return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M4 2.5h9.3L19.5 8.5V21H4z' }),
        h('path', { d: 'M13.3 2.5v6.2h6.2' }),
        h('path', { d: 'M7.5 12h8' }),
        h('path', { d: 'M7.5 15h4.8' }),
        h('path', { d: 'M17.2 15.4l2.4 1.4v2.8l-2.4 1.4-2.4-1.4v-2.8z', fill: 'currentColor', stroke: 'none' }))
    }

    function apply(ctx) {
      // 双挂载守卫（entrySeated 同款思路）：同页面重复加载时不再注册
      if (window.__arkboxMounted) return
      window.__arkboxMounted = true

      // 明暗跟随宿主：把当前配色发给面板，切换时再发
      const frames = new Set()
      let scheme = null
      const post = (frame) => scheme && frame.contentWindow && frame.contentWindow.postMessage({ type: 'arkbox:scheme', scheme }, location.origin)
      ctx.inject(['theme'], (c) => {
        const push = (snap) => { try { scheme = snap.active.colorScheme } catch { /* 主题服务变形时保持上次值 */ } frames.forEach(post) }
        try { push(c.theme.getTheme()) } catch { /* fail-open */ }
        c.on('theme/change', push)
      })

      function ArkPanel() {
        const ref = React.useRef(null)
        React.useEffect(() => {
          const self = ref.current
          if (self) frames.add(self)
          function onMessage(e) {
            const frame = ref.current
            if (!frame || e.source !== frame.contentWindow || e.origin !== location.origin) return
            const m = e.data
            if (!m || m.type !== 'arkbox:start' || typeof m.prompt !== 'string') return
            try {
              ctx.uiWorkspace.startSession(undefined, { prompt: m.prompt, whenDraftExists: 'replace' })
            } catch (err) {
              console.error('[arkbox] 开新对话失败', err)
              frame.contentWindow.postMessage({ type: 'arkbox:start-failed', message: String((err && err.message) || err) }, location.origin)
            }
          }
          addEventListener('message', onMessage)
          return () => { removeEventListener('message', onMessage); frames.delete(self); if (!frames.size) window.__arkboxMounted = false }
        }, [])
        return h('iframe', { ref, src: SRC, title: 'ArkBox', allow: 'fullscreen', onLoad: (e) => post(e.currentTarget), style: { width: '100%', height: '100%', border: 0, display: 'block' } })
      }

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({ name: 'sidebar.panellist', id: PANEL, order: 7, label: () => 'ArkBox' }, ArkIcon))
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL }, ArkPanel))
    }

    exports.isPlugin = true
    exports.inject = ['slots', 'uiWorkspace']
    exports.apply = apply
    return module.exports
  },
})
