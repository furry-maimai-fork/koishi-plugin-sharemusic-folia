# koishi-plugin-sharemusic-folia

ShareMusic × Folia：把点歌、真实 Folia 歌词视频渲染、QQ Markdown 表格交互、云主题关键词高亮、本地模组和每日配额放进一个 **Koishi 插件**。仓库为私有、`private: true`，不发布到 npm。

> 当前版本：**0.3.18**（发布清理进行中：已移除 QQ/酷狗 Meting 与外部匿名音源兜底，仅保留自建本机 `music.ncmBaseUrl` 输入和 Folia 云主题；卡片不再使用网易云图标/名称。仍待 Koishi 数据库迁移与最终发布审查，仓库保持私有）。离线动画使用歌曲时间驱动的虚拟时钟和逐帧真实音频频谱，预览提供免费「试渲染5秒」。

## 它长什么样

**首屏点歌**：上方是原 ShareMusic `music/index.html` 渲染的**候选歌曲列表卡**（大唱片首曲 + 其余候选网格，真实封面/标题/歌手/时长），所有候选都在图里；下方 QQ Markdown 表格拆为序号、渲染、播放三列，不重复歌曲名字：

```text
[原版候选歌曲列表图卡：展示全部候选]

| 序号 | 渲染 | 播放 |
| --- | --- | --- |
| 1 | 渲染视频 | 直接播放 |
| 2 | 渲染视频 | 直接播放 |
```

下图是 10 首候选容量的同款列表卡样张（线上每次返回数由 `music.maxResults` 决定，默认 5，最大 10；真实匿名搜索“小星星”得到 5 首也以该原版卡片显示）：

![ShareMusic 原版多候选歌曲列表卡](docs/assets/candidate-list-sample.png)

选中歌曲后，样式选择与预览消息继续带原 ShareMusic 的**液态玻璃唱片图卡**（原模板、CSS、素材、封面取色算法，非替代简图）：

![ShareMusic 原版液态玻璃唱片图卡](docs/assets/card-sample.png)

原版选歌卡与多候选列表卡共用底栏模板；`MUSIC PLUGIN` 使用上游 Folia 官方 `icon.svg`（黑底圆角方块、白色积木 F），`POWERED BY Koishi` 使用官方 Koishi 紫色圆标，随后是圆形 QQ 头像和 **`AUTHOR maimai`**。Folia/Koishi 图标分别来自 `folia-major/public/icon.svg` 和 `@koishijs/plugin-console/dist/logo.png`；作者头像来自 QQ 号 `2237886846` 的 qlogo。三者均已保存为 `image/common/` 本地素材，渲染不依赖外网。

选样式表不再显示“# / 序号”“来源 / 内置 / 本地模组”，也没有“选它”按钮。**所有内置和已加载模组样式一次全部显示在同一张卡里，按每行 4 个自动从左到右排列，不翻页**。按钮只保留中文名：点击「调谐」填 `smpick … 1`，点击「商籁」填 `smpick … 2`，依此类推；模组去掉英文 id 与尾部英文名（如「星潮·银河 Stardrift」显示为「星潮·银河」）。最后一行是 `↩ 返回上一步`。旧的 `smstyle` 翻页按钮不再生成，遗留指令只提示改用最新卡片，不会改流程或撤回歌词卡。

```text
| 样式 | 样式 | 样式 | 样式 |
| --- | --- | --- | --- |
| 调谐（按钮） | 商籁（按钮） | 凝彩（按钮） | 绘光（按钮） |
| 花火（按钮） | 町景（按钮） | 雾笺（按钮） | 隐喻（按钮） |
| … | … | … | … |
| 提示词（模组按钮） | … | … | … |
| ↩ 返回上一步（按钮） |  |  |  |
```

选样式后，插件用真实 Folia 引擎随机抽一条有歌词的时间点，离线渲染**一帧真实预览**（不计次）。下面是实测 `tilt` 1280×720 预览，歌词来自真实第三方匿名音源：

![真实 Folia 单帧预览](docs/assets/folio-preview-sample.png)

**异步样式预热（0.3.6）**：`Lumiere`、`Sonnet` 等 Pixi 样式会在真实动画帧里异步编译文字纹理和场景。只把虚拟时钟跳到歌词时间就截图，会出现“只有背景和一行很淡的翻译、主歌词像没渲染”的假空帧。现在预览会在所选时间点持续驱动真实渲染至稳定（默认请求4500ms，期间每帧也参与真实渲染，1280×720硬件实测整个过程约7–8秒），整曲渲染在首帧前也做同样预热。下面是同一首歌、同一主题、同一时间点 `91.131s`、修复后用插件实际 `FoliaSingleFramePreviewRenderer` 重新截出的完整「绘光 Lumiere」帧（大号歌词、金色光源、星点与框线都在）：

![修复后的 Lumiere 完整预览](docs/assets/lumiere-preview-fixed.png)

已有旧预览卡不会自动重发；更新重启后点「返回上一步」再选一次样式即可得到完整预览。整曲渲染缓存版本已提升，旧的无预热成片不会被复用。

**原版歌词卡独立保留（0.3.9，纠正0.3.7拆错对象）**：选歌成功后，先把 ShareMusic 原版液态玻璃唱片「已选歌曲」图（含歌曲封面、标题、歌手和歌词摘录）作为**独立纯图片消息**发送，不挂任何按钮；随后才发送四列样式按钮网格。选样式时只撤回样式网格 Markdown，点返回时只撤回当前预览确认 Markdown，原版歌词卡一直留在群里。Folia 渲染的单帧是**预览图**，属于带确认/返回按钮的预览 Markdown 面板；返回时它随面板一起撤回，不把它当歌词卡。

