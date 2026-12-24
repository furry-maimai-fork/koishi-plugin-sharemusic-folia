# koishi-plugin-sharemusic-folia

基于 Folia 的 Koishi 歌词视频生成插件。

把点歌、歌词预览、逐帧渲染、MP4 交付和每日配额放进同一个 Koishi 插件。成片不是实时录屏，而是用真实 Folia visualizer 按歌曲时间离线渲染，再由 FFmpeg 编码为 H.264 + AAC。

当前版本：**0.8.2**。

## 功能

- **真实 Folia 渲染**：内置 Folia 0.8.3 导出运行时，支持内置 visualizer、主题与本地模组。
- **歌曲时间驱动的动画**：虚拟时钟让相机、弹簧、粒子和歌词进度按歌曲时间推进，不随截图耗时漂移。
- **真实音频频谱**：对下载的音频逐帧做 FFT，把 1024 个频谱值、power、bass、lowMid、mid、vocal、treble 注入可视化；Diorama 的幽灵文字与音频响应可离线出现。
- **直接播放与音质下载**：候选卡在「直接播放」后提供「下载」按钮，点下载会发一张新的 Markdown 音质卡。表头直接是各档位名称：标准、较高、极高、无损、Hi-Res、高清臻音、沉浸环绕声、杜比全景声、超清母带；下方只放 9 个「下载」按钮，不在网格里写 128k/192k/320k 等码率数字。所选档位不可用时按音源实际返回，并在下载说明/文件名中标注实际质量。下载的歌曲始终以文件发送。直接播放不发文件：QQ 上不超过 5 分钟发一条语音，超过 5 分钟切成每段最长 295 秒的语音依次发送，两项都不占 Folia 生成次数。
- **VIP 标识**：只有网易云 `fee=1`（VIP 专属，未登录/无会员通常无法完整播放）标为 VIP；`fee=8`（标准/较高/极高音质可免费播放，只有更高档位可能收费）不再误标，`fee=0` 免费和 `fee=4` 购买专辑也不标。候选列表主封面、更多曲目小封面及已选歌词卡大封面的右上角显示金色 `VIP` 徽标；VIP 状态纳入候选卡和歌词卡缓存键，规则修正后旧图会自动重绘。
- **连续换句与开场运镜**：Diorama 导出携带稳定的歌曲 `seed`，整首歌复用同一条 3D 走廊；换到下一句歌词时只推进读取位置，镜头按原生的 SmoothDamp 在句间连续推移，上一句从镜头旁掠过、新一句推近对焦，不再另建走廊或瞬移镜头。新成片预热后仍用 1.5 秒纯视线推近作为开场，歌唱开始后交还普通近景跟随；试渲染在前一句保留 2 秒铺垫，再显示换句和新一句推进。
- **CSS 动画同速**：群唱的表情包抖动、光晕平移等 CSS keyframes 由歌曲虚拟时钟逐帧驱动，不再按服务器截图耗时加速。
- **完整 MP4**：H.264 + AAC、`faststart`、临时文件原子落盘；按实际音频时长逐帧渲染。
- **真实封面传入可视化**：Worker 下载封面并转成经 MIME/大小校验的 `data:image` URL，经重建的 Folia 导出页转发给 visualizer；Monet、Pendolo、Cappella 等使用封面的样式不再拿到空封面。全曲、试渲染与自定义时间轴均生效。
- **封面即封面的歌词卡**：已删除全部唱片框、光盘、炫光与中心环资源，也删除从封面像素提取调色再给歌词上色的原逻辑。歌词卡左侧现在直接显示一整张方形封面图（`object-fit: cover`），配色只来自本插件固定主题与云缓存关键词色。
- **真实示例预览**：不再使用 GIF。19个内置样式各带一张真实 Folia 渲染的960×540示例 PNG，直接内置在 `assets/previews/`；示例内容固定为自写主歌词、底部英文翻译，以及上游 `VisualizerHarmonyOverlay` 根据结构化 `backgroundVocals` 与歌曲时间渲染的独立和声歌词轴（不再用括号把和声硬塞进翻译）。本地 mod 首次启动只渲染这一张固定示例并缓存到 `artifacts/previews/modules/`；同一内容摘要不再渲染，模组变更后才重渲，不再拿用户真实歌词逐次生成。预览确认面板显示该示例图，不计次。
- **恢复玻璃质感 + Shotium 截图**：候选列表卡与选歌歌词卡恢复之前的液态玻璃、透明叠层、反光描边和光盘质感；出图默认改用内置的 `@pixel.js/shotium`（裁剪自 Chromium 的 Blink/Skia，不执行 JS、无需启动浏览器页面）。Shotium 不运行原模板的光学装饰脚本，原样保留 CSS 的玻璃/光盘效果，并以同字号的系统字体 CSS 回退避开约 17 MB 内嵌字体的解码等待。旧暖 Chromium 后端保留为自动降级，也可用环境变量 `SHAREMUSIC_CARD_BACKEND=playwright` 强制。候选列表卡、已选歌词卡和 Folia 预览出图前仍会先发「加载中…」，结束后无论成功失败都立即撤回；命中磁盘卡片缓存仍直接复用。
- **内置网易云后端**：插件内置 `@neteasecloudmusicapienhanced/api@4.39.0` 并在自己进程里启动仅监听 `127.0.0.1` 的 API 服务（默认自动选空闲端口，可用 `music.backendPort` 固定）；搜索、详情、歌词、封面、取流、扫码登录和渲染 Worker 全部走这个内置服务，不再需要另行运行 `D:\server\api-enhanced` 或填写外部 `ncmBaseUrl`。仍可在配置把 `music.embedded` 设为 `false` 以兼容旧外部服务。
- **在自己的浏览器中渲染（原版 Folia-Lite UI，源码级裁剪）**：`selfRender.enabled=true` 时必须填写用户可访问的 `selfRender.publicUrl`，并配置监听 `selfRender.port`（默认 `3210`）。选歌后的样式选择卡底部会多出「在自己的浏览器中渲染」链接；打开后直接运行内置的 **Folia-Lite 2.3.6 原版源码重新构建的界面**，右下角悬浮手柄展开控制面板。裁剪是在 Lite 源组件中直接删除其他标签页/设置/按钮后重新构建，不是用 JS/CSS 事后隐藏，因此不再有旧设置一闪而过：面板默认就是设置页，只包含 **歌词样式/动画、背景类型、字幕设置**。动画选择器每次打开面板时默认展开；**字幕设置**直接内联在动画/背景设置下方，所有字幕行、行数、透明度、背景、模糊、缩放和副字幕内容都完整列出。播放条悬停/展开时的浮动小开关只保留动画设置（歌词样式）一个，其余小开关、歌词过滤与命令面板入口均从源组件删除。播放通过浏览器 `HTMLAudioElement` 驱动原版播放/暂停/拖动；WebAudio `AnalyserNode` 实时计算 64 段频谱，经原版 `__foliaSpectrum` 入口驱动动画；宿主 `mods/` 加载的视觉/背景模组会进入原版样式与背景选择器并可由 `/mods/<id>/...` 取文件；云端主题的 `wordColors` 写入原版原生主题缓存，用于关键词高亮。歌词、封面、音频通过带随机令牌的有效期链接提供，不占 QQ/Folia 配额。
- **只保留网易云音乐**：音乐层、卡片和命令帮助中已删除 QQ 音乐、酷狗、酷我、咪咕等平台映射、别名、图标和来源选择；所有歌曲统一为 `netease`，旧缓存里的来源字段也归一到网易云。
- **返回上一步移出表格**：样式选择卡和下载音质卡不再用空白单元格/表格行放返回按钮，改为表格下方独立一行原生的「↩ 返回上一步」按钮；浏览器渲染链接继续显示在它下方。
- **QQ 卡片动态回退与素材库配额维护**：候选歌曲卡、单帧预览卡优先按原样发送**单条图文 Markdown**。QQ 的 Markdown 图片素材库每机器人上限 100 张，已满时腾讯返回 `40035007 markdown image quota exceeded`；发送前会先查询服务端真实素材列表，用量达到 95 张就从最旧的开始清理（一次最多 20 张，已发消息自带副本不受影响），收到 `40035007` 时也会清理后重试原单条卡片。只有素材接口仍失败时才动态回退为普通图片消息 + 纯文本 Markdown 按钮消息，并同时记录两条消息 ID 以便完整撤回。首次尝试直接调用 `bot.sendMessage`（Koishi 的 `session.send` 会吞掉适配器异常并返回空数组，无法触发回退）；普通网络错误不会触发回退，网络正常时仍保持一条卡片。
- **免费试渲染5秒**：自动选在真实歌词换句附近（有前奏铺垫、换句和新句推进），不再固定从开头静音/无歌词处开始；音频、频谱与视频共用同一歌曲时间偏移。不检查每日次数、不写扣费账本、不读写全曲缓存，完成后照常交付。
- **自定义时间轴**：预览面板「自定义」填入可直接编辑的 `smrange <flowId> <version> 00:00-00:60`，替换区间后发送即可按秒数裁剪画面与音轨；正常计入一次生成，越界不扣次，片段不读写全曲缓存。
- **内容寻址缓存**：歌曲、歌词、主题、样式、模组和编码参数一致时复用完整成片；试渲染永远绕过完整成片缓存。
- **本地模组**：扫描 `mods/` 下的目录或 ZIP，校验清单并加载 visualizer；不提供在线模组市场。
- **Folia 云主题**：查询云缓存主题与关键词着色，失败或未命中回退默认主题，不因此扣次。命中时不仅驱动视频，也会在选歌后的歌词卡摘录中标出云缓存 `wordColors` 的关键词颜色。歌词卡使用固定插件/云主题色，不再从封面取色。每行前面显示开始时间、后面显示结束时间（`mm:ss.xx`），有时点的翻译以第二行显示并同样支持关键词着色。
- **逐字歌词分词与毫秒时长**：自建 NetEase `/lyric/new` 的 `yrc` 提供真实逐词毫秒时间时，歌词文档标记为逐字歌词（普通 LRC 仍为整行）。歌词卡直接在原歌词行中按 Folia 上游 `wordSegmentation` 规则插入词间空格：优先用户保存的边界，其次上游自动边界，最后 `Intl.Segmenter`；中文和英文都按词切分。每个词下方只显示很小的纯毫秒数字并相对该词居中（不再显示 `ms` 后缀或重复的词块行）。普通整行歌词不显示该区域。
- **歌词页状态**：歌词区域顶部直接显示 `逐字歌词` 或 `整行歌词`，并显示 `主题命中 · 主题名` 或 `主题未命中`；这两项状态也参与歌词卡缓存键。
- **每日配额与持久队列**：确认时扣1次，失败自动退回；独立 Worker、租约续租、崩溃恢复与手动进度查询。

