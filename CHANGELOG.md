# Changelog

## 0.8.2 — 2026-12-24

- Root cause from QQ's response: `code/err_code 40035007`, message `markdown image quota exceeded`. The bot's QQ Markdown image material library reached its 100-image limit; adapter-qq-crack's cleanup only knows images uploaded in the current process, so after a restart its cleanup list was empty and the Bad Request escaped.
- Before sending a QQ inline Markdown card, the plugin now queries the real server-side material list via `bot.internal.getMediaImages`, and when usage is >=95 deletes the oldest server-side entries (up to 20) to bring it back below the cap. Already-sent messages own server copies, so removing old material links does not remove sent cards. On a live `40035007`, it also reclaims entries and retries the original combined card once. If quota cleanup is unavailable it still dynamically falls back to image + text-only Markdown without an uncaught error.
- Added regression coverage for a full 100-image library: oldest 20 are deleted, one new image is uploaded, and the normal single combined Markdown card is sent.

## 0.8.1 — 2026-12-24

- Fixed the v0.8.0 QQ fallback never firing. Koishi's `session.send()` catches adapter errors internally, logs `[W] session Error: Bad Request`, and resolves to `[]`, so awaiting it cannot enter a catch. The initial single-Markdown-card attempt now calls the bot's raw `sendMessage` with the same channel/referrer/session options; a rejected QQ media upload is then actually caught, logged with upstream response details, and the card is resent as ordinary image + text-only Markdown. Other errors still propagate unchanged. This was our integration bug; the HTTP 400 itself is the response from QQ's media-images prepare endpoint.

## 0.8.0 — 2026-12-24

- QQ card sending now attempts the original single combined Markdown image card first and only dynamically falls back to ordinary image message + text-only Markdown controls when the error chain is from adapter-qq-crack `prepareMediaImage`/`uploadMaterial` (or its media-image error code). Unrelated errors are not retried; fallback still packs both ids for complete recall. Replaces 0.7.1's unconditional split.
- Replaced runtime DOM hiding with a real source-level Folia-Lite v2.3.6 rewrite and rebuilt the vendored web bundle (`index-Dh0KqIFj.js`): LitePanel is settings-only (other tabs/pages removed from its source import graph), settings JSX contains only animation, background and subtitles, top back/HUD buttons are deleted, and `lite-bridge.js` contains no querySelector/hide/style-pruning logic or timers.
- The animation style picker starts expanded whenever the settings panel opens (component mounts only while open). Subtitle settings are restored as an inline full settings surface below the animation/background controls: all rows, row source/count, opacity, background, upcoming-blur, scale and secondary-content controls are visible directly instead of behind a section button or modal.
- The floating expanded playback-bar quick actions are source-reduced to only the animation settings (`lyric-style`) button. The subtitle/sleep-timer/HUD/filter/command-palette mini switches are no longer rendered.

## 0.7.1 — 2026-12-24

- Fixed QQ card delivery failing with `Error: Bad Request` from adapter-qq-crack `prepareMediaImage`/`uploadMaterial`. QQ Markdown inline-image uploads were being rejected for valid candidate/preview PNGs. On QQ the plugin now sends the card bitmap as a normal image message and the controls as the following text-only Markdown message, avoiding the unstable `/v2/media-images/prepare` path entirely. Both message ids are stored together in `cardMessageId`; recall/back/next selection recalls every part. Other platforms keep the combined Markdown behavior.

## 0.7.0 — 2026-12-24

- Fixed false VIP badges on freely playable `fee=8` tracks such as `520am（司凤版）` (id 3463322610, `fee=8`/`privilege.fee=8`, full standard/exhigh streams playable without membership). VIP is now set only for `fee=1` VIP-only tracks; fee 8 only gates some optional higher-quality streams and no longer marks the whole song/cover as VIP. Candidate/song cache keys already include the boolean state, so redrawing produces unbadged covers.
- Expanded `/smdownload` quality choices beyond lossless. NetEase `/song/url/v1` levels now include Hi-Res (`hires`), 高清臻音 (`jyeffect`), 沉浸环绕声 (`sky`), 杜比全景声 (`dolby`) and 超清母带 (`jymaster`) in addition to standard/higher/exhigh/lossless. Downloading a higher tier requests that exact level; if the account/source returns a lower actual level, the file notice and filename report the real returned bitrate/format.
- Restyled the download-quality Markdown grid: each column header is directly the tier name (标准/较高/极高/无损/Hi-Res/高清臻音/沉浸环绕声/杜比全景声/超清母带), and the only row underneath contains nine buttons each labelled `下载`. Bitrate numbers such as 128k/192k/320k are no longer shown in the grid.

## 0.6.4 — 2026-12-24