## 已实现功能

| 需求 | 实现 |
| --- | --- |
| 真实 Folia 渲染 | 内置 `vendor/folia-runtime/dist`（Folia 0.8.3 真实导出运行时）；`FoliaBrowserRenderer` 驱动真实 visualizer，不画假动画 |
| GPU / WebGPU / CPU 回退 | `render.backend='webgpu'`（默认）优先用真实 GPU、启用 WebGPU 并允许 SwiftShader 回退；`'software'` 强制纯 CPU SwiftShader。两种模式都走独立子进程 + FFmpeg libx264，不要求 GPU、不实时录屏 |
| 全曲成片 | 按下载音频经 FFprobe 得到的实际时长逐帧渲染，H.264 + AAC MP4，`faststart`，原子落盘 |
| 自建网易云 + QQ/酷狗 | 网易云默认→本机 `http://localhost:3000`（自建 NeteaseCloudMusicApi）；QQ/酷狗→`musicapi.bixygames.com/api`（Meting，`server=tencent|kugou`）；普通用户无需登录，管理员可选 `/smadmin login` 扫码提供共享登录态 |
| 纯音乐拒绝 | 以音源明确的纯音乐标记（如“此歌曲为没有填词的纯音乐”）或有效时长内没有带时间、非空、非 `......` 的歌词为准；不按歌名猜测；拒绝不扣次 |
| 真实预览 | 选歌后原版歌词卡独立成纯图片消息（不参与撤回）；样式网格与预览确认各自是 Markdown 面板。真实 Folia 预览帧留在确认面板中随返回撤回；预览免费 |
| 全部 Folia 样式 | 从 `folia-major` 重新构建并内置导出运行时；实际注册的 **19 个内置歌词样式全部接入**（含 `tune` 调谐，不再是旧版 6 个），本地模组的全部 visualizer 追加进同一份清单；4列自动排列、单卡全部显示不翻页；导出运行时使用歌曲时间驱动的虚拟动画时钟和逐帧真实音频频谱 |
| 返回上一级 | 样式页「返回上一步」回原版候选列表并重新发有效序号的卡；预览页「返回上一步」回上一次的样式页（记住所在页及选中项），不扣次；旧版本按钮/确认键立即失效 |
| 云主题与关键词高亮 | 对齐 Folia-Lite `AiCloudCache`：精确键、`resolve` 候选、高亮词证据校验、`theme/stage` 解包；有效 `DualTheme` 全部主题参数 + `wordColors`；沿 Folia `wordColoring.ts` 规则 |
| 未命中主题 | 明确回退 Folia 普通默认主题（`Midnight Default` 等），不调用 AI、不因缺主题扣次 |
| 本地模组 | `mods/` 支持目录或 ZIP；自动扫描、防路径穿越解包、校验 `mod.json`、静态提取 visualizer/background id；渲染时作为真实 `modClients` 加载 |
| QQ 交互 | `adapter-qq-crack`：首屏原版候选列表卡 + 序号／渲染／播放三列表；选歌后原版液态玻璃歌词卡**单独纯图片发送**，样式表是没有序号/来源、无翻页的 4 列全量中文按钮网格，样式名本身是 `qqbot-cmd-input`；选样式/返回只撤回当前 Markdown 面板，歌词卡不动；Folia 预览帧属于预览确认面板。A 方案点选只填指令需再发送；flowId + 版本 CAS |
| 手动进度 | 仅用户发 `/smprogress`（别名 `/进度`）时回复当前任务百分比；不主动刷进度；完成自动交付 |
| 计次 | `limits.dailyPerUser`：确认时在 SQLite 事务内**直接扣 1 次并入队**；生成失败、租约过期且重试耗尽等终态自动退回；完整成片成功才 `settled`；重复/过期点击不重复扣；预览免费 |
| 失败通知 | 终态失败主动往原群发送：歌曲、样式、可读原因、是否已退1次、任务尾号。覆盖试听锁/登录失效、超时、Worker 崩溃、FFmpeg、磁盘/权限/网络、Folia 错误与通用兜底；中间可重试失败不刷屏；通知发送失败会留在内存队列由15秒定时器重试 |
| QQ 被动交付 | 确认时把触发确认的 QQ 消息 ID、时间与会话快照存进任务。确认回复占 `msg_seq=1`，成片、文件回退、压缩重发和失败通知全部走被动回复 `msg_id + msg_seq`。每次发送前由 `revivePassiveReply` 将快照还原为绑定当前 bot 的真实 Koishi `Session`（含 `event.channel/guild` 与 `.transform()`，满足 qq-crack 编码器）；发送后序号递增并持久化。**窗口过期不发主动消息**；旧成片在 Bot 所在群发送 `/进度` 续窗并立即重试交付 |
| 可配置串行/并发 | `render.maxConcurrent` 是 Schema 配置项，默认 **1**；`queue.capacity` 也是配置项；持久 SQLite WAL 队列、公平领取、租约续租、崩溃恢复；后续调大即可 |

## 安装与运行要求