## 输入范围

插件默认不再连接任何单独部署的本机音乐 API：

1. 内置网易云后端 `@neteasecloudmusicapienhanced/api@4.39.0` 在插件进程内启动，只监听本机回环端口；负责搜索、歌曲详情、歌词、封面、音频取流和管理员扫码登录。它再向网易云上游取数据。`music.embedded=false` 时才退回旧的 `music.ncmBaseUrl` 外部 API。
2. Folia 云主题，默认 `https://api.folia-ce.cn`，由 `theme.cloudBaseUrl` 配置；可关闭。
3. 开启 `selfRender.enabled` 后额外启动自助渲染 HTTP 服务（`selfRender.host:port`），供用户的浏览器访问 `selfRender.publicUrl`；不会向公网暴露内置网易云后端端口。

QQ／酷狗 Meting、公共匿名音源兜底和内置网易云图标/品牌露出已经移除。卡片使用 Folia 标记与中性的「本地音乐」名称。

## UI 来源与修改

本插件不是从零重画的 Folia，也没有把上游界面声称为原创：

- **歌词视频可视化**：来自 **Folia 0.8.3**。`vendor/folia-runtime/dist` 是上游导出运行时的真实构建产物，保留其 AGPL-3.0 `LICENSE` 与版权声明。虚拟动画时钟、频谱注入、Diorama 的歌曲 `seed` 传递属于本插件的离线导出适配，不改变上游可视化归属。
- **候选歌曲列表卡、选歌歌词卡的视觉模板**：起初改编自 **ShareMusic 原有 UI**（其 `music/index.html` 模板、CSS 与素材），由本插件接入 Folia 预览、QQ Markdown 按钮和失败重试。当前版本已删除上游光学唱片素材与封面取色上色链路，只保留封面大图与自有排版；上游 UI 及其素材的权利归原作者，本项目不宣称对其拥有原创权。
- **QQ 交互层**：样式选择、预览操作行、`qqbot-cmd-input` 按钮、`/sm*` 指令和示例预览确认卡是 Koishi 插件侧的实现，不属于 Folia 桌面 UI。
- **示例预览资源**：`assets/previews/*.png` 是用上述真实 Folia 运行时对19个内置样式渲染的示例帧，文字全部为本项目自写的演示歌词；本地 mod 的示例帧在用户机器上按模组内容生成到数据目录，不随仓库打包，也不把模组画风声称为本插件原创。
- **图标**：Folia/Koishi 标记来自各自官方素材；第三方平台图标及网易云品牌素材已从发行版移除。

