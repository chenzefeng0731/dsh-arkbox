# dsh-arkbox

ArkBox · 明日方舟寻访档案的 DeepSeek Harness 插件形态。

森空岛扫码授权 → 拉取官方寻访记录 → 本地归档（`~/.arkbox/`，与主线 skill 共享同一数据层）→ 按池独立统计 → 海报 PNG / HTML 报告 / 泰拉图鉴。侧栏「ArkBox」页面承载全套档案视图，明暗跟随宿主。


## 安装（DeepSeek Harness 插件）

**方式一（推荐，国内可用）**：「添加插件」输入包名 `dsh-arkbox`，安装源选「中国大陆镜像源」；
**方式二**：填入 GitHub 仓库地址 `https://github.com/chenzefeng0731/dsh-arkbox.git`。
两种方式安装的插件都支持插件页一键更新。

安装并启用后，侧栏出现「ArkBox」面板；打开它，用**森空岛 App** 扫码登录（仅国服官服，凭证只存本机）。
3. 要求 DSH ≥ 0.2.1（推荐最新版，兼容全部 0.x）；**本机需 Python 3.9+**（macOS 自带；Windows 首次登录时面板会提供**一键配置官方便携版**——约 11MB、免安装、免管理员，也可自行到 python.org 安装并勾选 "Add python.exe to PATH"），除此之外零依赖。

不想扫码也可以在对话中直接说「arkbox 同步我的寻访档案」「arkbox 出一张寻访海报」。

## 反馈

遇到问题或有新点子：**GitHub Issues**（https://github.com/chenzefeng0731/dsh-arkbox/issues ）。
提交时附上系统环境（Windows/macOS）、插件版本号（面板页脚可见）和截图，能大幅加快定位。

## 功能

- **侧栏 ArkBox 面板**：档案总览（寻访鉴定、覆盖区间、可信度标签）、按池寻访详情、泰拉图鉴（点地图或地区列表查看干员）、作品浏览（面板内一键选主题 A/B 生成、预览下载、删除）。
- **arkbox_login**：森空岛扫码登录（已登录自动短路，`force=true` 切换账号）。二维码同时出现在对话（ASCII）与面板（PNG），未装 `qrcode` 时由内置纯标准库 `ark_qr.py` 本地出码；凭证只存本机 `~/.arkbox/credentials.json`（600）。
- **arkbox_sync**：拉取 → 归档去重（跨平台文件锁 + 唯一临时文件原子写）→ 按池统计。返回覆盖区间、可见间隔均值、理论样本位次、各池当前垫抽（不跨池相加）；单池筛选不覆盖面板全量缓存。
- **arkbox_report**：生成竖版海报 PNG（2160×2880 @2x，需本机 Chrome/Edge，缺失降级 HTML）与/或 HTML 报告页；头像自动本地缓存并内联 base64，与面板同步共用互斥锁。
- **元数据自动保鲜**：卡池表（24h TTL）与干员表（3 天 TTL）过期或遇到未知卡池/干员时自动重拉，失败回落旧缓存并标「待核」，不会把未知 UP 误判成「歪」。

## 口径铁律（与主线一致）

- 首段 = 档案内可见值，可能承接档案外垫抽。
- 「优于约 X%」= 同段数理论样本分位（2% 基础 / 50 抽后递增 / 99 硬保底模型），**不是全服排名**。
- 池内垫抽按池独立，不跨池合并。
- 分享产物（海报 / HTML / 文案）一律不含 UID；凭证绝不进任何路由。

## 结构与开发

```
lib/        Host 半边（cordis 插件：三工具 + webServer API + systemPrompt 口径段）+ client.js 浏览器半边
panel/      面板页（iframe 伺服，postMessage 主题桥）
core/       主线 Python 核心单向快照（tools/sync_core.py 生成，MANIFEST.json 锁源 commit）
py/         插件侧 Python 助手（面板离线状态）
tools/      sync_core.py（主线 → core/ 单向同步）
test/       node --test
```

```bash
python3 tools/sync_core.py --src ../arknights-arkbox   # 同步主线 → core/
node --test test/*.test.mjs                            # 测试
```

## 隐私与网络出口

数据只落本机 `~/.arkbox/`。网络出口仅：鹰角通行证/官网/森空岛官方接口、PRTS 卡池表镜像（`weedy.prts.wiki`）、GitHub 干员元数据与头像镜像（`raw.githubusercontent.com`、`cdn.jsdelivr.net`）。登录二维码完全本地生成，不经过任何第三方二维码服务。HTML 报告经面板路由伺服时带 `Content-Security-Policy: sandbox allow-scripts allow-downloads` 与 `Referrer-Policy: no-referrer`。

## License

MIT（Python 核心与主线 ArkBox 同许可证）。
