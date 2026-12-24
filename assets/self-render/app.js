/* Browser-only Folia renderer and the trimmed Lite-style floating control panel. */
(() => {
  'use strict'
  const token = window.__SHAREMUSIC_TOKEN__
  const base = window.__SHAREMUSIC_BASE__ || ''
  const apiBase = `${base}/api/self-render/${token}`
  const $ = (id) => document.getElementById(id)
  const gate = $('sr-gate'), gateTitle = $('sr-gate-title'), gateSub = $('sr-gate-sub'), fab = $('sr-fab')
  const panel = $('sr-panel'), stylesEl = $('sr-styles'), bgsEl = $('sr-backgrounds'), statusEl = $('sr-status')
  const audio = new Audio(`${apiBase}/audio`)
  audio.preload = 'auto'
  audio.hidden = true
  audio.id = 'sr-audio'
  document.body.appendChild(audio)
  let data = null, runtime = null, currentStyle = '', currentBg = 'obsidian'
  let applying = false, pendingApply = null, lastDrawn = -1, drawing = false, ready = false, started = false

  const backgroundThemes = {
    obsidian: { name: '深空黑', color: '#09090b', primary: '#f4f4f5', accent: '#f4f4f5', secondary: '#71717a', font: 'sans', swatch: '#17181d' },
    ocean: { name: '深海蓝', color: '#061522', primary: '#eaf7ff', accent: '#67d2ff', secondary: '#7aa6bf', font: 'sans', swatch: '#135a88' },
    sunset: { name: '暮色橘', color: '#1b0e19', primary: '#fff2e8', accent: '#ffb56f', secondary: '#c99ca3', font: 'sans', swatch: '#c56c3c' },
    forest: { name: '森夜绿', color: '#0b1713', primary: '#effff6', accent: '#82e6b5', secondary: '#78aa94', font: 'sans', swatch: '#39765d' },
    paper: { name: '雾纸白', color: '#f5f1e8', primary: '#20242b', accent: '#a34d25', secondary: '#596270', font: 'serif', swatch: '#e8dfcc' },
  }

  function setStatus(text, isError) {
    statusEl.textContent = text || ''
    statusEl.classList.toggle('is-error', Boolean(isError))
  }
  function fmt(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
    const s = Math.floor(seconds)
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }
  function ticker() {
    $('sr-time').textContent = `${fmt(audio.currentTime)} / ${fmt(Number.isFinite(audio.duration) ? audio.duration : data?.song?.durationMs / 1000)}`
    const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : data?.song?.durationMs / 1000 || 0
    $('sr-progress-fill').style.width = `${Math.max(0, Math.min(100, audio.currentTime / total * 100 || 0))}%`
  }
  function themeFor(key) {
    const b = backgroundThemes[key] || backgroundThemes.obsidian
    const baseTheme = data?.theme || {}
    return { ...baseTheme, name: b.name, backgroundColor: b.color, primaryColor: b.primary, accentColor: b.accent, secondaryColor: b.secondary, fontStyle: b.font }
  }
  async function frameAtCurrentTime() {
    if (!runtime || !ready || drawing) return
    drawing = true
    try { await runtime.renderFrame(Math.max(0, audio.currentTime || 0)); lastDrawn = audio.currentTime || 0 } catch (error) { showError(error) } finally { drawing = false }
  }
  function showError(error) {
    const message = error instanceof Error ? error.message : String(error)
    setStatus(`渲染出错：${message}`, true)
    gateSub.textContent = message
  }
  async function applyVisual(style, background) {
    if (!runtime || !data) return
    currentStyle = style || currentStyle
    currentBg = background || currentBg
    for (const button of stylesEl.querySelectorAll('.sr-style')) button.setAttribute('aria-checked', String(button.dataset.mode === currentStyle))
    for (const button of bgsEl.querySelectorAll('.sr-bg')) button.setAttribute('aria-checked', String(button.dataset.bg === currentBg))
    if (applying) { pendingApply = { style: currentStyle, background: currentBg }; return }
    applying = true
    setStatus('正在切换模板…')
    try {
      const cfg = JSON.parse(JSON.stringify(data.config))
      cfg.visualizerMode = currentStyle
      cfg.theme = themeFor(currentBg)
      cfg.backgroundMode = 'theme'
      cfg.transparent = false
      await runtime.configure(cfg)
      await runtime.renderFrame(Math.max(0, audio.currentTime || 0))
      lastDrawn = audio.currentTime || 0
      setStatus('')
      audio.dispatchEvent(new Event('timeupdate'))
    } catch (error) { showError(error) } finally {
      applying = false
      if (pendingApply) {
        const next = pendingApply
        pendingApply = null
        await applyVisual(next.style, next.background)
      }
    }
  }
  function buildPanel() {
    stylesEl.textContent = ''
    data.styles.forEach((style, index) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'sr-style'
      button.role = 'radio'
      button.dataset.mode = style.mode
      button.title = style.label
      button.textContent = style.label.replace(/\s+[A-Za-z][A-Za-z ]+$/, '') || style.label
      button.setAttribute('role', 'radio')
      button.setAttribute('aria-checked', String(index === 0))
      button.addEventListener('click', () => { void applyVisual(style.mode, currentBg) })
      stylesEl.appendChild(button)
    })
    bgsEl.textContent = ''
    Object.entries(backgroundThemes).forEach(([key, bg]) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'sr-bg'
      button.dataset.bg = key
      button.setAttribute('role', 'radio')
      button.setAttribute('aria-checked', String(key === 'obsidian'))
      const dot = document.createElement('i')
      dot.style.background = bg.swatch
      const label = document.createElement('span')
      label.textContent = bg.name
      button.append(dot, label)
      button.addEventListener('click', () => { void applyVisual(currentStyle, key) })
      bgsEl.appendChild(button)
    })
  }
  function bindUi() {
    document.addEventListener('pointerdown', (event) => {
      if (!ready) return
      if (event.target.closest('#sr-panel, #sr-fab, #sr-gate, #sr-topbar, #sr-progress')) return
      if (document.body.classList.contains('sr-panel-open')) return
      document.body.classList.toggle('sr-ui-visible')
    }, true)
    fab.addEventListener('click', () => {
      document.body.classList.add('sr-panel-open')
      panel.hidden = false
    })
    $('sr-close').addEventListener('click', () => {
      panel.hidden = true
      document.body.classList.remove('sr-panel-open')
      document.body.classList.add('sr-ui-visible')
    })
    const togglePlay = async () => {
      try {
        if (audio.paused) await audio.play()
        else audio.pause()
      } catch (error) { showError(error) }
    }
    $('sr-play').addEventListener('click', togglePlay)
    audio.addEventListener('play', () => { $('sr-play').textContent = 'Ⅱ' })
    audio.addEventListener('pause', () => { $('sr-play').textContent = '▶' })
    audio.addEventListener('timeupdate', ticker)
    audio.addEventListener('loadedmetadata', ticker)
    audio.addEventListener('error', () => { gateSub.textContent = '音频暂时无法播放，请稍后刷新或回 QQ 重新点歌。' })
    gate.addEventListener('click', async () => {
      if (!ready) return
      started = true
      gate.classList.add('is-hidden')
      try { await audio.play() } catch (error) { showError(error) }
    })
    gate.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') gate.click() })
  }
  async function waitForRuntime() {
    for (let i = 0; i < 600; i += 1) {
      if (window.__foliaModExport) return window.__foliaModExport
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error('Folia 浏览器模板未加载')
  }
  async function boot() {
    bindUi()
    const response = await fetch(apiBase, { cache: 'no-store' })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(payload.message || payload.error || `HTTP ${response.status}`)
    data = payload
    $('sr-title').textContent = data.song.title || '未知歌曲'
    $('sr-artist').textContent = data.song.artist || ''
    document.title = `${data.song.title || 'Folia'} · ShareMusic 自助渲染`
    buildPanel()
    runtime = await waitForRuntime()
    currentStyle = data.styles[0]?.mode || data.config.visualizerMode || 'tune'
    const cfg = JSON.parse(JSON.stringify(data.config))
    cfg.visualizerMode = currentStyle
    cfg.theme = themeFor(currentBg)
    await runtime.configure(cfg)
    await runtime.renderFrame(0)
    ready = true
    gateTitle.textContent = `▶ 点击播放 · ${data.song.title || ''}`
    gateSub.textContent = '声音和画面都在你的浏览器里处理。点画面可显示悬浮设置按钮。'
    ticker()
    setInterval(() => {
      ticker()
      if (!ready || drawing || applying || audio.paused) return
      if (Math.abs(audio.currentTime - lastDrawn) >= 0.016) void frameAtCurrentTime()
    }, 33)
  }
  boot().catch(showError)
})()