- Node.js **≥ 22.13**（使用内置 `node:sqlite`；实测 Node 24.21）。
- Koishi 4.18+，`adapter-qq-crack`（本实现对照 1.0.38 源码；需目标机器人有原生 Markdown、`qqbot-cmd-input` 与富媒体上传权限）。
- PATH 中的 `ffmpeg`、`ffprobe`，或配置完整路径。原版唱片卡取色也用 FFmpeg。
- Chromium/Edge。留空 `render.browserPath` 会探测本机 Edge/Chrome；Linux 请明确填可执行文件路径。
- 本包未发布 npm；私有仓库部署示例：

```powershell
git clone https://github.com/furry-maimai-fork/koishi-plugin-sharemusic-folia.git
cd koishi-plugin-sharemusic-folia
npm ci
npm run build
# 将本目录作为 Koishi 的本地插件/工作区依赖加载，再在 Koishi 插件配置里启用 sharemusic-folia
```

Koishi 的 `dataDir` 默认为 `<ctx.baseDir>/data/sharemusic-folia`，运行数据不会写进代码仓：

```text
data/sharemusic-folia/
├─ mods/                       # 管理员把模组目录或 ZIP 放这里
├─ sqlite/state.sqlite         # flows / jobs / quota ledger（WAL）
├─ cards/                      # 原版玻璃唱片 PNG 缓存
├─ artifacts/                  # 全曲 MP4、预览
├─ covers/ fonts/ temp/ cache/
```

## 指令

| 指令 | 作用 |
| --- | --- |
| `/sharemusic <歌名>`、`/点歌 <歌名>`、`/sm <歌名>` | 默认搜索本机网易云；上方原版多候选歌曲卡（展示全部），下方三列表每行分别是序号、`渲染视频` 按钮、`直接播放` 按钮（A 方案） |
| `/sharemusic qq <歌名>` / `qq音乐` / `tencent` | 第三方 Meting 搜索 QQ 音乐 |
| `/sharemusic 酷狗 <歌名>` / `kugou` | 第三方 Meting 搜索酷狗 |
| `/smpick <flowId> <version> <option>` | 由表格按钮填入，需用户发送。选序号、选样式；过期/重放/别人的卡会被拒 |
| `/smconfirm <flowId> <version>` | 由预览卡按钮填入，需用户发送；确认即扣一次、入队 |
| `/smplay <flowId> <version> <option>` | 由搜索表格的 `直接播放` 填入；匿名解析音频后用 `h('audio')` 直接点歌，不使用渲染器/配额；该搜索卡随即过期 |
| `/smback <flowId> <version>` | 由样式表或预览表的 `返回上一步` 填入；`样式 → 候选歌曲`、`预览 → 样式`，新发卡片版本递增，不扣次 |
| `/smstyle <flowId> <version> <page>` | 已停用翻页；不再生成此按钮。全部内置+模组样式都在最新样式卡片中，遗留指令只回复提示，不改流程/不撤回 |
| `/smadmin login`（或 `/smadmin qr`） | **Koishi authority ≥ `limits.adminAuthority`（默认5）的管理员，或 owner 名单成员**。群内/私聊都可以触发；调用自建 API 的 `/login/qr/key`、`/login/qr/create`，在当前会话发二维码 PNG，自动轮询扫码/确认状态；成功后保存 Cookie 并立即启用。二维码群内所有人可见，请管理员本人立即扫码，不要转发 |
| `/smadmin status` / `/smadmin logout` | 同上管理员权限。查保存的登录态/昵称（不回显 Cookie）；退出会取消轮询、清除本地 Cookie 并尝试通知 API `/logout` |
| `/smprogress [任务号或尾号]`、`/进度 [任务号或尾号]` | 手动查自己的最新活动任务或指定任务百分比；不提供主动定时推送 |

交互流程：`匿名搜索：上方原版候选列表卡 + 下方纯序号操作表 → 选歌（纯音乐直接拒绝）→ 原版单曲唱片卡 + 全部内置/模组样式分页表 → 真实单帧预览 + 确认/返回表 → 确认扣次入队 → 自动交付全曲 MP4`。样式页可返回上一级重新选歌；预览页可返回上一级重新选样式（回到该样式所在页）。每次有效点击的卡片状态用 `flowId + version` CAS：先把旧版本作废，再撤回上一张机器人卡（`deleteMessage`），再发下一张；撤回失败不回滚逻辑状态，也不重复执行。翻页不改所选歌曲，不扣次；返回后再选样式会重新真实预览。

## QQ 视频上传上限与回退

按 QQ 官方《[富媒体消息概述](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/rich-media.html)》核对：

| 上传类型 | `file_type` | 格式 | 软限 | 硬限 | 本插件行为 |
| --- | ---: | --- | ---: | ---: | --- |
| 视频 | 2 | mp4 | **30 MB** | 200 MB | 实际文件 ≤ `30,000,000` 字节：`h('video')` 视频消息 |
| 文件 | 4 | 任意 | 200 MB | **200 MB** | `30,000,000 < bytes ≤ 200,000,000`：**显式 `h('file', { filename: '…mp4' })`**，保留 `.mp4` 扩展名 |
| 超过 200 MB | — | — | — | — | 编码先按码率预算封顶；若成片仍 > `200,000,000`，交付前用 FFmpeg CPU 转码（降预算/画质阶梯），按新文件真实字节数重新判定；不能当视频硬发 |