如果你依据本仓库再分发或修改 UI，请同时核对 Folia、ShareMusic 原模板及其素材各自的授权与署名要求。

## 开源协议

本项目与上游 Folia 使用相同的 **GNU Affero General Public License v3.0 only（AGPL-3.0-only）**。根目录 [LICENSE](LICENSE) 为上游许可证全文；`package.json` 的 SPDX 标识为 `AGPL-3.0-only`。分发修改版或通过网络向用户提供修改版时，请遵守 AGPL 对对应源码、许可证保留与版权声明的义务。第三方依赖、字体、图标和模组仍分别遵循其自身授权。

## 环境要求

- Node.js **≥ 22.13**。
- Koishi **≥ 4.18.7**，并启用一个 Koishi 数据库服务（插件声明 `inject = ['database']`）。
- `ffmpeg`、`ffprobe`，或配置完整路径。
- Chromium / Edge；`render.browserPath` 留空时自动探测。
- 想要原生 Markdown 按钮与视频发送时，需要支持这些能力的 QQ 适配器。

```powershell
git clone https://github.com/furry-maimai-fork/koishi-plugin-sharemusic-folia.git
cd koishi-plugin-sharemusic-folia
npm ci
npm run build
```

将构建后的目录作为 Koishi 本地插件加载，在 Koishi 控制台启用 `sharemusic-folia`，然后配置自建本机音乐 API。构建产物是 `lib/`，不要把源码目录直接当插件入口。

