# ShareMusic × Folia Koishi 插件架构 v0.2

> 实现更新：默认 `render.backend='webgpu'` 优先启用硬件 GPU/WebGPU（Folia 内置实际仍为 WebGL2；纯 CPU 可回退 SwiftShader 或显式设 `software`）。v0.2.0 首屏以原版多候选卡在上、纯序号操作表在下；运行时已重建并接入全部 19 个内置样式与模组分页；样式/预览支持 `smback` 返回上一级。其余架构不变，详见 README。

> 状态：**已按 2026-12-22 的确认调整；仍是架构阶段，没有写业务代码、没有创建 GitHub 私库**。等这张图确认后再开工。v0.1 保留在 [architecture.md](architecture.md) / [architecture.png](architecture.png)，不再代表最新口径。

![ShareMusic × Folia Koishi 全曲歌词视频插件架构 v0.2](architecture-v0.2.png)

- 高清图：[architecture-v0.2.png](architecture-v0.2.png)（1920 × 2150）
- 可编辑源：[architecture-v0.2.html](architecture-v0.2.html)

## 1. 已锁定的需求口径

| 项目 | v0.2 口径 |
| --- | --- |
| 渲染 | **真实 Folia/Lite 渲染**，不是自制近似效果。沿用真实歌词 visualizer 内核，新增离线导出适配层。 |
| 音源 | **只用第三方匿名接口，不做登录**。已探测：`https://musicapi.bixygames.com` 是初叶 Meting（`/api?server=tencent|kugou&type=search|lrc|url|pic&id=…`）；`https://ncmapi.bixygames.com` 是网易云 API Enhanced。按 QQ/酷狗→Meting、网易云→ncmapi 映射。 |
| 时长 | **全曲**。不是高潮选段；按实际时长逐帧生成完整 MP4。 |
| 模组 | 管理员自行把目录或 ZIP 放 `data/sharemusic-folia/mods/`；自动扫描、校验、探针并在可用时渲染。不做 QQ 上传或模组市场。 |
| 云端主题 | 命中有效云主题（含 `wordColors`）就用云端整组主题参数 + 关键词着色；**没命中或无效就用 Folia 普通默认主题**，不调用 AI 生成。 |
| QQ 交互 | **adapter-qq-crack + A 方案**：Markdown 表格中的 `qqbot-cmd-input` 指令标签，点选先填指令、用户再发送，收到后才推进并撤回上一张机器人卡。 |
| 原版卡片 | 每条相关 Markdown 消息都嵌入 **ShareMusic 原版液态玻璃唱片图卡**；复用它的播放页模板、主题取色和素材，渲染为 PNG 后内联到 Markdown。 |
| 计次 | 预览不计次；**确认时直接扣 1 次**；只有完整成片生成成功才最终留账；生成失败自动退回；拒绝、双击、过期点击不扣。 |
| 并发/队列 | 先不并发：全局 `render.maxConcurrent` 默认 **1**，是配置项不是常量；`queue.capacity` 也是配置项，后面可直接调大。仍是持久排队系统。 |
| 进度 | 只有用户主动发指令查进度时，才回复**百分比**；不主动刷进度。完成时自动交付成片。 |
| 硬件 | Xeon E5、CPU-only、8 核（把“8h”按 8 核理解；具体 E5 型号与 RAM 待补）；重点优化 CPU 离线渲染。 |
| 部署与仓库 | 单个 Koishi 实例；新私有仓库放在当前账号 `furry-maimai-fork` 下，不公开。 |

## 2. 新架构主链路

```text
QQ 用户
  → adapter-qq-crack
  → Markdown 步骤卡（表格 + 单元格内指令标签 + 原版液态玻璃唱片 PNG 内联图）
  → 用户点选只填指令，再发送 → 服务端 flowId + 版本 CAS
  → 旧卡失效 → 撤回上一张机器人卡 → 发新卡
  → [普通点歌：匿名音频交给原有点歌发送，不占视频次数]
  → [Folia 全曲生成：选模组 → 真实低成本预览 → 用户确认]
        → SQLite 事务：校验每日配额、直接扣 1 次、写 QUEUED
        → 全局并发 render.maxConcurrent = 1（配置，可调大）逐槽领取
        → 真实 Folia-Lite 离线内核逐帧全曲渲染
        → 有界原始帧队列 → FFmpeg libx264 CPU 编码 + AAC → MP4 → 原子落盘 READY
        → 成功留账、自动回原会话交付；失败清理并自动退回次数
  → 用户随时发 /进度 → 回复当前任务已渲染帧 / 全曲总帧的百分比
```

### 2.1 原版液态玻璃唱片图卡