这些边界用十进制字节（非 MiB）留安全余量。官方说明超过软限会自动降级为文件类型上传；因为降级路径可能让客户端把视频压成无后缀文件，本插件对超过 30 MB 的文件**主动走文件类型 4**，并负责保留名称。实现与单测在 [src/delivery](src/delivery) 与 [test/unit/delivery.test.ts](test/unit/delivery.test.ts)。

### 交付失败与重试（0.3.2–0.3.3）

- 成片完成即进入 `ready`，发送失败不会重渲染、不会重新扣次；每15秒只重试发送同一条已落盘的成片。该任务会一直保留到发送成功。
- `成片交付失败：` 后面以前为空，是因为 Koishi `MessageEncoder` 把 adapter 的 HTTP 错误包在空 `.message` 的 `AggregateError.errors` 里，旧日志只打印 `.message`。0.3.2 展开每个子错误的 name/message/code/status/response，并去掉签名 query、Bot token。
- `≤30MB` 成片仍优先发 `h('video')`。若 adapter 对视频消息抛错，会在同一次尝试里改用 `h('file',{src,filename:'….mp4'})`（`file_type=4`）兜底；若文件也失败，两条错误都会记录。该兜底是容错路径，不代表 QQ 视频路径被跳过；普通文件上传逻辑、超过30MB直接文件、超过200MB转码不变。
- 0.3.2 的新日志进一步显示真正失败发生在**联系 QQ 之前**：`QQ 消息发送失败 fetch d:\…\job.mp4 failed`。adapter-qq-crack 的 `sendFile()` 把 Windows 路径交给 Cordis HTTP，后者把 `d:` 当作协议并调用 `fetch("d:\\…")`，必然失败。0.3.3 在发送前把本地路径读成字节并转成 `data:video/mp4;base64,…`（文件回退用 `application/octet-stream`），命中 adapter 已有的 data URL→Buffer 分支，由它直接分块上传；视频显式带 `.mp4` 文件名。现有 `ready` 任务重启后自动按这条路径重试。
- Bot 空回执 `[]` 不再被当作交付成功。实际账号是否允许主动富媒体消息、机器人授权/额度及文件上传结果，以重启后新日志中 adapter 的 cause code 为准。

## 配置项（Koishi Schema）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `dataDir` | `''` | 运行数据目录，空用 `<Koishi baseDir>/data/sharemusic-folia` |
| `music.ncmBaseUrl` | `http://localhost:3000` | 自建网易云 NeteaseCloudMusicApi 基址；也可填别处可用的 Enhanced 服务。管理员登录用同一基址的二维码接口 |
| `music.metingBaseUrl` | `https://musicapi.bixygames.com/api` | 初叶 Meting（QQ/酷狗） |
| `music.timeoutMs` / `maxResults` | `15000` / `5` | 接口超时、每次搜索候选数（1–10） |
| `music.maxRetries` / `retryDelayMs` | `1` / `600` | 匿名音乐接口连接失败或超时的额外重试次数（0–6）与基础退避毫秒（每次翻倍）。只重试幂等 GET；退避可被作业取消打断。持续故障仍会失败并自动退次 |
| `music.neteaseAudioFallback` | `false` | 可选网易云取流兜底。默认关闭：匿名 Meting `server=netease&type=url` 可能只返回试听片段；开启后会校验实际时长并拒绝截断音频 |
| `theme.enabled` | `true` | 查询 Folia 公共云缓存；失败/未命中自动回退 |
| `theme.cloudBaseUrl` | `https://api.folia-ce.cn` | Folia 云缓存 |
| `theme.preferMode` | `dark` | 命中双主题的明暗分支：`dark` / `light` / `auto`（按业务时区 07–19 点为浅色） |
| `theme.keywordColoring` | `true` | 保留云 `wordColors` 关键词高亮；关闭则清空高亮词色 |
| `theme.timeoutMs` | `8000` | 云缓存超时 |
| `mods.directory` | `''` | 留空用 `<dataDir>/mods`；管理员自行放目录/ZIP |
| `mods.autoWatch` | `true` | 目录变化防抖后自动重扫 |
| `render.runtimeDir` | `''` | 留空用包内 `vendor/folia-runtime/dist` |
| `render.browserPath` | `''` | Chromium/Edge 可执行文件；空则自动探测 |
| `render.ffmpegPath` | `''` | 空用 `FFMPEG_PATH` 或 PATH 的 ffmpeg |
| `render.style` | `tilt` | 默认样式（会作为首个可选项加入表） |
| `render.width` / `height` / `fps` | `1280` / `720` / `30` | 成片画幅、FPS；CPU 较慢时可调低，例如 960×540 / 15 |
| `render.maxConcurrent` | **1** | 全局同时渲染任务/Worker 数上限（1–32）；**不是硬编码，调大即增加并发槽** |
| `render.backend` | `webgpu` | `webgpu`：启用真实 GPU 硬件加速与 WebGPU（Folia 内置实际用 WebGL2；无硬件时回退 SwiftShader）；`software`：强制纯 CPU SwiftShader，结果更可复现 |
| `render.background` | `transparent` | 默认关闭外层主题背景/几何背景，只画歌词样式自身图层，透明像素用不透明黑底合成后再编码（更快）；设 `theme` 才绘制整组主题背景 |
| `render.preset` / `crf` / `audioBitrateKbps` | `veryfast` / `24` / `128` | FFmpeg CPU libx264/AAC 质量速度 |
| `render.timeoutMs` | `3600000` | 单任务超时（一小时内默认） |
| `queue.capacity` | `20` | 等待队列长度上限；满时立即拒绝且不扣次 |
| `queue.perUserPending` | `2` | 每用户排队 + 运行总数上限 |
| `queue.maxAttempts` | `2` | 仅基础设施/浏览器崩溃等临时失败重试次数；模组/素材确定性错误不重试，终态自动退次 |
| `queue.leaseMs` / `pollMs` | `30000` / `400` | 租约与空队列轮询 |
| `limits.dailyPerUser` | `3` | 每用户每日全曲生成上限；**确认时扣，失败退，成功留账** |
| `limits.timezone` | `Asia/Shanghai` | 每日重置业务时区（IANA） |
| `limits.ownerBypass` | `false` | Koishi 主人是否免扣（需宿主配置 owner 可识别） |
| `limits.adminAuthority` | `5` | 允许 `/smadmin` 与管理福利的最低 Koishi 数据库 `user.authority`；也可把 QQ 用户号填进根配置 `owner` 名单覆盖 |
| `qq.recallPrevious` | `true` | 有效选择后撤回上一张机器人卡 |
| `qq.cardTtlMs` | `600000` | 步骤卡/预览有效期（默认 10 分钟） |