## 使用流程

```text
/sharemusic 歌名
  → 候选歌曲列表卡 + 序号／渲染／播放按钮
  → 选歌
  → 选样式（4列中文按钮，全部显示不翻页）
  → 真实单帧预览
      ├─ 试渲染5秒（免费）
      ├─ 确认生成全曲视频（扣1次）
      └─ 返回上一步
  → 后台逐帧渲染、FFmpeg 编码、被动回复交付
```

主要指令：

| 指令 | 作用 |
| --- | --- |
| `/sharemusic <歌名>`、`/点歌 <歌名>`、`/sm <歌名>` | 用自建本机音乐 API 搜索 |
| `/smpick <flowId> <version> <option>` | 卡片按钮填入：选歌、选样式 |
| `/smtrial <flowId> <version>` | 免费试渲染前5秒；不消耗次数 |
| `/smconfirm <flowId> <version>` | 确认生成全曲视频，扣1次并排队 |
| `/smplay <flowId> <version> <option>` | 直接播放歌曲，不占渲染配额 |
| `/smdownload <flowId> <version> <option>` | 打开下载音质选择卡；下载始终以文件发送 |
| `/smget <flowId> <version> <option> <quality>` | 音质卡选定后下载文件，不占渲染配额 |
| `/smback <flowId> <version>` | 返回上一步，不扣次 |
| `/smprogress [任务号或尾号]`、`/进度` | 查询自己的任务进度；不主动刷屏 |
| `/smadmin login` / `status` / `logout` | 有权限的管理员维护本机音乐 API 登录态 |

按钮填入的步骤卡带 `flowId + version`，重复点击、过期或别人的卡不会重复扣次。

## 配置

完整配置由 Koishi Schema 提供，常用项如下。

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `dataDir` | 空 | 数据目录；空时使用 `<Koishi baseDir>/data/sharemusic-folia` |
| `music.embedded` / `music.backendPort` | `true` / `0` | 是否内置并自动启动网易云 API；回环端口，`0` 为自动选空闲端口 |
| `music.ncmBaseUrl` | `http://localhost:3000` | 仅 `music.embedded=false` 时兼容旧外部音乐 API 的基址 |
| `music.timeoutMs` / `music.maxResults` | `15000` / `5` | 请求超时、搜索候选数（1–10） |
| `music.maxRetries` / `music.retryDelayMs` | `1` / `600` | 幂等请求的短暂网络重试与基础退避 |
| `theme.enabled` / `theme.cloudBaseUrl` | `true` / `https://api.folia-ce.cn` | Folia 云主题开关与地址 |
| `theme.preferMode` / `theme.keywordColoring` | `dark` / `true` | 明暗分支与关键词着色 |
| `mods.directory` / `mods.autoWatch` | 空 / `true` | 模组目录，空时用 `<dataDir>/mods`；自动重扫 |
| `render.browserPath` / `render.ffmpegPath` | 空 | 留空自动探测 |
| `render.style` | `tilt` | 默认可选 visualizer |
| `render.width` / `render.height` / `render.fps` | `1280` / `720` / `30` | 成片尺寸与帧率 |
| `render.backend` | `webgpu` | 优先硬件加速；`software` 强制 SwiftShader CPU |
| `render.background` | `transparent` | 默认只画歌词样式图层；`theme` 可启用完整主题背景。本地模组样式强制使用主题背景；雾笺使用单独的亮雾渐变背景，保证歌词可读 |
| `render.maxConcurrent` | `1` | 同时运行的渲染任务／Worker 上限 |
| `render.preset` / `render.crf` / `render.audioBitrateKbps` | `veryfast` / `24` / `128` | H.264 presets、质量与 AAC 码率 |
| `render.timeoutMs` | `3600000` | 单任务超时 |
| `queue.capacity` / `queue.perUserPending` | `20` / `2` | 队列容量与每用户待处理上限 |
| `queue.maxAttempts` / `queue.leaseMs` / `queue.pollMs` | `2` / `30000` / `400` | 重试、租约与轮询 |
| `limits.dailyPerUser` / `limits.timezone` | `3` / `Asia/Shanghai` | 每人每日全曲次数与重置时区 |
| `limits.ownerBypass` / `limits.adminAuthority` | `false` / `5` | 主人免扣与管理权限 |
| `qq.recallPrevious` / `qq.cardTtlMs` | `true` / `600000` | 撤回旧步骤卡、卡片有效期 |
| `selfRender.enabled` / `selfRender.publicUrl` | `false` / 空 | 是否开放浏览器自助渲染；开启后公网地址必填（如 `https://music.example.com`） |
| `selfRender.port` / `selfRender.host` | `3210` / `0.0.0.0` | 自助渲染服务监听端口与地址；需在防火墙/路由器放行并指向公网地址 |
| `selfRender.linkTtlMs` | `86400000` | 单曲自助渲染链接有效期 |