- 复用的是 ShareMusic 的 **选歌唱片图/播放页**，不是另画一张替代卡：源码位置为 `models/musicNowPlaying.js`、`models/musicTheme.js`、`resources/common/html/music.html`、`resources/music/html/playing.html`，配套玻璃材质与唱片素材。按其模板渲染真实 HTML 为 PNG（卡片快照）。
- 参考适配器 `adapter-qq-crack` 1.0.38 的 README 与 `src/media/markdown-image.ts`：在 QQ 群聊/私聊中，Markdown 的 `h('markdown', [h.text(...), h.image(dataUri)])` 可接收 base64 图片；适配器自动调用 QQ 素材接口上传，再把 `qqbot-media://image/v1/...` 引用放回 Markdown 原位置。PNG/JPEG/GIF/WebP 单张 ≤10 MiB。**因此不需要自建公网图床**。
- 图卡在选中歌曲后生成一次快照；同一首歌的后续步骤卡复用同一张 PNG/内联图，避免每步重新取色、重渲染。原模板需要的资源随私库保存，不依赖 Folia 播放器在运行。
- 注意：“表格里是填指令标签，用户再发送才推进”和“卡片里是图片+标签”是两个不同事实。原版图卡是渲染成图，标签仍是 Markdown 指令按钮，按 A 方案工作。

### 2.2 匿名音源边界（无登录模块）

- `musicapi.bixygames.com`：Meting 适配，本设计只读匿名列表、歌词、音频 302、封面；QQ→`server=tencent`，酷狗→`server=kugou`。
- `ncmapi.bixygames.com`：网易云 API Enhanced（搜索如 `/cloudsearch`、歌词、`/song/url/v1` 等）；只使用匿名可用结果。
- **不移植**：Cookie/Token 登录、二维码、手机号、会员账号、歌单账户、加密私有 API 登录。没有凭据存储模块。
- 第三方接口不受本插件控制：可能限流、改字段、下线、对受限/付费歌曲不给可用取流。音频临时 URL 到期风险高，按任务取流到临时区，不将带签名/限时的 URL 写进长期缓存；没有音频或带时间的歌词时在任务/预览前明确失败，不扣次数。
- 普通点歌作为独立分支保留（音频经 Crack 富媒体发送，不经过 Folia 渲染器、不占生成次数）。如果最终不需要普通点歌，可以从交付层去掉，不影响主渲染架构。

### 2.3 主题与关键词色

1. 用规范化歌名、歌手查 Folia 公共云缓存 `https://api.folia-ce.cn/api/ai-cache/*`（只读）。
2. 沿用 Lite 的精确键、候选高亮词证据校验、theme/stage 解包规则。
3. **命中且有效**：接受 DualTheme 的 light/dark，保留配色、字体、动画强度等主题参数，以及 `wordColors`。按 Folia `wordColoring` 的实际规则生成关键词颜色范围，不使用另一套近似匹配。明暗分支、Folia 真实渲染器的消费方式都必须走真实内核。
4. **未命中 / 接口失败 / 主题无效**：直接用 Folia 普通默认主题，继续真实渲染；不调 AI、不把“没有主题”当成扣次或失败。
5. 生成不可变 `ThemeSnapshot` / `RenderKey` 用于缓存与可复现；网络查询不进逐帧循环。只有真实消费 `wordColors` 的模组才能呈现关键词色，模组登记时记录其主题能力。

### 2.4 模组自动识别

- 运行目录 `data/sharemusic-folia/mods/`；放入 `mod.json` 所在目录或 ZIP。
- 扫描器读取 `mod.json`（`folium: 1`、id、版本、入口），安全解包后隔离校验，在无 Node 的渲染沙箱加载 `client.mjs`，捕获 `visualizers.register` / `backgrounds.register` 并做真实出帧探针；可 mount、能够出帧的才登记。更新/删除自动刷新可用列表。
- 不提供管理员 QQ 上传、模组市场、下载网络模组。兼容范围是能被 Lite 运行时加载的真实歌词样式/背景；Folia-major 专属 `stageLayers/ui/net/...` 或需要外网的模组可能不兼容，应在选择卡中隐藏或明确标记原因，不能假装都能渲染。

### 2.5 预览、扣次与失败

- 选择真实 Folia 内核和所选模组/主题，先产出低成本**真实预览**。预览免费且不计次；确认前不创建正式全曲任务，不交付完整成片。
- 用户确认后，事务内校验 `limits.dailyPerUser` 并扣 1 次、入持久队列。**最终只让完整成片成功留账**；渲染、编码、封装任一失败、异常退出或无法交付出完整 MP4 → 自动退回；重复/过期点击不创建第二个任务。已完整生成后仅发送失败，不重新渲染，复用成品重试。
- 仍有少量默认值未定（见第 5 节），不影响流程，但写默认 Schema 前要定。