## 真实 Folia 渲染管线

1. 插件入口只做 Koishi 命令、配置、状态与入队；重计算在独立 Worker 子进程。
2. Worker 重新匿名解析音频（不把会过期的签名 URL 长期保存）并下载到临时区；FFprobe 得到真实全曲时长。
3. `FoliaBrowserRenderer` 在本地静态服务器上加载真实 `mod-export.html`，调用真实 `window.__foliaModExport.configure({lines, visualizerMode, theme, songMeta, startSec:0,...})` 和 `renderFrame(t)`。
4. 每帧由真实 visualizer 输出后捕获，直接写 FFmpeg `image2pipe` 的 stdin；有背压，不逐帧落 PNG、不在内存囤全片原始帧；libx264 CPU 多线程 + AAC + faststart；先编码到临时文件再原子改名。
5. `RenderKey` 内容寻址缓存（`src/render/render-key.ts` + `cached-executor.ts`）把完成的成片复制到 `artifacts/cache/<sha256>.mp4`；后续任务若歌曲/歌词/主题/模组指纹/样式/画幅/FPS/编码参数与渲染管线版本全部一致，直接复用成片而不启动浏览器/FFmpeg（`payload.cacheHit=true`）。缓存写入失败不影响已经成功的任务；不同主题或参数不会错误复用。原版卡片亦按歌曲缓存。
6. 进度只写到 SQLite（节流），用户手动 `/进度` 才读取回复；不会主动刷消息。

### 性能实测（必须诚实看待）

**WebGPU 实测结论（这台开发机）**：

- 实际硬件：Windows，i5-10310U（4 核 8 线程）＋ **Intel UHD Graphics Gen9**。`render.backend='software'` 强制 SwiftShader，`navigator.gpu.requestAdapter()` 返回空；同机 `render.backend='webgpu'` 加上 `--enable-unsafe-webgpu --enable-features=WebGPU --ignore-gpu-blocklist`，在 localhost 安全上下文拿到 **Intel Gen9 真实 WebGPU 适配器**并成功 `requestDevice()`，WebGL 也由 `ANGLE (Intel UHD Graphics, D3D11)` 执行。诊断记录在 `renderer.diagnostics`（`webgpuAvailable/hardwareAccelerated/webglRenderer`）。
- **Folia 内置 visualizer 并不直接用 WebGPU**：源码里 Pixi 显式 `preference:'webgl'`，Three 样式用 `new THREE.WebGLRenderer`。因此实际提速来自 **Intel 核显硬件光栅/合成**（WebGPU 开关同时开放给未来支持它的模组），不是“把 Folia 改写成 WebGPU”。WebGPU 模式在只有 CPU 的 E5 上拿不到硬件加速，不会神奇变快；纯 CPU 部署用 `software`，或让它回退 SwiftShader。
- 同机、同脚本、1280×720、同一歌词行顺序帧的中位数均值（`node --import tsx scripts/benchmark-backends.ts --mode=…`）：

| 样式 | software（SwiftShader CPU） | webgpu（Intel UHD 硬件） | 观察 |
| --- | ---: | ---: | --- |
| `tilt` | 约 723 ms/帧（多次运行 560–1070ms） | 约 **266 ms/帧** | 约 **2.7×**；切歌词行首帧约 0.47–0.57 秒（CPU 约 2 秒） |
| `classic` | 约 1011 ms/帧 | 约 **236 ms/帧** | 约 **4.3×** |
| `sonnet` | 约 894 ms/帧 | 约 698 ms/帧 | 约 1.3×，逐帧波动大（0.25–1.78 秒），并非每个样式都大提速；未把所有模组列为已验证 |

> 以上是本开发机 iGPU 数据；生产 E5 纯 CPU 的数字仍是原软件路径。CPU-only 可优化：降低 `fps`/分辨率、用真实单帧预览（已实现）、`RenderKey` 成片复用（已实现）、调 x264 preset/CRF、增加 Worker 并发并实测。瓶颈仍是逐帧 Chromium 读回/PNG 捕获；当前实现不能承诺 CPU 或核显上实时 60fps。

**0.3.7 背景/抗锯齿关闭实测（同机、1280×720、`tilt`）**：

