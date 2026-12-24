/*
 * Browser-side playback/spectrum bridge for the unmodified Folia-Lite web build.
 * The Lite UI still talks to window.FoliaNative (provided by the upstream shim.js);
 * this file backs its state with a real HTMLAudioElement and feeds the original
 * __foliaSpectrum signal channel from a WebAudio AnalyserNode.
 */
(() => {
  'use strict'
  const token = window.__SHAREMUSIC_TOKEN__
  const base = window.__SHAREMUSIC_BASE__ || ''
  const apiBase = `${base}/api/self-render/${token}`
  const snap = window.__LITE_INIT
  const native = window.FoliaNative
  if (!snap || !native) return
  const audio = new Audio(`${apiBase}/audio`)
  audio.preload = 'metadata'
  audio.hidden = true
  audio.id = 'sr-audio'
  document.documentElement.appendChild(audio)

  let context = null
  let analyser = null
  let frequencies = null
  let spectrumFrame = 0

  function readState() {
    try { return JSON.parse(snap.state) } catch { return {} }
  }
  function syncState() {
    const state = readState()
    const duration = Number(state.track?.duration) || 0
    state.playing = !audio.paused && !audio.ended
    state.buffering = audio.readyState < 2
    state.position = Math.round(audio.currentTime * 1000)
    state.speed = 1
    if (duration > 0) state.track.duration = duration
    state.lyricStatus = '网易云音乐'
    state.lyricRev = Number(snap.lyricRev || 2)
    snap.state = JSON.stringify(state)
    return state
  }
  function rememberSetting(method, args) {
    if (method === 'setFrameRate') { const s = readState(); s.frameRate = args[0]; snap.state = JSON.stringify(s) }
  }
  function ensureAudioGraph() {
    if (context) { if (context.state === 'suspended') void context.resume(); return }
    const AudioCtor = window.AudioContext || window.webkitAudioContext
    if (!AudioCtor) return
    try {
      context = new AudioCtor()
      const source = context.createMediaElementSource(audio)
      analyser = context.createAnalyser()
      analyser.fftSize = 2048
      analyser.smoothingTimeConstant = 0.76
      analyser.minDecibels = -90
      analyser.maxDecibels = -18
      frequencies = new Uint8Array(analyser.frequencyBinCount)
      source.connect(analyser)
      analyser.connect(context.destination)
      if (context.state === 'suspended') void context.resume()
    } catch { /* WebAudio is optional; playback still works directly */ }
  }
  function publishSpectrum() {
    if (!analyser || !frequencies) return
    analyser.getByteFrequencyData(frequencies)
    const sampleRate = context.sampleRate || 48000
    const binHz = sampleRate / analyser.fftSize
    const energy = (minHz, maxHz) => {
      const from = Math.max(0, Math.floor(minHz / binHz))
      const to = Math.min(frequencies.length - 1, Math.ceil(maxHz / binHz))
      let sum = 0
      for (let i = from; i <= to; i += 1) sum += frequencies[i]
      return to >= from ? sum / (to - from + 1) : 0
    }
    const spectrum = new Array(64)
    for (let index = 0; index < spectrum.length; index += 1) {
      const at = Math.min(frequencies.length - 1, Math.floor(Math.pow(index / spectrum.length, 1.65) * frequencies.length * 0.78))
      spectrum[index] = frequencies[at]
    }
    let power = 0
    for (let i = 0; i < frequencies.length; i += 1) power += frequencies[i] * frequencies[i]
    power = Math.sqrt(power / frequencies.length)
    const payload = {
      scaled: true,
      power,
      bass: energy(20, 150),
      lowMid: energy(150, 400),
      mid: energy(400, 1200),
      vocal: energy(1000, 3500),
      treble: energy(3500, 12000),
      spectrum,
    }
    const sink = window.__foliaSpectrum
    if (typeof sink === 'function') sink(payload)
  }
  function spectrumLoop() {
    if (!audio.paused && analyser) publishSpectrum()
    spectrumFrame = window.setTimeout(spectrumLoop, 33)
  }

  // Keep the original bridge's command hook, but drive audio from the same user gesture.
  const originalControl = typeof native.control === 'function' ? native.control.bind(native) : null
  native.control = function (action, position) {
    ensureAudioGraph()
    try {
      if (action === 'toggle') { if (audio.paused) void audio.play(); else audio.pause() }
      else if (action === 'play') void audio.play()
      else if (action === 'pause') audio.pause()
      else if (action === 'seek') {
        const seconds = Math.max(0, Number(position) / 1000)
        if (Number.isFinite(seconds)) audio.currentTime = Math.min(seconds, Number.isFinite(audio.duration) ? audio.duration : seconds)
      } else if (action === 'next' || action === 'prev') audio.currentTime = 0
    } catch { /* the original UI remains usable */ }
    syncState()
    try { originalControl?.(action, position) } catch { /* optional native echo */ }
  }
  const originalSetPref = typeof native.setPref === 'function' ? native.setPref.bind(native) : null
  native.setPref = function (key, value) {
    rememberSetting('setPref', [key, value])
    try { return originalSetPref?.(key, value) } catch { /* ignore */ }
  }
  const originalFrameRate = typeof native.setFrameRate === 'function' ? native.setFrameRate.bind(native) : null
  native.setFrameRate = function (value) {
    rememberSetting('setFrameRate', [value])
    try { return originalFrameRate?.(value) } catch { /* ignore */ }
  }
  native.setSpectrum = function () { return undefined }
  native.setSpectrumSettings = function (json) {
    try {
      const current = JSON.parse(snap.spectrum || '{}')
      Object.assign(current, JSON.parse(json), { updatedAt: Date.now() })
      snap.spectrum = JSON.stringify(current)
    } catch { /* ignore */ }
    return snap.spectrum
  }

  audio.addEventListener('play', syncState)
  audio.addEventListener('pause', syncState)
  audio.addEventListener('timeupdate', syncState)
  audio.addEventListener('seeked', syncState)
  audio.addEventListener('ended', syncState)
  audio.addEventListener('loadedmetadata', syncState)
  audio.addEventListener('error', () => {
    const state = readState()
    state.buffering = true
    state.playbackError = 'audio-unavailable'
    snap.state = JSON.stringify(state)
  })

  // The Lite theme cache is the native DualTheme envelope with wordColors. Applying it
  // here lights up the original keyword highlight machinery without changing the UI code.
  try {
    if (snap.themeCache) window.localStorage.setItem('folia_lite_active_theme_v1', snap.themeCache)
  } catch { /* storage may be unavailable */ }

  syncState()
  window.setInterval(syncState, 100)
  window.setTimeout(spectrumLoop, 200)

  // Keep the real Lite UI and its real controls, but expose only the two requested areas:
  // lyric/animation settings and background settings. Everything else stays hidden.
  const hide = element => { if (element && element.getAttribute('data-sr-hidden') !== '1') { element.setAttribute('data-sr-hidden', '1'); element.style.setProperty('display', 'none', 'important') } }
  const pruneStyle = document.createElement('style')
  pruneStyle.textContent = '[data-sr-hidden]{display:none!important}'
  ;(document.head || document.documentElement).appendChild(pruneStyle)
  function pruneLiteChrome() {
    const panel = document.querySelector('.lite-panel')
    if (!panel) return
    const buttons = [...panel.querySelectorAll('button')]
    const settingsTab = buttons.find(button => (button.textContent || '').trim() === '设置')
    if (panel.classList.contains('lite-panel--open') && settingsTab && !panel.classList.contains('lite-panel--settings')) settingsTab.click()
    // Other original tab pages (cover, AI, lyrics, queue, mods manager, about) are not wired here.
    for (const button of buttons) {
      const text = (button.textContent || '').trim()
      if (['封面', 'AI', '歌词', '队列', '模组', '关于'].includes(text)) hide(button)
    }
    // Only hide the two top chrome buttons. The bottom playback bar also carries
    // lite-chrome-item styling and must stay visible and clickable.
    for (const element of document.querySelectorAll('button[aria-label="返回"],button[aria-label="HUD 投影"],.lite-hud-toggle')) hide(element)
    for (const element of panel.querySelectorAll('.lite-settings-top')) hide(element)
    for (const element of panel.querySelectorAll('.lite-settings-col--settings')) hide(element)
    const look = panel.querySelector('.lite-settings-col--look')
    if (look) {
      for (const child of [...look.children]) {
        const text = child.textContent || ''
        if (!text.includes('歌词样式') && !text.includes('背景类型')) hide(child)
      }
      for (const child of [...look.querySelectorAll(':scope > div > .py-1')]) {
        const text = child.textContent || ''
        // Keep the two real rows (and their real popovers/parameter controls); hide scene/misc rows.
        if (!text.includes('歌词样式') && !text.includes('背景类型')) hide(child)
      }
    }
  }
  window.setInterval(pruneLiteChrome, 220)
  window.__sharemusicSelfRender = { audio, syncState, get context() { return context }, get analyser() { return analyser } }
})()