### 2.6 持久队列、并发与进度

- SQLite WAL 保存流程、任务、配额账本、租约。首版单 Koishi 实例、单插件调度者（无多实例抢锁）。
- `render.maxConcurrent`：Schema 配置项，**初始值 1**；`queue.capacity` 同理。以后改配置即可让 N 个持久 Worker 并行；不需要改状态机或重写队列。
- 当前单槽：任务逐个从公平 FIFO 队列领取，队列仍可有多人等待，重启可恢复。排队中发 `/进度` 可回排队状态/0% 或实际进度，渲染中回帧进度百分比。
- **仅手动触发**：不进行定时百分比推送；只发 `/进度` 返回 `已渲染帧 / 全曲总帧`（或等价真实帧进度）的百分比，无法解析/无任务则说明。完成时自动把 MP4 发回原会话。

### 2.7 CPU-only 真实渲染路线

- 不是屏幕录制，也不是实时等歌播放：用固定 `i/fps` 歌词时钟驱动真实 Folia-Lite 渲染代码，逐帧离线求值；全曲从 0 到实际时长。仍需要验证/适配每种模组的真实帧确定性与状态初始化；不兼容只标记，不宣称全量支持。
- 持久 Chromium + 软件光栅（ANGLE/SwiftShader 系）在独立子进程中，初始一个 Worker，持久化上下文/字体/素材。Koishi 主事件循环只做交互和入队。
- 帧生产者 → 有界原始帧队列（背压）→ FFmpeg CPU libx264 + AAC → MP4 faststart → 临时文件原子改名 READY；不写逐帧 PNG，不在内存中囤全片 RGBA。
- 内容寻址 RenderKey（歌词、主题、模组、规格、渲染器版本、全曲范围）复用预览与成片；同输入命中不重新消耗 CPU。调大并发前必须先测 E5 8 核上单槽的 ms/帧、p95、内存、编码瓶颈，再根据基准定并发、线程、preset、CRF、分辨率/FPS；没有“保证 60fps 实时”的承诺。

## 3. 运行数据布局（提案）

```text
<Koishi data>/sharemusic-folia/
├─ mods/                         # 运维自己放入目录 / ZIP
├─ sqlite/state.sqlite           # WAL：流程、任务、配额账本、租约
├─ cards/<song-hash>.png         # 原版液态玻璃唱片图快照
├─ cache/themes/                 # Folia 云主题正/负缓存
├─ cache/artifacts/<RenderKey>/  # 成片 / 预览复用
├─ fonts/ temp/ logs/
└─ 注意：运行数据与产物不入私有 Git 仓库
```

私有仓负责源码和锁定的渲染运行时代码/说明；运行时数据、真实模组（除测试夹具外）、密钥、产物都留在 Koishi 运行目录，不 push。当前建议私库名 `koishi-plugin-sharemusic-folia`，等确认图后再实际创建。

## 4. 本轮已核对的可实现性依据

- `lylncode/shareMusic`：原版液态玻璃唱片页采用 `music/html/playing.html`、`musicTheme` 取色；`models/ShareMusic.js` 原本将选歌唱片与音频并行发送，本设计改为 Markdown 内联图，不是重新设计卡面。
- `koishi-plugin-adapter-qq-crack` v1.0.38：`qq:rawmarkdown` / `h('markdown', …)`、Markdown 内联 base64 图片由适配器上传到 QQ 素材 API、`deleteMessage` 撤回接口均已在参考源码中看到。最终仍必须在目标机器人/群权限下用真 QQ 验证表现与撤回窗口。
- 第三方匿名接口只做了最小只读探测（页面/搜索响应可用）；不保证长期稳定或付费曲可播，产品必须呈现第三方失败原因，不能以伪造音频/音质替代。
- 真实渲染内核与 CPU 速度尚未开工或基准；需要按上述方案先做垂直切片，以目标 E5 实测结果再定默认编码参数。

## 5. 开工前仅剩的默认值确认（均不改变架构）

1. **全曲成片的画幅 / 分辨率 / FPS**：建议先 **16:9、1280×720、30fps** 作为 E5 CPU 基准档，其他规格做成配置可选。是否确认？
2. **“预览”的具体形式**：建议用真实内核生成**低成本动态预览（如低 FPS/短时长的真实片段 + 封面式海报）**，最终仍为全曲；只做首帧/静态几张海报也可更省 CPU。你希望哪一种？
3. 若 “E5 CPU 8h” 不是“8 核 / 8 逻辑线程”，请纠正。具体 E5 型号与可用 RAM 可在开工后先采集再基准调参。