| 配置 | software SwiftShader | webgpu Intel UHD |
| --- | ---: | ---: |
| 旧默认：主题背景层开、抗锯齿 `auto` | 约 1199 ms/帧 | 约 241 ms/帧 |
| 新默认：不画外层背景（黑底合成）、全局抗锯齿 `off` | **约 75–80 ms/帧** | **约 133–138 ms/帧** |

去掉昂贵的主题背景/几何背景是主要收益；抗锯齿 pin 为 `off` 后 `Lumiere` 云端主题实际预览总耗时约从10.6秒降到8.9–9.7秒（含4.5秒档位的真实预热），稳定帧约231–355ms。注意无背景后这台 iGPU 的读回开销反而比 SwiftShader 高，`backend` 仍可按样式实测选择。关闭的是 Folia 歌词画布的抗锯齿，不是字幕字体可读性；文字/光效/粒子等样式自身语义仍保留，需要完整主题背景可把 `render.background` 改回 `theme`。

> 后端写入 `RenderKey`：切换 `software` ↔ `webgpu` 不会把两套后端的产物静默混用。GPU 与软件光栅的像素可能有细微差异，均为真实 Folia 输出。

## 模组自动识别

- 目录：`<dataDir>/mods/<id>/mod.json` + `client.mjs`；ZIP 同目录也可，解压到 `mods/.extracted/`。
- 清单 `folium:1/2`、id、版本、入口相对路径、Folia 版本范围校验；`folium:2` 接受当前独立视觉样式使用的 HTTPS `repository`/`bugs`、`contexts` 等客户端元数据，并把真实 `folium:2` 保留进运行描述符。ZIP 限大小/条目数、拒绝 `..`/绝对路径/盘符路径。
- 静态提取 `visualizers.register` / `backgrounds.register` 的 id 作为候选；实际选择后由真实导出运行时加载。加载失败会退次，不会静默用别的样式替代。
- 不提供 QQ 上传/在线市场；`folium:2` 的主进程来源模组（`sources`/`secrets`/`native` 等）不在此导出型注册表的支持范围；独立视觉样式客户端逐个实测。官方市场 `visualizer-prompt@1.0.12`（提示词）已通过真实模组目录加载；早期示例 `letterpress` 已实测可渲染，`lizi-001-particles` 有自身 iframe 初始化时序问题，可能偶发等待首句。

## 消息与数据一致性

- 每个用户+机器人+会话只有一张活动步骤链；新搜索使旧链过期。点击带版本，CAS 失败直接告知过期。
- 确认事务：校验 flow 版本/过期/阶段 → 查每日配额 → 查个人待处理上限 → 查队列容量 → 插入 `QUEUED` → 配额账本 `+1` → flow `submitted`。任何一步失败整个事务回滚，不扣次。
- Worker 租约 `leaseMs`，运行中续租；完成只可写一次；失败在事务内写 `refunded` 并幂等插入 `-1` 账本（唯一 `(job_id,reason)`）；已在 `ready` 的成片不能被再判失败/退款；发送失败只重试发送，不重渲染也不再扣。
- SQLite 为单实例单写入者；`maxConcurrent > 1` 时多个 Worker 槽并行，领取优先运行少的用户，用户内 FIFO。若未来多 Koishi 实例，需要另设单一调度者或共享数据库服务。
- 隐私：普通点歌不要求登录。管理员主动 `/smadmin login` 后才会保存网易云 Cookie 到本机数据目录，它只附加给同源 `music.ncmBaseUrl` 请求，不发送给 QQ/酷狗 Meting 或音频 CDN；不会在消息/日志回显，`logout` 会清除。日志不写带临时签名/令牌的 URL query（Worker 错误路径已清理）。

## 验证命令与结果

```powershell
npm run typecheck
npm run build
npm test
node --import tsx scripts/smoke-card.ts
node --import tsx scripts/smoke-renderer.ts
node --import tsx scripts/smoke-live-preview.ts   # 访问第三方匿名 API + 真实 Folia 预览
node --import tsx scripts/smoke-full-render.ts --width=640 --height=360 --fps=10
```