- Fixed the browser-render copy block to use `点击复制使用浏览器打开→` directly as the opening-fence info-string marker (` ```点击复制使用浏览器打开→ `) with the URL on the next line. QQ now places its automatic copy control in the proper position; the separate hint paragraph was removed.

## 0.6.3 — 2026-12-24

- Below the `在自己的浏览器中渲染` link in the style picker, added the copy helper `点击复制使用浏览器打开→` followed by a fenced Markdown code block containing the same browser-render URL (no table), so QQ users can copy the whole link with one tap.

## 0.6.2 — 2026-12-24

- Fixed browser self-render having no sound and no advancing timeline on the HTTPS public site. NetEase returns HTTP audio CDN URLs (blocked as mixed content on HTTPS), and Chromium also aborted its cross-origin range response. `/api/self-render/:token/audio` now fetches the signed stream over HTTPS and proxies the bytes plus `Range`/`206` metadata through the same public origin. The browser receives normal same-origin MP3 data, restoring real sound, current time, progress bar and lyric progression.
- Cache-busted `/lite-bridge.js?v=0.6.2` and switched it to `no-store` so browsers that loaded the 0.6.0 script cannot keep the old rule that hid the transport bar for five minutes; the original playback bar/play button stays visible after refresh.

## 0.6.1 — 2026-12-24

- Fixed missing Lite playback bar/play button on the browser self-render page. The chrome-pruning rule accidentally matched every `.lite-chrome-item`, which also includes the bottom transport overlay. Only the top-left back and top-right HUD buttons are hidden now; the original playback bar, play button, progress slider, artist/title and duration stay visible and drive the real browser audio.
- Fixed host-loaded animation mods not appearing in the Lite style picker. Client-only mods must keep `hasMain: false` in the native snapshot even though they have a `client` entry; the host registry bridge now does this, and the real `/mods/<id>/<client>` module and its relative imports load into the original picker (verified with all four live host mods: 糖果飞行/星潮银河/提示词/文闪).

## 0.6.0 — 2026-12-24

- Replaced the hand-drawn browser self-render controls with the original Folia-Lite web frontend (vendored `assets/self-render/lite`, 1848 files). A browser bridge (`lite-bridge.js`) hydrates the native bridge snapshot per share with song/cover/translated lyrics and drives real `HTMLAudioElement` playback through `FoliaNative.control`, while preserving the original timeline UI. All original tabs/settings are hidden except the actual **歌词样式 / 动画** and **背景类型** rows and their own native pickers/parameter panels.
- Browser self-render now supports host-loaded mods: loaded entries from the plugin `ModRegistry` are exposed through the Lite snapshot and their client files through `/mods/<id>/...`. Real-time audio spectrum is computed with WebAudio `AnalyserNode` and fed to the original `__foliaSpectrum` signal path. Cloud theme `wordColors` are passed in the original native theme cache for keyword highlighting.
- Removed all non-NetEase music platform support: platform maps/aliases/icons and smoke fixtures for QQ Music/Kugou/Kuwo/Migu/Bodian/5sing/Bilibili are gone; cards and user text always resolve to `网易云音乐`, and only the NetEase music source remains.
- Moved every `↩ 返回上一步` out of Markdown tables. Style selection now shows the complete grid only, then the standalone back button and browser link; download quality shows its four quality choices only and then a standalone back button.

## 0.5.0 — 2026-12-24

- Restored the previous glass card art direction (liquid-glass layers, optical discs, reflections, cover art) while keeping VIP badges and loading lines. Card bitmaps are now captured primarily by bundled `@pixel.js/shotium@0.15.0` (Blink/Skia in-process, no V8, no Playwright page or `page.route` network interception). Shotium skips the old optical JS, so the original CSS disc/glass rendering is retained and a system-font override avoids ~17 MB font decoding for the screenshot. The warm Playwright path remains as automatic fallback (`SHAREMUSIC_CARD_BACKEND=playwright` forces it).
- Bundled the NetEase backend (`@neteasecloudmusicapienhanced/api@4.39.0`) and start it inside the plugin on `127.0.0.1` (automatic free port by default, or `music.backendPort`). Search, details, lyrics, cover/audio resolution, QR login, and render workers now use this loopback service; `music.ncmBaseUrl` is legacy-only when `music.embedded=false`.
- Added opt-in public browser self-rendering. With `selfRender.enabled=true`, `selfRender.publicUrl` is required and `selfRender.host:port` is served. The style picker gets a bottom `在自己的浏览器中渲染` link; the public page runs the real Folia browser runtime with that song's lyrics, cover, and audio via an expiring unguessable token link (no QQ/Folia quota), plus play/pause and a seek bar. Tapping the picture reveals a floating settings button; the Lite-style bottom sheet exposes only **样式** (built-in visualizers) and **背景** (深空黑/深海蓝/暮色橘/森夜绿/雾纸白). No other Lite settings are connected.
- New assets: `assets/self-render/index.html`, `style.css`, `app.js`; new modules: `src/music/embedded-backend.ts`, `src/self-render/share.ts`, `src/self-render/host.ts`.

## 0.4.20 — 2026-12-24

- Added NetEase VIP recognition: song rows with `fee=1` or `fee=8` (top-level `fee`, or `privilege.fee` as a fallback) are marked VIP; free `fee=0` and album-purchase `fee=4` rows are not. Gold `VIP` badges now sit at the upper-right corner of every VIP cover: the candidate list hero cover, each matching mini track cover, and the selected-song lyric-card cover. Regular songs never get the badge, and VIP state participates in both card cache keys so old cached cards redraw.
- Simplified both cards to a flat, opaque, calmer look: removed the liquid-glass backdrop blurs, translucent layered sheens, optical-disc/jewel-case decorations, animated optical script, and embedded webfont downloads from the card output (system UI fonts are used instead). The candidate renderer also skips the now-unused FFmpeg cover optical analysis.
- Card rendering is much faster: a loopback HTTP server now serves card HTML/resources without Playwright `page.route` interception (the route setup/navigation alone cost ~2.5s), and one warmed page per device pixel ratio is reused under a serial render lock. Measured on this machine: warm candidate-list render dropped from ~5.7s to ~0.8–1.0s; warm selected-song card from ~4.8s to ~0.6s. First render still needs browser warm-up, and the browser still closes after 180s idle or plugin dispose.
- Every actual card render (candidate list, selected lyric card, and Folia preview frame) now sends a temporary `加载中…` line first and always recalls it after rendering, including when rendering fails, before posting the finished card.

## 0.4.19 — 2026-12-24

- Added a `下载` button after `直接播放` on the candidate card. It replaces the card with a new Markdown-only quality picker (`标准 128k` / `较高 192k` / `极高 320k` / `无损`) and includes back navigation. All downloads send the full audio as a file regardless of duration; unavailable lossless is reported with the actual quality returned by the source.
- Direct play no longer falls back to a file. QQ tracks within 5 minutes stay a single voice message; over 5 minutes are split into MP3 voice segments of at most 295 seconds and sent sequentially (e.g. 5:26 becomes 4:55 + 0:31). Both paths remain outside Folia render quota.

## 0.4.18 — 2026-12-24

- Fixed QQ direct-play failures (`Bad Request` / `40093013 上传音频时长超过限制`) for songs longer than QQ's 5-minute voice-message limit. On QQ, tracks over 5 minutes (or with unknown duration) now send the full MP3 as a downloadable file (`file_type=4`) through the adapter's chunked file upload; shorter tracks keep the voice-message path. No Folia quota is charged.

## 0.4.17 — 2026-12-25

- Fixed Diorama (镜台) line-change camera cuts in offline renders. The export page now receives a stable per-song `seed`, so its 3D sequencer keeps one corridor instead of allocating a new far-away corridor on every lyric-state render. Consecutive lines now follow the same continuous SmoothDamp push-in/pan as the desktop player.
- Removed the 160ms boundary clock skip that showed the first frame of the next line already mid-move; each exported frame advances the virtual clock only by its normal 1/fps step. Pipeline cache version bumped to v10 so earlier stiff renders are not reused.

## 0.4.16 — 2026-12-25

- Card rendering speed: selected-song lyric cards and candidate-list cards now share one warm Chromium process instead of cold-launching a browser per card. Each render still uses its own isolated context and local-only router. Static card assets are read/MIME-sniffed once into a bounded in-memory cache. Warm browser closes automatically after 180s idle or on plugin dispose. Measured serial renders on this machine: first cold render ~5.5s, following warm renders ~3.6–4.0s (about 27–35% faster); existing on-disk cards still return instantly.

## 0.4.15 — 2026-12-25

- Eliminated Diorama trial black flash: opening sight-line dolly is now 1.5s (not 3.2s) and is automatically cancelled if the active lyric changes; it can no longer chase a distant next corridor through darkness. Trial lead-in is 2.0s, so dolly→settle→lyric hand-off order is visible and continuous. Real mid-song payload frames verified at 0.02/0.5/1.0/1.4/1.8/2.1/3.0/4.5s: no black gap, lyric remains centered and grows smoothly.
- Word-by-word timing card final layout: each segmented word is centered above its own raw millisecond number directly below it; removed `ms` suffix and removed separate bottom timing line entirely. Translation renders after the timed word grid.
- Pipeline version v9 invalidates earlier cached outputs.

## 0.4.14 — 2026-12-25

- Fixed word timing layout again: removed the forgotten `ms` suffix entirely. The lyric itself is rendered as centered word columns, each with only its raw millisecond number directly underneath that word; translation now comes after the complete timed word grid, not before the numbers. No duplicate word row and no bottom duration line remain.

## 0.4.13 — 2026-12-25

- Fixed 5s trial/custom clip A/V sync: renderer-local frame time starts at0, while FFmpeg audio input now uses a separate `audioStartSec=original song offset` with trimming. Previously video moved to0 while audio was incorrectly taken from song start after the timeline shift.
- Replaced wild opening corridor arc with a pure sight-line dolly-in: camera starts 2.4 units behind the current lyric along the actual camera→text vector with tiny lateral offset, zero artificial perpendicular/bank. Mid-song real lyric frames stay visible and centered while progressively growing, instead of passing through empty corridor.
- Word timing card now shows each word column with only its raw millisecond number centered underneath; removed repeated word row, bottom `ms` suffix line, and fixed wrapping/shrink so normal segmented lines stay on one line with visible spaces. Pipeline v8 invalidates previous outputs.

## 0.4.12 — 2026-12-25

- Word-by-word card layout cleanup: the original lyric line itself now receives the upstream segmentation spaces; removed the duplicate word-column block that stacked words and milliseconds vertically. Only one very small single-line sequence of real `xx ms` durations appears beneath each segmented lyric row.
- Cleared runtime reusable caches (old full-song RenderKey cache, cards, previews, covers, theme cache, temp) in the live data directory; delivered artifacts, task state and auth data were preserved.

## 0.4.11 — 2026-12-25

- Card redesign: removed cover-pixel-derived `musicTheme` coloring and all optical-disc/sheen/frame assets. The lyric card now uses the fixed plugin/cloud palette only and draws one large full square cover image (object-fit cover).
- Real word-by-word lyrics: NetEase lyrics now read `/lyric/new` (falls back to `/lyric`), parse `yrc` word start/duration milliseconds, align translations, and mark `isWordByWord=true`. Chinese/English text is segmented with upstream-style Intl.Segmenter and displays each word's actual millisecond duration; LRC-only songs stay line-timed.
- Fixed mid-song Diorama trial/range: clip lyrics are shifted to a zero-based local timeline and synthetic interlude dots are removed before configure. The first frame now starts on the selected upcoming lyric with a real push-in toward it, rather than allocating intro line 0 and flying across the whole song.
- Pipeline cache version bumped to v7 so old non-YRC/non-cover-only output is not reused.

## 0.4.10 — 2026-12-25

- Diorama offline opening flight: the desktop gets its cinematic push-in from an outgoing corridor on song switch, while every offline render starts with no previous corridor and skipped that flight. After warm-up the worker now arms an export-only opening flight; CameraRig starts farther back on the incoming corridor and runs the upstream 3.2s eased arc/bank/look sweep into the live first-line pose. Real frame samples at 0.02s, 0.5s, 1.2s, 2s and 3s confirm progressive zoom/reframing before settling.
- Cappella emoji wiggle was a CSS keyframe animation on wall-clock time, independent of the patched virtual performance/rAF clock. Export renderFrame now pauses CSSAnimation instances and sets their currentTime from the virtual song clock, so the emoji wiggle/glow-pan plays at desktop speed rather than screenshot latency.

## 0.4.9 — 2026-12-24

- Word-by-word lyric cards now show the upstream Folia word segmentation on each timed line: saved `wordSegments` / baked `autoWordSegments` are honored, otherwise `Intl.Segmenter` word granularity splits Chinese into words and English into words (tokens displayed with spacing). Each word-like token is mapped to its real timed `line.words` overlap and shows its duration in milliseconds underneath. Line-timed lyrics (`isWordByWord=false`) never show this section.

## 0.4.8 — 2026-12-24

- Removed the fake parenthesized harmony text from the sample subtitle. Rebuilt vendor export now mounts upstream `VisualizerHarmonyOverlay` beside the visualizer and feeds it structured `lines.backgroundVocals` with the same `currentTime` MotionValue; the real harmony lyric axis renders at the top with its own timing glow and harmony translation.
- Re-rendered all19 builtin sample PNGs and all4 mod samples (old mod cache deleted, sample version bumped); tuned Machi settle to avoid its empty-main-text race. Main translation bottom now remains purely translation.

## 0.4.7 — 2026-12-24

- Selected-song lyric card now shows per-line start/end timestamps around the lyric (`mm:ss.xx`), and a second translation line under the main lyric whenever the timed lyric has a translation. Cloud `wordColors` also color translation keywords.
- Real cover artwork is now downloaded and passed to Folia export as a validated image data URL. Rebuilt vendor `modExportPage` forwards `coverUrl` into visualizer props; Monet/Pendolo/Cappella cover modes actually receive it. Test render with/without cover produced different PNG hashes. Every render path (full, free lyric-change trial and custom timeline) uses the same worker and cover payload.

## 0.4.6 — 2026-12-24

- Lyric record card keyword coloring: cloud theme lookup now happens before the selected-song glass card is rendered. Only a real cloud hit with `theme.keywordColoring=true` applies that branch's `wordColors` to matching lyric ranges. Card cache key includes the color list; no-hit/disabled cards remain plain. Text and CSS colors are escaped/validated. Also changed the card cassette sourceTag from `netease` to neutral `本地音乐`.

## 0.4.5 — 2026-12-24

- Replaced GIF previews with one static rich example PNG per style. All19 builtin sample frames are bundled under `assets/previews/*.png` (960×540); all4 mods were deleted from old GIF cache and rendered once into digest-keyed `artifacts/previews/modules/*.png`. Mod startup reads cached sample thereafter; real song lyrics are never used for preview again.
- Sample text is fixed and self-written: main lyric `夜色落在窗台 晚风轻轻唱`, English translation, visible `♪（和声）让星光为我引路` line, plus structured `translation` and `backgroundVocals` fields. Nebbia retains dedicated pale fog backdrop.

## 0.4.4 — 2026-12-24

- Animated previews re-rendered in full from t=0 through4s (200 frames, 50fps, exact20ms frame spacing) for all19 builtin styles and all4 local mod styles. Mod cache names include a new versioned digest, old GIF caches were deleted and rebuilt.
- Fixed `JOB_MISSING_THEME_SNAPSHOT` for full/free-trial renders started from animated mod preview cards: theme lookup now always runs even though the confirmation panel shows a cached GIF.
- Nebbia uses its own readable pale fog-gradient backdrop (not the near-black theme fallback) in previews and actual renders; local mod styles continue to force the theme backdrop.
- Preview panel has no table header: one `请选择操作` prompt followed directly by `试渲染`, `全曲`, `自定义`, `返回上一步` buttons.

## 0.4.2 — 2026-12-24

- Real animated style previews: 19 bundled GIFs in `assets/previews/` are rendered from the actual Folia runtime with 18 frames per 3s loop across two lyric changes. Selecting a builtin now shows its bundled animation (no per-startup render). Local mod styles render once per client digest at startup and persist in `artifacts/previews/mods`; same digest is loaded from disk, changed digest renders again. Preview panel now carries the animated GIF.
- Mod styles and Nebbia always use the theme background even when global background is transparent.
- Free trial now picks a lyric-change window (lead-in + boundary + progression) instead of the beginning; audio, spectrum, video and trim all share the chosen song-time offset.
- Preview action table headers/buttons: `请选择操作 | 试渲染 | 全曲 | 自定义 | 返回上一步`. `自定义` fills editable `smrange <flowId> <version> 00:00-00:60`; user replaces the range before sending. Parsed ranges are bounds-checked, charged as a normal generation, clipped audio/video exactly, and bypass full-song cache.

## 0.4.1 — 2026-12-24

- Diorama line-change fly-through: at a new active lyric line, the export capture now pre-rolls 160 ms of virtual camera follow time toward the new shot before exposing the boundary frame. This removes the old hard reframe and lets camera position/velocity carry continuously into the next line.
- Release verified with live Koishi database migration and persisted post-migration job.

## 0.4.0 — 2026-12-24

- Storage migration: runtime state now persists through the required Koishi `ctx.database` service (`sharemusic_folia_state` model). The synchronous scheduler uses an in-memory working copy; every transaction is coalesced into a JSON snapshot upsert. First startup without a Koishi row imports the legacy plugin SQLite database once; dispose flushes pending writes. Unit reload test + real Koishi App lifecycle pass with injected database. Repository remains private pending final camera transition/release review.

## 0.3.19 — 2026-12-24

- Release cleanup: replaced remaining user-visible provider branding in config schema, `/smadmin` descriptions/replies, render failure notices, and auth warnings with neutral “本机音乐服务” wording. Technical compatibility identifiers/aliases remain internal only. Repository still private pending database migration and release review.

## 0.3.18 — 2026-12-24

- Release cleanup (in progress): removed bundled QQ/Kugou Meting integration, its external gateway/fallback code, obsolete provider-option tests; only the self-hosted `music.ncmBaseUrl` input and Folia cloud theme remain. Search aliases for removed providers are gone. Card header for local API songs uses the local Folia mark + generic "本地音乐" label; Netease logo asset removed. Repository is still private pending Koishi database migration and release review.

## 0.3.17 — 2026-12-23

- **Offline animation fidelity / reactive video.** Rebuilt vendored Folia export runtime with a virtual animation clock: native rAF stays the scheduler, but `performance.now()` and rAF timestamps advance by exactly song delta per captured frame (plus a deterministic warm-up while lyric time is pinned). Camera SmoothDamp/Three useFrame, framer-motion springs, ghost trails and other wall-clock animation now follow song time instead of screenshot latency. Removed the backward time nudge at lyric boundaries.
- **Real audio reactivity.** New `audio-reactive.ts` decodes the downloaded audio with FFmpeg (mono 44.1kHz float), computes a Blackman-windowed 2048-point STFT at every video frame, applies the live player's 0.6 analyser smoothing and default -100..-30dB byte mapping, derives the same bass/lowMid/mid/vocal/treble boosts and power, and injects the 1024-bin Uint8 spectrum per frame through the rebuilt export page. Real Diorama test: 4604/4605 frames nonzero; particle glow responds to audio and the detached ghost glyph trail is visible (e.g. first glyph after it is sung). Trial video verified: 5.000s, 150 frames at 30fps, H.264+AAC, audio also exactly5s.
- **Free 5-second trial button.** Preview confirm panel now offers `试渲染5秒` (`smtrial <flowId> <version>`). Trial jobs are marked `payload.trialSeconds=5`, bypass daily quota/ledger completely, `charged=0/billing=none`, single-attempt, render only the first five seconds with real audio/spectrum, never use or overwrite the full-song RenderKey cache. Normal full-song billing remains unchanged. Pipeline cache version bumped to v5 so old stiff/inaudible renders are not reused.

## 0.3.16 — 2026-12-23

- Fix `TypeError: Cannot read properties of undefined (reading 'channel')` in qq-crack passive sends. `bot.sendMessage(..., {session})` is passed through Koishi's `MessageEncoder`, which requires a real Session with `event.channel/guild` and `.transform()`, not a JSON-shaped plain object. `revivePassiveReply(bot, snapshot)` now rebuilds a real Koishi `Session` bound to the live bot, overlays persisted `messageId/timestamp/qq/seq`, and the caller persists the carrier's final seq.
- Validated against the installed qq-crack `QQMessageEncoder` with a stubbed QQ transport: outgoing request is `{ msg_id: 'INCOMING_MSG_ID', msg_seq: 2 }` (passive), encoder returns the sent message id, and carrier.seq advances 1→2 without touching the active path.
- Existing `job_mxzk0dvw_be618c4469bf` already has a fresh passive snapshot from the user's `/进度`; no rerender/extra charge, retry after restart uses seq=2 onward.

## 0.3.15 — 2026-12-23

- **QQ asynchronous replies are now passive (`msg_id` + `msg_seq`), never proactive `bot.sendMessage(channelId, …)`.** At confirmation, store a serializable snapshot of the qq-crack inbound session (`messageId`, timestamp, channel/user IDs, raw QQ event type) in the job payload; confirmation reserves `msg_seq=1`, and video/file/fallback/terminal notices continue at 2+ with the updated sequence persisted after every adapter attempt.
- Passive-reply transport is applied to actual video delivery, explicit-file fallback, quota-recovery transcodes, missing/truncated artifact notices and render terminal-failure notices. No fallback to proactive sending when the 60-minute QQ window expires; the ready artifact is kept.
- Old/expired ready jobs: an inbound QQ message in the same scope caches a fresh passive context; sending `/进度` (in the bot group) explicitly renews it, attaches it to ready jobs, and immediately retries delivery. This repairs the existing `job_mxzk0dvw_be618c4469bf` without rerendering or charging again.
- Tests: passive snapshot capture/serialization/window validation, reserved seq progression, store payload update, confirm payload persistence.

## 0.3.14 — 2026-12-23

- Style picker is now a **4-column grid** and lists **every built-in + enabled mod style on one Markdown card**. Removed all pagination rows/buttons and the 20-style page cap. Old `smstyle` clicks only get a “pagination removed, use latest card” notice and cannot change/recall the current flow.
- Picker button captions are Chinese-only: built-ins keep just 调谐/商籁/凝彩/绘光/花火/町景/雾笺/隐喻/流光/心象/云阶/浮名/倾诉/回环/莫奈/时计/群唱/镜台/静止; mods drop their ` · english-id` suffix and trailing bilingual English name (e.g. `星潮·银河 Stardrift` → `星潮·银河`, `活字印刷 · press` → `活字印刷`). Underlying style modes/commands are unchanged.

## 0.3.13 — 2026-12-23

- Card footer author text simplified from `by maimai` to **`maimai`**; QQ avatar and `AUTHOR` label retained. Both original card samples regenerated.

## 0.3.12 — 2026-12-23

- QQ delivery quota recovery: recognize nested adapter error `40093003 群文件超过上限`. A generated MP4 above the 30MB video soft limit is normally sent as a group file card; when that quota rejects it, `deliverMedia` now transcodes from the existing artifact to a size budgeted below 30MB (extra headroom, 720p24 profile chosen when needed), verifies real output bytes, and sends the result as a real `h('video')` (`file_type=2`) message. No re-render or extra charge.
- On successful fallback, write the smaller rendition back to the RenderKey cache for future hits and delete the job temp; transcoded intermediates are cleaned. Unrelated send errors still propagate untouched, and >200MB hard-limit transcodes keep their original budget.
- Live recovery for `job_mxz42a68_81892315cb75`: original 38,023,062-byte Lumiere artifact transcoded in 33s to 24,071,639 bytes (1280×720, 24fps, unchanged 164.833s duration, H.264/AAC), atomically replaced job + cache copies, ready for video-message delivery after restart.
- Tests: nested error recognition, automatic transcode-and-video-resend after quota rejection, unrelated-error non-fallback, and <30MB budget headroom.

## 0.3.11 — 2026-12-23

- **Render failures are now sent to the originating QQ group/channel** with song, style, plain-language cause, refund status and short task id. Added `JobScheduler.onFailed`, invoked only when a failure is terminal (non-retryable or retries exhausted), never for requeued attempts or jobs that later succeed. Failed-send notices remain pending and are retried on the delivery timer, deduplicated by job id/in-flight guard.
- Failure wording covers expired Netease admin cookie/trial-only 43.5s clip, render timeout, worker crash, FFmpeg process failures, disk/permissions/network errors, Folia browser/runtime failures and an explicit generic fallback; URLs are stripped of query strings and common credentials redacted.
- Unit coverage: scheduler terminal callback once vs retry-success silence; failure text mapping/refund wording/redaction (3 new cases).

## 0.3.10 — 2026-12-23

- Candidate-list card template cleanup: removed every circled legacy `#听` command hint — header search pill keeps only the keyword, featured song keeps only its duration (no `▶ #听1`), “更多曲目” keeps only `共 N 首`, and each secondary card keeps only its duration (no `#听2/#听3/...` badges). Cover numbers 01…, lyrics, titles, artists, durations, authors/icons and pagination decoration remain.
- Delivery terminal handling: if a `ready` job's artifact file is missing (or disappears during probe/upload), stop the 15s retry loop permanently, mark `failed`, refund one reserved generation exactly once if still settled, notify the channel, and leave other recoverable send errors retrying as before.
- Mod compatibility: accept current `folium: 2` visualizer-client manifests used by the official mod market (e.g. `visualizer-prompt` 1.0.12): HTTPS `repository`/`bugs`, optional `contexts`, and preserve `folium:2` in the exported Folia `ModRuntimeInfo` descriptor so its client gets the Folium 2 API. Main-process source mods remain unsupported. Validated against the real installed `visualizer-prompt` mod.
- Markdown pickers are clean: candidate, style-grid and preview-confirmation panels now contain only a short title (where applicable) and actionable buttons. Removed default/long hint paragraphs, explanatory confirmation copy, theme/random-frame telemetry and candidate source/usage prose. Candidate keeps its original image above the 序号/渲染/播放 table; style keeps the 3-column grid; preview keeps compact title/meta plus 确认/返回 buttons.

## 0.3.9 — 2026-12-23

- Style picker is now an automatic 3-column grid of style-name buttons. Removed the row-number column and builtin/mod source column entirely; mod visualizers are still appended but shown only by name. Pagination is a `[上一页 | 第x/y页 | 下一页]` row; back is a `↩ 返回上一步` button row.
- Corrected split target: the original ShareMusic liquid-glass selected-song lyric card is sent first as a standalone plain image message with no buttons/state. The style grid and preview confirmation panel are separate Markdown messages tracked for recall; choosing a style/back dismisses only those panels and leaves the lyric card. The Folia single-frame preview remains part of the preview Markdown panel (0.3.7 had split the preview frame instead; that was not what the user meant).

## 0.3.8 — 2026-12-23

- Card footer branding now uses the official product icons: upstream Folia `public/icon.svg` (black rounded square with white block F) beside MUSIC PLUGIN, and official Koishi purple circular logo (`@koishijs/plugin-console/dist/logo.png`) beside POWERED BY Koishi. Both are bundled locally in `assets/sharemusic-card/resources/image/common/`; candidate list and selected-song samples regenerated.

## 0.3.7 — 2026-12-23

- **Speed:** default `render.background='transparent'` now means no outer Folia theme background/geometric backdrop is drawn; only the style’s own layers remain. Since MP4 has no alpha, transparent pixels are composited over opaque black in Chromium (`opaqueBackdrop`), avoiding washed-out gray yuv output. `background:'theme'` restores the old backdrop.
- **Speed:** vendored export runtime pins global lyric antialias to `off` (was `auto`); includes reproducible `scripts/patch-runtime-performance.mjs`. Tilt 1280×720 theme→no-background: SwiftShader ~1199→75 ms/frame, Intel hardware ~241→138 ms/frame. Lumiere no-bg + AA-off steady frame ~231–355ms; its cloud preview took ~8.9–9.7s including warmup. Render cache version bumped.
- **UX:** rendered Folia lyric preview is now sent as its own standalone image message with no buttons. The Markdown confirmation/back interface is a separate tracked message and is the only one recalled by back/reselect; the lyric image stays in chat history.
- **Branding:** both original card templates (candidate list and selected-song record) now show an AUTHOR group: QQ avatar `2237886846` + `by maimai`, using locally served `image/common/author-maimai.png` (downloaded from QQ qlogo). Samples regenerated.

## 0.3.6 — 2026-12-23

- Fix “blank” Lumiere/Sonnet/Pixi previews: those stages compile/texture their scene asynchronously over real animation frames; the synthetic export clock reached a lyric before the main lyric layer existed, so only background + faint DOM subtitle were captured.
- Add `FoliaBrowserRenderer.settleAt(timeSec, warmupMs)` (default 4500ms real-time render loop at the exact preview timestamp). The single-frame preview now settles before screenshot; full renders settle at t=0 before frame capture, preventing missing opening lyric layers. Bump `RENDER_PIPELINE_VERSION` to invalidate artifacts made without warm-up.
- Verified the affected cloud-theme Lumiere frame (`Approve Please, Genie!`, t=91.131s): before settle ~1.03MB background-only, after settle ~1.115MB with large Japanese lyrics, gold light, star field and frames; actual `FoliaSingleFramePreviewRenderer` output in 10.6s. Sample in `docs/assets/lumiere-preview-fixed.png`.

## 0.3.5 — 2026-12-23

- Compact QQ tables: first screen is now `序号 | 渲染 | 播放` with `渲染视频` and `直接播放` as separate column buttons (still numbers only for candidates; original list card stays above).
- Style table removes the redundant `操作` column and all `选它` buttons; each style name itself is the `qqbot-cmd-input` button. Back row becomes `↩ | 返回 | 返回上一步`; pagination controls sit in the style column.

## 0.3.4 — 2026-12-23

- Fix VIP login being treated as anonymous: the self-hosted API returns concatenated `Set-Cookie` strings. Normalize them to unique `name=value` pairs (drop `Max-Age`, `Expires`, `Path`, etc.) before saving/sending; migrate an existing malformed `auth/netease.json` on load. Verified logged-in account shows non-anonymous VIP and `/song/url/v1` returns the full 164.8s track instead of the 43.546s trial.
- Reject Netease `freeTrialInfo` or returned `time` shorter than song duration with typed `TrialOnlyError`; direct play and render now refuse audition clips and show the real full/about-43s lengths instead of silently sending/encoding 43s.
- Render worker checks actual probed audio duration against the song's full duration before spending frames; anonymous Netease-via-Meting fallback is now off by default because it may return a trial clip.
- Ready artifacts are ffprobe-validated before delivery. A previously rendered 43s trial is invalidated, refunded exactly once, removed from render cache, and not delivered; RENDER_PIPELINE_VERSION bump prevents reuse of old trial artifacts.

## 0.3.3 — 2026-12-23

- Fix actual QQ delivery blocker on Windows: adapter-qq-crack saw the local `d:\\…\\job.mp4` source as local, then Cordis HTTP tried `fetch("d:\\…")` and failed before contacting QQ. Delivery now inlines the local bytes as a `data:video/mp4;base64,...` source (or `application/octet-stream` for file fallback) so the adapter uses its Buffer/chunked-upload branch directly. Video elements carry an explicit `.mp4` filename.
- Applies to normal video plans, transcoded files and video→file fallback. No renderer, quota or job state changes; the existing `ready` job can be retried after restart.

## 0.3.2 — 2026-12-23

- Diagnose blank `成片交付失败` logs: Koishi wraps adapter failures in `AggregateError` with empty `.message`. Delivery logs now include flattened nested error names/messages/codes/HTTP statuses with token/query redaction.
- Add best-effort `file_type=4` MP4 fallback when a `file_type=2` video send raises an adapter error; normal delivery remains video. Empty adapter receipts are no longer marked delivered.

## 0.3.1 — 2026-12-23

- Fix `/smadmin` authorization for Koishi database-managed administrators: accept `user.authority >= limits.adminAuthority` (default 5) as well as root `owner` IDs. Reads both `session.user.authority` and flat `session.authority`.
- Denial text now shows the required and current authority; `limits.ownerBypass` recognition uses the same admin rule. Group-chat QR login remains enabled without requiring DM permission.

## 0.3.0 — 2026-12-23

- Switch default `music.ncmBaseUrl` to the self-hosted NeteaseCloudMusicApi at `http://localhost:3000`.
- Add owner-only `/smadmin login` (alias action `qr`) usable in group chats: sends the API's real QR PNG to the current session, polls scan/confirmation status, stores the cookie in `<dataDir>/auth/netease.json` without echoing it, and cancels stale polling. `/smadmin status`, `/smadmin logout` added.
- Netease main-process requests and isolated render workers dynamically use the saved cookie; it is scoped strictly to the configured Netease API origin and never sent to QQ/Kugou Meting or audio CDNs.
- Add optional Netease-via-Meting audio fallback when the primary API's stream lookup has a transient transport error, plus unit tests for fallback, cookie scoping, QR states 801/802/803/800, persistence and logout.

## 0.2.1 — 2026-12-23

- Diagnose `fetch failed` on both anonymous music upstreams as intermittent connection/TLS timeouts rather than renderer or card failures.
- Add idempotent GET retry with exponential backoff for network/timeout errors (`music.maxRetries`, default 1; `music.retryDelayMs`, default 600ms), shared by search, song preparation, previews and render workers. Abort signals interrupt retry backoff.
- Network errors now include the underlying undici/Node cause code (for example `UND_ERR_CONNECT_TIMEOUT`) and strip query strings from logged/error URLs. User-facing search failures use the same friendly music error map as song preparation instead of dumping raw technical text.
- Render-worker transient classification recognizes the new cause code, so a flaky stream lookup can use the existing durable job retry/refund path.

## 0.2.0 — 2026-12-23

- Refresh the vendored Folia runtime from the current `folia-major` source and connect **all 19 registered builtin lyric styles**, including `tune`, in Folia's original order; all installed mod visualizers are appended to the same catalog and accessible through pages of 20.
- Rebuild the first 点歌 screen as the original ShareMusic multi-candidate `music/index.html` card (up to 10 candidates with covers/title/artist/duration) above a compact Markdown table containing only row numbers and `渲染视频` / `直接播放` actions; song names no longer appear in the table.
- Add `smback` (`返回上一步`): preview → remembered style page, style page → original candidate list. Cards are reissued with a fresh version; old options/confirmation/back buttons fail CAS; no quota is charged.
- Add `smstyle` pagination for mod-heavy catalogs; back from preview remembers the page of the selected style.
- Candidate list renderer uses original template/CSS/assets, original backgrounds and cover optical analysis, supports up to 10 candidates and accepts search metadata via object input.

## 0.1.1 — 2026-12-23

- Add `render.backend: 'webgpu' | 'software'` (default `webgpu`), enabling Chromium hardware GPU/WebGPU flags with SwiftShader fallback; workers/previews pass it through and diagnostics expose WebGPU/WebGL adapters.
- Real benchmark on the Intel UHD development host: `tilt` ~2.7× and `classic` ~4.3× faster per same-line 720p frame than forced SwiftShader; `sonnet` only ~1.3× and more variable. Folia built-in stages remain WebGL2; actual gain is hardware rasterization.
- Include backend in `RenderKey` so GPU/software artifacts are not mixed. Pure CPU-only hosts still fall back to SwiftShader and receive no WebGPU speedup.

## 0.1.0 — 2026-12-23

- Initial private implementation.
- Anonymous third-party music search/streams/lyrics (Netease + QQ/Kugou Meting), no login code.
- Real Folia 0.8.3 offline browser renderer driven by Playwright/Edge with software GL; builtin and local mod visualizers.
- Original ShareMusic liquid-glass selected-song PNG card embedded inline in QQ Markdown.
- Raw Folia single-frame preview at a random timed lyric line; instrumental songs rejected before preview.
- Cloud theme + wordColors keyword coloring with Folia default fallback.
- SQLite WAL selection flow, quota ledger, durable render jobs/leases and configurable concurrency.
- QQ official media limit policy: video ≤30 MB; explicit `.mp4` file 30–200 MB; FFmpeg transcode fallback above 200 MB.
- Manual `/进度`/`/smprogress` percent query, no periodic progress spam.