## 数据与持久化

真正的业务状态通过 **Koishi `ctx.database`** 持久化，模型为 `sharemusic_folia_state`，主记录 id 为 `main`。流程、任务和配额账本写入一个 JSON 快照；调度器使用同步内存工作副本，每次事务后合并异步保存，插件卸载时刷新待写数据。

从旧版升级时，若 Koishi 数据库中尚无状态记录而旧 `<dataDir>/sqlite/state.sqlite` 存在，会一次性导入旧流程、任务与账本。正常运行时不再写插件自己的 SQLite 状态库。

运行文件仍位于数据目录：

```text
data/sharemusic-folia/
├─ mods/                  # 可选本地模组
├─ artifacts/             # 成片、预览、完整成片缓存
├─ cards/ covers/         # 卡片与封面缓存
├─ auth/                  # 管理员登录态（仅管理员启用时）
├─ fonts/ temp/ cache/
└─ sqlite/state.sqlite    # 仅作旧版一次性导入来源
```

不要公开 `auth/`、Koishi 数据库或含登录态的数据目录。

## 渲染实现

1. 确认后在持久队列创建任务；Worker 重新解析并下载音频，用 FFprobe 获得真实时长，校验不是试听截断片段。
2. Worker 将真实音频解码为单声道 PCM，在每个视频帧的时间戳计算 FFT 频谱与频段能量。
3. `FoliaBrowserRenderer` 在本地静态服务器加载内置 `mod-export.html`，配置歌词、主题、visualizer 与歌曲元数据。
4. 每帧设置歌曲时间并注入该帧频谱；动画时钟按 `1/fps` 推进，避免磁盘/截图耗时改变动作速度。Diorama 带同一歌曲 `seed` 进入整首歌的连续镜头序列，换句不额外跳过虚拟时钟。
5. PNG 帧经管道写入 FFmpeg，编码为 H.264 + AAC；输出先写临时文件，再原子改名。
6. 完成的任务按内容哈希缓存；交付失败只重试发送，不重新渲染、不重复扣次。
7. 免费试渲染只编码前5秒：分析帧数、视频帧、音轨时长均为5秒，`payload.trialSeconds=5`、`charged=false`、`billing=none`，且不触碰全曲缓存。

内置运行时位于 `vendor/folia-runtime/dist`，其中 Folia 上游产物遵循其自带 AGPL-3.0 授权与 LICENSE；第三方字体、图标和模组素材沿用各自许可与声明。

## 开发与验证

```powershell
npm run typecheck
npm run build
npm test
```

测试覆盖状态机与计费幂等、免费试渲染、缓存隔离、音频 FFT/频谱、渲染参数、交付与权限，以及真实 Koishi App 生命周期和 `ctx.database` 保存→重载恢复。渲染器、音频分析与模组的真实浏览器冒烟脚本位于 `scripts/`；它们可能依赖本机 FFmpeg、Chromium 或本机音乐 API。

发布运行时更新后需重启 Koishi；仅更新文档或包元数据不需要重启。