- `npm run typecheck` / `npm run build`：通过。
- 离线单测/状态模型/真实 Koishi App 装载：**171 通过、1 跳过、0 失败**（共 172）；跳过项是需要显式环境变量开关的真实浏览器用例，另以 `FOLIA_BROWSER_SMOKE=1 ...` 跑过真实浏览器/模组用例。`netease-trial.test.ts` 验证43.5秒试听/截断被 `TrialOnlyError` 拒绝且完整164.8秒被接受；`netease-auth.test.ts` 验证 Set-Cookie 属性清洗、旧凭据自动迁移、QR 状态、Cookie 落盘/同源发送；`store.test.ts` 验证可疑 ready 成片只退款一次；`adapter-source.test.ts` 验证 Windows 路径转 data URL；`delivery-diagnose.test.ts` 验证 AggregateError 展开与脱敏；`admin-authority.test.ts` 验证 authority 授权；`music-fallback.test.ts`、`http-retry.test.ts`、`builtin-styles.test.ts`、`render-backend.test.ts`、`service.test.ts` 覆盖取流兜底、重试、运行时样式、硬件后端和卡片状态机。
- 原版卡片 smoke（v0.3.13 含 Folia/Koishi 官方图标与 `AUTHOR maimai` 底栏）：真实 PNG 1020×1030，736,223 字节；smoke 报告 SHA-256 `85ab7115521c5e687d019dd56bb86c87768f636200848d98673a750fae378a55`。
- 原版候选列表卡：真实搜索“小星星”返回 5 首，经原版 `music/index.html` 模板和真实封面渲染后直接进入首屏消息。独立样张用 10 首输入验证上限/布局，1280×1314、1,146,029 字节（已去掉旧 `#听` 提示，含 Folia/Koishi 官方图标、`AUTHOR maimai` 和 v0.3.13），见 `docs/assets/candidate-list-sample.png`。
- 真实 Folia renderer smoke：`tilt`、`classic`、`mod:letterpress:letterpress` 均真实出帧；性能报告见 `test-output/renderer-smoke-report.json` / `renderer-benchmark.md`（运行产物，不入库）。
- 全量内置样式审计（刷新后的运行时，`webgpu`/硬件后端，640×360 单帧）：**19/19 全部真实出帧**，包括新增 `tune` 与之前未列的 `nebbia`、`pendolo` 等；自动非空白阈值曾把很暗的 `nebbia` 误判，人工查看该帧确有真实文字，因此保留并标注。不同样式初始化约 0.8–3.6 秒、捕获约 0.15–4.2 秒，不能视为每帧速度相同。报告：`test-output/builtin-styles-audit-webgpu.json`。
- 刷新运行时后再次真实联网点歌：“小星星 / 儿歌多多” → 原版 5 首候选列表卡 → 选歌 → 样式表显示“共19个，第1/1页” → 选新增的 **调谐 Tune** → 通过 WebGPU 优先硬件后端真实渲染 1280×720 歌词帧（`好像许多小眼睛`），预览不计次。样张在 [docs/assets/tune-preview-sample.png](docs/assets/tune-preview-sample.png)。
- 真实云主题只读探测：“晴天 / 周杰伦”多次仅读命中 stage 主题，例如“雨夜旧梦”（19 个 `wordColors`，accent `#e3a857`、bg `#141e28`）或“晴忆夜雨/晴忆午后”（两分支并集 20 个词色）；非命中的“小星星”预览明确回退普通默认主题。预览和最终渲染使用同一份 `ThemeSnapshot` 的形状与明暗规则。
- 真实全曲 smoke：见下方“最终验证”；运行产物在 `test-output/`（.gitignore）。

### 最终验证（本机实跑）

真实全曲端到端（匿名网易云“小星星 / 儿歌多多”，为了缩短验证时间用 **640×360、10fps、ultrafast、CRF28、AAC96k**；这些只是 smoke 配置，不替代默认 1280×720/30fps）：

- 流程：第三方搜索 → 真实原版玻璃卡片 → `tilt` 随机歌词帧预览 → 确认扣 1 → 独立子进程 Worker → 真实 Folia 逐帧 → FFmpeg → 自动 onReady/交付回调。
- 成片：**743 帧**、视频解码计数 743、H.264 640×360 10fps + AAC 44.1kHz 双声道、MP4 容器 74.30 秒（原始下载音频 FFprobe 74.225964 秒），完整覆盖全曲。
- 大小 **5,327,679 字节** → 按官方软限判定为 `video`；本机 `encodeElapsedMs=227800ms`，从确认到交付回调墙钟约 **234 秒**。E5 8 核目标仍需自行跑基准。
- 成片 SHA-256 `09d670826e736b8e2bccbc5a3a1887db7c17b4a90947736d50854c6c60bdd626`；`test-output/live-full-low/artifacts/` 中有实际文件；提取的30s/35s帧哈希不同，确认并非静止单帧。
- **WebGPU 硬件后端全曲复测**：同一 smokes 配置、同歌/同分辨率/同帧率，`render.backend='webgpu'` 走 Intel UHD 硬件：743 帧、74.30 秒、H.264 640×360 10fps + AAC、**4,733,823 字节**；`encodeElapsedMs=102294ms`，从确认到交付墙钟约 **108 秒**（软件 SwiftShader 为234秒，约 **2.16×** 端到端提速）。成片在 `test-output/live-full-webgpu/artifacts/`，SHA-256 `f562787fbb3db8352032c2ff33837a5226bc7936f8858aedb585526961509738`。这是开发机核显的数据，不等同 E5 纯 CPU。
- 这次全曲 smoke 在加入内容寻址包装器前直接验的是 Worker 子进程；包装器本身另有命中不调用 inner executor 的单测。未接真实 QQ 账号上传，因此 30MB+ 的 `h.file(filename='….mp4')` 实际客户端展示需在目标机器人按 `adapter-qq-crack` 权限实机验证。

## 管理员网易云扫码登录

自建 API 默认监听 `http://localhost:3000`，公开搜索/详情等接口可用后，在群里或私聊发送：

```text
/smadmin login
```

- 按 Koishi 实际登录用户的数据库 `authority` 授权：默认 **`authority >= 5`**（可用 `limits.adminAuthority` 调整），或用户 ID 在根配置 `owner` 名单里。截图里管理员账号 `麦麦 404 not found` 的 authority=5，普通成员=1；0.3.0 曾错误地只认 `ctx.config.owner`，0.3.1 已修复。拒绝提示会显示当前 authority 方便排查。**不要求私聊权限**，群里触发也可用，但二维码会直接发到当前群、所有成员都看得到；请管理员本人在管理员群使用并立即扫，别人先扫会成为其账号登录。也可用 `/smadmin qr`。
- 插件实际调用本机 API 的 `/login/qr/key` → `/login/qr/create?qrimg=true`，把返回的 PNG 直接发到当前会话，然后后台轮询 `/login/qr/check`。扫码后会在当前会话提示“已扫码，请在手机上确认”；成功后提示昵称并保存 Cookie，不会发或记 Cookie 原文。二维码过期/错误会提示重新发送。**0.3.4** 会清洗扫码返回里拼接的 `Set-Cookie`：只保留唯一的 `name=value`，丢弃 `Max-Age/Expires/Path/Domain/…` 属性；旧文件在加载时自动迁移。
- Cookie 存于 `<dataDir>/auth/netease.json`（权限尽量0600），重启后自动加载；主进程的搜索/详情/歌词/取流和独立 Worker 的取流都动态读取该登录态，拿不到文件时自动按未登录处理。登录后的共享 Cookie 会用于该机器人实例的网易云请求，普通用户不需要各自登录。
- `/smadmin status` 查看是否已保存登录态及昵称/时间；`/smadmin logout` 清除本地 Cookie 并尽力调用 `/logout`。轮询在新登录、退出或插件卸载时取消；旧的二维码轮询不会覆盖新登录态。
- 已实测本机 API `http://localhost:3000`（NeteaseCloudMusicApi 4.39.0）：搜索、详情、歌词、`/song/url/v1` 和 QR key/create PNG 均成功返回，返回的音频直链可访问。真实 VIP 账号清洗 Cookie 后 `/login/status` 为非匿名、profile 有昵称；`Approve Please, Genie!`（元数据164.8秒）取流从匿名试听43546ms变为完整164800ms、128kbps MP3 2,637,784字节（更高等级也可用）。Unit tests 用假 API 覆盖 801/802/803/800、Cookie 落盘/清洗、退出及 Cookie 仅发送给网易云 API 同源。
- **为什么以前是43秒**：不是歌曲本身43秒，也不是“VIP没登录”这么简单——扫码其实成功了，但原始 Cookie 含重复 `Max-Age/Expires/Path`，API 没认出来，仍返回 `freeTrialInfo.end=43`、`time=43546ms` 的试听。0.3.4 已在取流解析层拒绝任何 `freeTrialInfo` 或明显短于歌曲时长的返回（`TrialOnlyError`）；`/smplay` 会提示试听片段而不是发送43秒；渲染 Worker 在下载后用 FFprobe 实测时长二次校验，不消耗整曲帧；交付前还会校验已有成片时长，43.5秒的旧成片会标记失败、自动退1次、删对应缓存且不发送。`music.neteaseAudioFallback` 默认改为关闭，避免匿名兜底再次拿回试听。已有错误成片不能自动补长，需确认新 Cookie 生效后重新点歌确认生成。

## 故障排查：`Request failed: fetch failed`

2026-12-23 01:51–01:55（Asia/Shanghai）收到的三类日志是同一类传输问题：网易云搜索 `/cloudsearch`、取流 `/song/url/v1`，以及 QQ 歌词 `musicapi…/api?server=tencent&type=lrc`。当时本机探测结果：

- 两个 `*.bixygames.com` 域名都能解析到 Cloudflare 地址，但直接 TCP/TLS 请求等待超时；同期百度、GitHub、网易云官网可访问，不是整台机器断网。
- 两个接口随后呈现间歇性恢复/再超时：同一台机器上 QQ 搜索曾成功返回，紧接着又超时；网易云有时经重试后成功。说明是上游边缘/源站链路抖动，不是某首歌、歌词解析或 Folia 渲染器错误。
- 主题接口 `api.folia-ce.cn` 同时出现过 Cloudflare 1033（隧道源站不可用）；主题失败一直按设计回退 Folia 默认主题，不影响视频渲染。

插件处理方式：

- `0.2.1` 对幂等 GET 的连接失败/超时自动重试，默认额外重试 **1 次**、等待 `600ms`（再失败才终态）；可在 `music.maxRetries`、`music.retryDelayMs` 调整。退避期间点击取消/作业超时可立即打断重试。重试只能吸收短暂抖动，上游持续不可达时仍会失败。
- 网络错误日志现在保留底层 cause code（如 `UND_ERR_CONNECT_TIMEOUT`、`ECONNRESET`），URL 只显示 origin/path，不再把长 query 或临时 token 打进错误文本。
- 搜索/选歌/预览阶段失败会直接提示“连接第三方音源失败，请稍后再试”，不进入扣次；已确认入队的渲染任务若因上游持续失败到终态，会按原状态机自动退款，不会最终留账。Worker 的瞬时错误分类已识别新 cause code，可走持久队列重试。
- `0.3.0` 起网易云默认改为自建 `http://localhost:3000`，直接绕开原先不稳定的公共 Cloudflare 网关。建议保留该本地 API 运行；QQ/酷狗仍可在 `music.metingBaseUrl` 配置可用的匿名 Meting。插件不会登录第三方公共接口，也不会写死某个 Cloudflare 边缘 IP 绕过故障。

## 隐私、许可与上游

- 本仓库私有，不公开；`private:true`、`license: UNLICENSED`。
- `vendor/folia-runtime/dist` 是真实 Folia 上游构建产物，沿用其 **AGPL-3.0**，随附 `vendor/folia-runtime/LICENSE`，上游版权归原作者；不要把它当成本仓库原创或删掉声明。第三方匿名音乐接口不属于本仓库，随时可能限流/失效。
- `adapter-qq-crack` 仅作为接口兼容目标，没有把其整个源码复制进本包；Markdown 原生标签与媒体发送策略按公开源码/文档实现。
