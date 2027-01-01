/* ==========================================================================
   BESKAR // KRAKEN — Runtime Controller
   - NZXT CAM v1 Web Integration (?kraken=1 hardware LCD + config browser)
   - Live SSE config sync via server.py
   - Precision 1:1 cropped YouTube IFrame API + local MP4 cinema engine
   ========================================================================== */

(() => {
  'use strict';

  const SEARCH = new URLSearchParams(window.location.search);
  const IS_KRAKEN = SEARCH.get('kraken') === '1';
  const FORCE_DEMO = SEARCH.get('demo') === '1';

  const CROP_PRESETS = {
    scope235: 1.35, // 2.35:1 / 2.39:1 cinemascope baked inside 16:9
    imax190: 1.08,  // 1.90:1 IMAX inside 16:9
    imax143: 1.00,  // 1.43:1 IMAX pillarboxed inside 16:9 (1:1 center crop clips bars cleanly)
    full169: 1.00,  // native 16:9 full bleed
  };

  const DEFAULT_CONFIG = {
    sourceType: 'video',
    youtubeId: '',
    videoUrl: '',
    cropPreset: 'full169',
    zoom: 1.0,
    panX: 0,
    panY: 0,
    loopStart: 0,
    loopEnd: 0,
    vignette: 0.54,
    videoBrightness: 0.92,
    videoContrast: 1.06,
    videoSaturate: 1.04,
    layout: 'cockpit',
    unit: 'C',
    gpuIndex: 'auto',
    machineName: 'BESKAR',
    showClocks: true,
    showRam: true,
    showArcs: true,
    showTicks: true,
    accent: 'spice',
  };

  // Arc geometry on 640x640 canonical SVG viewBox
  const CX = 320;
  const CY = 320;
  const ARC_R = 294;
  const CPU_START = 122; // lower-left -> sweeps clockwise up to 238° (116°)
  const CPU_END = 238;
  const GPU_START = 58;  // lower-right -> sweeps counter-clockwise up to -58° / 302° (116°)
  const GPU_END = -58;
  const RAM_START = 112; // bottom-left -> sweeps counter-clockwise to 68° (44°)
  const RAM_END = 68;

  const state = {
    config: { ...DEFAULT_CONFIG },
    liveCam: false,
    lastData: null,
    simMode: 'idle',
    simTick: 0,
    ytApiReady: false,
    ytPlayer: null,
    ytVideoLoaded: null,
    mediaMounted: false,
    ytRevealTimer: null,
    ytSeamPending: false,
    ytWatchdogAt: 0,
    saveTimer: null,
    lastLocalEditAt: 0,
    previewShape: 'circle',
  };

  // ========================================================================
  // DOM Mounting
  // ========================================================================

  document.body.classList.toggle('mode-kraken', IS_KRAKEN);
  document.body.classList.toggle('mode-deck', !IS_KRAKEN);

  const stageTpl = document.getElementById('kraken-stage-template');
  const stageMount = IS_KRAKEN
    ? document.getElementById('kraken-root')
    : document.getElementById('preview-mount');
  stageMount.appendChild(stageTpl.content.cloneNode(true));

  const dom = {
    stage: document.getElementById('kraken-stage'),
    ytWrap: document.getElementById('yt-frame-wrap'),
    localVideo: document.getElementById('local-video'),
    loopVeil: document.getElementById('loop-veil'),
    ticksGroup: document.getElementById('astrolabe-ticks'),
    arcCpuTrack: document.getElementById('arc-cpu-track'),
    arcCpuFill: document.getElementById('arc-cpu-fill'),
    arcCpuPip: document.getElementById('arc-cpu-pip'),
    arcGpuTrack: document.getElementById('arc-gpu-track'),
    arcGpuFill: document.getElementById('arc-gpu-fill'),
    arcGpuPip: document.getElementById('arc-gpu-pip'),
    arcRamTrack: document.getElementById('arc-ram-track'),
    arcRamFill: document.getElementById('arc-ram-fill'),
    monogram: document.getElementById('hud-monogram'),
    time: document.getElementById('hud-time'),
    liquidDot: document.getElementById('liquid-dot'),
    valLiquid: document.getElementById('val-liquid'),
    valCpuTemp: document.getElementById('val-cpu-temp'),
    valCpuLoad: document.getElementById('val-cpu-load'),
    valCpuSub: document.getElementById('val-cpu-sub'),
    valGpuTemp: document.getElementById('val-gpu-temp'),
    valGpuLoad: document.getElementById('val-gpu-load'),
    valGpuSub: document.getElementById('val-gpu-sub'),
    valRamGb: document.getElementById('val-ram-gb'),
    valRamPct: document.getElementById('val-ram-pct'),
    barRamFill: document.getElementById('bar-ram-fill'),
  };

  // ========================================================================
  // SVG Astrolabe Geometry
  // ========================================================================

  function polar(r, deg) {
    const rad = (deg * Math.PI) / 180;
    return { x: CX + r * Math.cos(rad), y: CY + r * Math.sin(rad) };
  }

  function describeArc(r, startDeg, endDeg, sweepFlag) {
    const a = polar(r, startDeg);
    const b = polar(r, endDeg);
    const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
    return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweepFlag} ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
  }

  const ARC_LEN_SIDE = (ARC_R * 116 * Math.PI) / 180;
  const ARC_LEN_RAM = (ARC_R * 44 * Math.PI) / 180;

  function initAstrolabe() {
    const cpuPath = describeArc(ARC_R, CPU_START, CPU_END, 1);
    dom.arcCpuTrack.setAttribute('d', cpuPath);
    dom.arcCpuFill.setAttribute('d', cpuPath);
    dom.arcCpuFill.style.strokeDasharray = `${ARC_LEN_SIDE}`;
    dom.arcCpuFill.style.strokeDashoffset = `${ARC_LEN_SIDE}`;

    const gpuPath = describeArc(ARC_R, GPU_START, GPU_END, 0);
    dom.arcGpuTrack.setAttribute('d', gpuPath);
    dom.arcGpuFill.setAttribute('d', gpuPath);
    dom.arcGpuFill.style.strokeDasharray = `${ARC_LEN_SIDE}`;
    dom.arcGpuFill.style.strokeDashoffset = `${ARC_LEN_SIDE}`;

    const ramPath = describeArc(ARC_R, RAM_START, RAM_END, 0);
    dom.arcRamTrack.setAttribute('d', ramPath);
    dom.arcRamFill.setAttribute('d', ramPath);
    dom.arcRamFill.style.strokeDasharray = `${ARC_LEN_RAM}`;
    dom.arcRamFill.style.strokeDashoffset = `${ARC_LEN_RAM}`;

    // Build delicate Arrakis astrolabe ticks inside the outer ring,
    // breaking cleanly around the 9 o'clock (CPU) & 3 o'clock (GPU) legends
    const ns = 'http://www.w3.org/2000/svg';
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 72; i++) {
      const deg = i * 5;
      const nearRightLegend = deg <= 10 || deg >= 350;
      const nearLeftLegend = deg >= 170 && deg <= 190;
      if (nearRightLegend || nearLeftLegend) continue;
      const major = i % 6 === 0;
      const rOuter = 278;
      const rInner = major ? 269 : 273.5;
      const p1 = polar(rInner, deg);
      const p2 = polar(rOuter, deg);
      const line = document.createElementNS(ns, 'line');
      line.setAttribute('x1', p1.x.toFixed(1));
      line.setAttribute('y1', p1.y.toFixed(1));
      line.setAttribute('x2', p2.x.toFixed(1));
      line.setAttribute('y2', p2.y.toFixed(1));
      line.setAttribute('stroke-width', major ? '1.6' : '1');
      if (major) line.classList.add('tick-major');
      frag.appendChild(line);
    }
    dom.ticksGroup.appendChild(frag);
    setArcProgress('cpu', 0);
    setArcProgress('gpu', 0);
    setArcProgress('ram', 0);
  }

  function setArcProgress(which, ratio) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
    if (which === 'cpu') {
      dom.arcCpuFill.style.strokeDashoffset = `${(ARC_LEN_SIDE * (1 - clamped)).toFixed(2)}`;
      const deg = CPU_START + (CPU_END - CPU_START) * clamped;
      const p = polar(ARC_R, deg);
      dom.arcCpuPip.setAttribute('cx', p.x.toFixed(2));
      dom.arcCpuPip.setAttribute('cy', p.y.toFixed(2));
      dom.arcCpuPip.style.opacity = clamped > 0.02 ? '1' : '0';
    } else if (which === 'gpu') {
      dom.arcGpuFill.style.strokeDashoffset = `${(ARC_LEN_SIDE * (1 - clamped)).toFixed(2)}`;
      const deg = GPU_START + (GPU_END - GPU_START) * clamped;
      const p = polar(ARC_R, deg);
      dom.arcGpuPip.setAttribute('cx', p.x.toFixed(2));
      dom.arcGpuPip.setAttribute('cy', p.y.toFixed(2));
      dom.arcGpuPip.style.opacity = clamped > 0.02 ? '1' : '0';
    } else if (which === 'ram') {
      dom.arcRamFill.style.strokeDashoffset = `${(ARC_LEN_RAM * (1 - clamped)).toFixed(2)}`;
    }
  }

  // ========================================================================
  // YouTube & Direct Video 1:1 Cinema Engine
  // ========================================================================

  function extractYouTubeId(input) {
    const raw = String(input || '').trim();
    if (!raw) return '';
    if (/^[a-zA-Z0-9_-]{11}$/.test(raw)) return raw;
    try {
      const u = new URL(raw);
      if (u.hostname.includes('youtu.be')) {
        const id = u.pathname.replace(/^\//, '').split('/')[0];
        if (/^[a-zA-Z0-9_-]{11}$/.test(id)) return id;
      }
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const m = u.pathname.match(/\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{11})/);
      if (m) return m[1];
    } catch {
      const m = raw.match(/([a-zA-Z0-9_-]{11})/);
      if (m) return m[1];
    }
    return '';
  }

  function applyMediaFraming() {
    const cfg = state.config;
    const zoom = Math.max(1, Math.min(3, Number(cfg.zoom) || 1.35));
    const panX = Number(cfg.panX) || 0;
    const panY = Number(cfg.panY) || 0;

    // Sizing the 16:9 YouTube iframe directly in % (instead of CSS transform: scale)
    // forces YouTube's ABR engine to stream sharp HD/1080p pixels into the 1:1 viewport.
    const iframe = dom.ytWrap.querySelector('iframe');
    if (iframe) {
      iframe.style.width = `${(177.7778 * zoom).toFixed(2)}%`;
      iframe.style.height = `${(100 * zoom).toFixed(2)}%`;
      iframe.style.left = `${(50 + panX).toFixed(2)}%`;
      iframe.style.top = `${(50 + panY).toFixed(2)}%`;
    }

    dom.localVideo.style.transform = `translate(-50%, -50%) translate(${panX}%, ${panY}%) scale(${zoom})`;
  }

  function setVeil(visible) {
    dom.loopVeil.classList.toggle('is-visible', !!visible);
  }

  function buildYouTubeEmbedSrc(videoId) {
    const start = Math.max(0, Math.floor(Number(state.config.loopStart) || 0));
    const qp = new URLSearchParams({
      enablejsapi: '1',
      autoplay: '1',
      mute: '1',
      controls: '0',
      disablekb: '1',
      fs: '0',
      iv_load_policy: '3',
      modestbranding: '1',
      playsinline: '1',
      rel: '0',
      loop: '1',
      playlist: videoId,
      start: String(start),
    });
    if (window.location.origin && window.location.origin !== 'null') {
      qp.set('origin', window.location.origin);
    }
    return `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?${qp.toString()}`;
  }

  function loadYouTubeApiOnce() {
    if (window.YT && window.YT.Player) {
      state.ytApiReady = true;
      return;
    }
    if (document.getElementById('yt-iframe-api-script')) return;
    window.onYouTubeIframeAPIReady = () => {
      state.ytApiReady = true;
      attachYouTubePlayer();
    };
    const tag = document.createElement('script');
    tag.id = 'yt-iframe-api-script';
    tag.src = 'https://www.youtube.com/iframe_api';
    tag.async = true;
    document.head.appendChild(tag);
  }

  function attachYouTubePlayer() {
    if (!state.ytApiReady || !window.YT || !window.YT.Player) return;
    const iframe = document.getElementById('yt-player');
    if (!iframe) return;
    if (state.ytPlayer) {
      try { state.ytPlayer.destroy(); } catch {}
      state.ytPlayer = null;
    }
    state.ytPlayer = new window.YT.Player('yt-player', {
      events: {
        onReady: (ev) => {
          try {
            ev.target.mute();
            ev.target.setPlaybackQuality('hd1080');
            ev.target.playVideo();
          } catch {}
        },
        onStateChange: (ev) => {
          const YTState = window.YT.PlayerState;
          if (ev.data === YTState.PLAYING) {
            state.ytSeamPending = false;
            state.ytWatchdogAt = Date.now();
            clearTimeout(state.ytRevealTimer);
            // Let YouTube's transient title bar settle before lifting the veil
            state.ytRevealTimer = setTimeout(() => setVeil(false), 650);
          } else if (ev.data === YTState.ENDED) {
            seekYouTubeToStart();
          } else if (ev.data === YTState.PAUSED) {
            try { ev.target.playVideo(); } catch {}
          }
        },
        onError: () => {
          // Lift veil so any embed issue is visible in preview, retry after cooldown
          setVeil(false);
        },
      },
    });
  }

  function seekYouTubeToStart() {
    const start = Math.max(0, Number(state.config.loopStart) || 0);
    if (state.ytPlayer && typeof state.ytPlayer.seekTo === 'function') {
      setVeil(true);
      try {
        state.ytPlayer.seekTo(start, true);
        state.ytPlayer.playVideo();
      } catch {}
    } else if (state.config.sourceType === 'video') {
      dom.localVideo.currentTime = start;
      dom.localVideo.play().catch(() => {});
    }
  }

  function mountMediaSource(forceReload = false) {
    const cfg = state.config;
    const isLocal = cfg.sourceType === 'video';
    const videoId = isLocal ? null : extractYouTubeId(cfg.youtubeId);
    const hasMedia = isLocal ? Boolean(cfg.videoUrl) : Boolean(videoId);
    dom.stage.classList.toggle('is-local-video', isLocal);

    if (!hasMedia) {
      if (state.ytPlayer) {
        try { state.ytPlayer.destroy(); } catch {}
        state.ytPlayer = null;
      }
      dom.ytWrap.innerHTML = '';
      state.ytVideoLoaded = null;
      dom.localVideo.pause();
      dom.localVideo.removeAttribute('src');
      dom.localVideo.innerHTML = '';
      delete dom.localVideo.dataset.loadedUrl;
      dom.localVideo.load();
      clearTimeout(state.ytRevealTimer);
      setVeil(false);
      state.mediaMounted = false;
      return;
    }

    if (isLocal) {
      if (state.ytPlayer) {
        try { state.ytPlayer.destroy(); } catch {}
        state.ytPlayer = null;
      }
      dom.ytWrap.innerHTML = '';
      state.ytVideoLoaded = null;

      if (dom.localVideo.dataset.loadedUrl !== cfg.videoUrl || forceReload) {
        setVeil(true);
        dom.localVideo.dataset.loadedUrl = cfg.videoUrl;
        dom.localVideo.removeAttribute('src');
        dom.localVideo.innerHTML = '';
        dom.localVideo.muted = true;
        dom.localVideo.defaultMuted = true;
        dom.localVideo.loop = true;
        dom.localVideo.playsInline = true;
        dom.localVideo.autoplay = true;
        dom.localVideo.preload = 'auto';

        // Pair WebM (VP9, native in all Electron/Chromium builds) + MP4 (H.264) when local media has both
        const sources = [];
        const [cleanPath, queryStr] = cfg.videoUrl.split('?');
        const suffix = queryStr ? `?${queryStr}` : '';
        if (/^\/media\/.+\.(mp4|webm)$/i.test(cleanPath)) {
          const base = cleanPath.replace(/\.(mp4|webm)$/i, '');
          sources.push({ src: `${base}.webm${suffix}`, type: 'video/webm' });
          sources.push({ src: `${base}.mp4${suffix}`, type: 'video/mp4' });
        } else {
          sources.push({ src: cfg.videoUrl, type: cleanPath.endsWith('.webm') ? 'video/webm' : 'video/mp4' });
        }

        sources.forEach(({ src, type }) => {
          const s = document.createElement('source');
          s.src = src;
          s.type = type;
          dom.localVideo.appendChild(s);
        });

        const reveal = () => {
          if (dom.localVideo.readyState >= 2) setVeil(false);
        };
        dom.localVideo.onloadeddata = reveal;
        dom.localVideo.oncanplay = () => {
          reveal();
          dom.localVideo.play().catch(() => {});
        };
        dom.localVideo.onplaying = () => setVeil(false);
        dom.localVideo.load();
        dom.localVideo.play().catch(() => {});
        clearTimeout(state.ytRevealTimer);
        state.ytRevealTimer = setTimeout(() => setVeil(false), 2500);
      }
      applyMediaFraming();
      state.mediaMounted = true;
      return;
    }

    // YouTube source
    dom.localVideo.pause();
    dom.localVideo.removeAttribute('src');
    dom.localVideo.innerHTML = '';
    delete dom.localVideo.dataset.loadedUrl;

    if (!forceReload && state.mediaMounted && state.ytVideoLoaded === videoId && dom.ytWrap.querySelector('iframe')) {
      applyMediaFraming();
      return;
    }

    state.ytVideoLoaded = videoId;
    state.mediaMounted = true;
    setVeil(true);

    if (state.ytPlayer) {
      try { state.ytPlayer.destroy(); } catch {}
      state.ytPlayer = null;
    }

    const iframe = document.createElement('iframe');
    iframe.id = 'yt-player';
    iframe.src = buildYouTubeEmbedSrc(videoId);
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.setAttribute('frameborder', '0');
    iframe.setAttribute('tabindex', '-1');
    dom.ytWrap.innerHTML = '';
    dom.ytWrap.appendChild(iframe);

    applyMediaFraming();
    loadYouTubeApiOnce();
    if (state.ytApiReady) {
      attachYouTubePlayer();
    }

    // Safety fallback so native autoplay embed is still revealed even if YT JS API stalls
    clearTimeout(state.ytRevealTimer);
    state.ytRevealTimer = setTimeout(() => setVeil(false), 3800);
  }

  // Seamless loop boundary guard + stall watchdog (250ms cadence)
  setInterval(() => {
    const cfg = state.config;
    const start = Math.max(0, Number(cfg.loopStart) || 0);
    const end = Math.max(0, Number(cfg.loopEnd) || 0);

    if (cfg.sourceType === 'video') {
      if (dom.localVideo.paused && dom.localVideo.readyState >= 2) {
        dom.localVideo.muted = true;
        dom.localVideo.play().catch(() => {});
      }
      if (end > start + 2 && dom.localVideo.currentTime >= end) {
        dom.localVideo.currentTime = start;
      }
      return;
    }

    const p = state.ytPlayer;
    if (!p || typeof p.getCurrentTime !== 'function') return;

    let t = 0;
    let pState = -1;
    try {
      t = p.getCurrentTime();
      pState = p.getPlayerState();
    } catch {
      return;
    }

    if (window.YT && window.YT.PlayerState) {
      const S = window.YT.PlayerState;
      if (pState === S.PLAYING) {
        state.ytWatchdogAt = Date.now();
        if (end > start + 2) {
          if (t >= end) {
            state.ytSeamPending = true;
            setVeil(true);
            try { p.seekTo(start, true); } catch {}
          } else if (t >= end - 0.65 && !state.ytSeamPending) {
            setVeil(true);
          } else if (state.ytSeamPending && t >= start && t < start + 2) {
            state.ytSeamPending = false;
            setTimeout(() => setVeil(false), 350);
          }
        }
      } else if (pState === S.ENDED || pState === S.CUED) {
        seekYouTubeToStart();
      } else if (
        (pState === S.UNSTARTED || pState === S.PAUSED) &&
        Date.now() - state.ytWatchdogAt > 8000
      ) {
        state.ytWatchdogAt = Date.now();
        try {
          p.mute();
          p.playVideo();
        } catch {}
      }
    }
  }, 250);

  // ========================================================================
  // NZXT CAM v1 Telemetry Parsing & Rendering
  // ========================================================================

  function pickGpu(gpus, pref) {
    if (!Array.isArray(gpus) || gpus.length === 0) return null;
    if (pref !== 'auto') {
      const idx = Number(pref);
      if (Number.isInteger(idx) && gpus[idx]) return gpus[idx];
    }
    // Prefer discrete RTX / GTX / RX / Arc over integrated AMD/Intel graphics
    const discrete = gpus.find((g) => {
      const n = String(g?.name || '').toLowerCase();
      const isDiscrete = /\b(rtx|gtx|radeon rx|arc [ab]\d|quadro|titan)\b/.test(n);
      const isIgpu = /\b(uhd|iris|integrated)\b|radeon\(tm\) graphics$/.test(n);
      return isDiscrete && !isIgpu;
    });
    if (discrete) return discrete;
    const active = gpus.find((g) => typeof g?.temperature === 'number' && g.temperature > 0);
    return active || gpus[0];
  }

  function normLoad(v) {
    if (typeof v !== 'number' || Number.isNaN(v)) return null;
    // NZXT CAM v1 emits 0..1 float; tolerate 0..100 gracefully
    const pct = v <= 1 ? v * 100 : v;
    return Math.max(0, Math.min(100, pct));
  }

  function normTempC(obj) {
    if (!obj) return null;
    if (typeof obj.temperature === 'number' && !Number.isNaN(obj.temperature)) return obj.temperature;
    if (Array.isArray(obj.temperatures) && typeof obj.temperatures[0] === 'number') return obj.temperatures[0];
    return null;
  }

  function formatTemp(c, decimals = 0) {
    if (c === null || c === undefined || Number.isNaN(c)) return '--°';
    const val = state.config.unit === 'F' ? (c * 9) / 5 + 32 : c;
    return `${val.toFixed(decimals)}°`;
  }

  function formatFreq(mhz) {
    if (typeof mhz !== 'number' || Number.isNaN(mhz) || mhz <= 0) return '--- GHz';
    const ghz = mhz > 30 ? mhz / 1000 : mhz;
    return `${ghz.toFixed(2)} GHz`;
  }

  function applyThermalClass(el, tempC, warmThreshold, hotThreshold) {
    if (!el) return;
    el.classList.remove('is-warm', 'is-hot');
    if (typeof tempC !== 'number' || Number.isNaN(tempC)) return;
    if (tempC >= hotThreshold) el.classList.add('is-hot');
    else if (tempC >= warmThreshold) el.classList.add('is-warm');
  }

  function renderTelemetry(data) {
    if (!data || typeof data !== 'object') return;
    state.lastData = data;

    const cpu = Array.isArray(data.cpus) ? data.cpus[0] : null;
    const gpu = pickGpu(data.gpus, state.config.gpuIndex);
    const ram = data.ram || null;
    const kraken = data.kraken || null;

    // CPU
    const cpuTemp = normTempC(cpu);
    const cpuLoad = normLoad(cpu?.load);
    dom.valCpuTemp.textContent = formatTemp(cpuTemp, 0);
    dom.valCpuLoad.textContent = cpuLoad === null ? '--%' : `${Math.round(cpuLoad)}%`;
    dom.valCpuSub.textContent = formatFreq(cpu?.frequency);
    setArcProgress('cpu', (cpuLoad ?? 0) / 100);
    applyThermalClass(dom.valCpuTemp, cpuTemp, 74, 86);
    applyThermalClass(dom.arcCpuFill, cpuTemp, 74, 86);

    // GPU
    const gpuTemp = normTempC(gpu);
    const gpuLoad = normLoad(gpu?.load);
    dom.valGpuTemp.textContent = formatTemp(gpuTemp, 0);
    dom.valGpuLoad.textContent = gpuLoad === null ? '--%' : `${Math.round(gpuLoad)}%`;
    dom.valGpuSub.textContent = formatFreq(gpu?.frequency);
    setArcProgress('gpu', (gpuLoad ?? 0) / 100);
    applyThermalClass(dom.valGpuTemp, gpuTemp, 72, 83);
    applyThermalClass(dom.arcGpuFill, gpuTemp, 72, 83);

    // Kraken Liquid
    const liqTemp = typeof kraken?.liquidTemperature === 'number' ? kraken.liquidTemperature : null;
    dom.valLiquid.textContent = formatTemp(liqTemp, 1);
    applyThermalClass(dom.liquidDot, liqTemp, 40, 46);
    applyThermalClass(dom.valLiquid, liqTemp, 40, 46);

    // RAM (CAM v1 reports MiB; tolerate GB if < 256)
    const rawTotal = typeof ram?.totalSize === 'number' ? ram.totalSize : null;
    const rawInUse = typeof ram?.inUse === 'number' ? ram.inUse : null;
    if (rawTotal && rawTotal > 0 && rawInUse !== null) {
      const totalGb = rawTotal > 256 ? rawTotal / 1024 : rawTotal;
      const usedGb = rawTotal > 256 ? rawInUse / 1024 : rawInUse;
      const pct = Math.max(0, Math.min(100, (usedGb / totalGb) * 100));
      dom.valRamGb.textContent = `${usedGb.toFixed(1)} / ${Math.round(totalGb)} GB`;
      dom.valRamPct.textContent = `${Math.round(pct)}%`;
      dom.barRamFill.style.width = `${pct.toFixed(1)}%`;
      setArcProgress('ram', pct / 100);
    } else {
      dom.valRamGb.textContent = '-- / -- GB';
      dom.valRamPct.textContent = '--%';
      dom.barRamFill.style.width = '0%';
      setArcProgress('ram', 0);
    }

    // Update config deck inspector if present
    if (!IS_KRAKEN) {
      const rawEl = document.getElementById('telemetry-raw');
      if (rawEl) {
        const prefix = state.liveCam ? '// LIVE NZXT CAM v1\n' : '// SIMULATION PREVIEW\n';
        rawEl.textContent = prefix + JSON.stringify(data, null, 2);
      }
      // Populate GPU selector names dynamically when real CAM GPUs arrive
      if (state.liveCam && Array.isArray(data.gpus) && data.gpus.length > 0) {
        const sel = document.getElementById('select-gpu');
        if (sel && sel.dataset.populated !== String(data.gpus.length)) {
          sel.innerHTML = '<option value="auto">Auto (Prefer Discrete RTX)</option>';
          data.gpus.forEach((g, idx) => {
            const opt = document.createElement('option');
            opt.value = String(idx);
            opt.textContent = `GPU ${idx}: ${g.name || 'Unknown'}`;
            sel.appendChild(opt);
          });
          sel.value = String(state.config.gpuIndex);
          sel.dataset.populated = String(data.gpus.length);
        }
      }
    }
  }

  // Register NZXT CAM v1 callback WITHOUT clobbering pre-injected width/height/shape/targetFps
  window.nzxt = window.nzxt || {};
  window.nzxt.v1 = window.nzxt.v1 || {};
  window.nzxt.v1.onMonitoringDataUpdate = (data) => {
    if (!state.liveCam) {
      state.liveCam = true;
      const pill = document.getElementById('cam-status-pill');
      if (pill) {
        pill.textContent = 'LIVE · CAM';
        pill.classList.add('is-live');
      }
    }
    renderTelemetry(data);
  };

  function detectHardwareShape() {
    if (!IS_KRAKEN) {
      dom.stage.dataset.shape = state.previewShape;
      return;
    }
    const shape = String(window.nzxt?.v1?.shape || 'circle').toLowerCase();
    dom.stage.dataset.shape = shape.includes('square') ? 'square' : 'circle';
  }

  // Realistic Beskar preview simulation (RTX 5080, 31 GB RAM, Kraken AIO) when opened outside CAM
  function tickSimulation() {
    if (state.liveCam || (IS_KRAKEN && !FORCE_DEMO)) return;
    state.simTick += 1;
    const t = state.simTick;
    const wave = Math.sin(t * 0.45);
    const wave2 = Math.cos(t * 0.31);

    const profiles = {
      idle: {
        cpuTemp: 44 + wave * 3,
        cpuLoad: 0.16 + (wave + 1) * 0.06,
        cpuFreq: 4850 + wave * 260,
        gpuTemp: 39 + wave2 * 2,
        gpuLoad: 0.12 + (wave2 + 1) * 0.05,
        gpuFreq: 1920 + wave2 * 180,
        liq: 30.8 + wave * 0.4,
        ramUsed: 12800 + wave * 420,
      },
      load: {
        cpuTemp: 66 + wave * 4,
        cpuLoad: 0.56 + wave * 0.14,
        cpuFreq: 5350 + wave * 140,
        gpuTemp: 64 + wave2 * 3,
        gpuLoad: 0.88 + wave2 * 0.08,
        gpuFreq: 2810 + wave2 * 60,
        liq: 36.4 + wave * 0.5,
        ramUsed: 20400 + wave * 650,
      },
      hot: {
        cpuTemp: 87 + wave * 2,
        cpuLoad: 0.94 + wave * 0.04,
        cpuFreq: 5450 + wave * 80,
        gpuTemp: 84 + wave2 * 2,
        gpuLoad: 0.98,
        gpuFreq: 2890 + wave2 * 40,
        liq: 46.2 + wave * 0.4,
        ramUsed: 27600 + wave * 500,
      },
    };

    const p = profiles[state.simMode] || profiles.idle;
    renderTelemetry({
      cpus: [{ name: 'Beskar CPU', load: p.cpuLoad, temperature: p.cpuTemp, frequency: p.cpuFreq }],
      gpus: [{ name: 'NVIDIA GeForce RTX 5080', load: p.gpuLoad, temperature: p.gpuTemp, frequency: p.gpuFreq }],
      ram: { totalSize: 31744, inUse: p.ramUsed },
      kraken: { liquidTemperature: p.liq },
    });
  }

  // ========================================================================
  // Apply Config + Sync with y540 Server (SSE + POST)
  // ========================================================================

  function applyConfig(next, opts = {}) {
    const prev = state.config;
    state.config = { ...DEFAULT_CONFIG, ...next };
    const cfg = state.config;

    document.body.dataset.accent = cfg.accent || 'spice';
    dom.stage.dataset.layout = cfg.layout || 'cockpit';
    dom.stage.classList.toggle('hide-arcs', !cfg.showArcs);
    dom.stage.classList.toggle('hide-ticks', !cfg.showTicks);
    dom.stage.classList.toggle('hide-clocks', !cfg.showClocks);
    dom.stage.classList.toggle('hide-ram', !cfg.showRam);
    dom.monogram.textContent = (cfg.machineName || 'BESKAR').trim() || 'BESKAR';

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--vignette', String(Number(cfg.vignette) ?? 0.56));
    rootStyle.setProperty('--vid-brightness', String(Number(cfg.videoBrightness) ?? 0.9));
    rootStyle.setProperty('--vid-contrast', String(Number(cfg.videoContrast) ?? 1.06));
    rootStyle.setProperty('--vid-saturate', String(Number(cfg.videoSaturate) ?? 1.04));

    detectHardwareShape();

    const sourceChanged =
      prev.sourceType !== cfg.sourceType ||
      prev.youtubeId !== cfg.youtubeId ||
      prev.videoUrl !== cfg.videoUrl ||
      opts.forceReloadMedia;

    if (sourceChanged || !state.mediaMounted) {
      mountMediaSource(Boolean(opts.forceReloadMedia));
    } else {
      applyMediaFraming();
    }

    if (state.lastData) {
      renderTelemetry(state.lastData);
    }

    if (!IS_KRAKEN && !opts.skipDeckSync) {
      syncDeckInputs();
    }
  }

  function setSyncPill(text, saving = false) {
    const pill = document.getElementById('sync-status-pill');
    if (!pill) return;
    pill.textContent = text;
    pill.classList.toggle('is-saving', saving);
  }

  function persistPatch(patch, immediate = false) {
    state.lastLocalEditAt = Date.now();
    applyConfig({ ...state.config, ...patch }, { skipDeckSync: false });
    setSyncPill('SAVING…', true);

    const send = () => {
      fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state.config),
      })
        .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
        .then(() => setSyncPill('SYNCED', false))
        .catch(() => setSyncPill('LOCAL ONLY', false));
    };

    clearTimeout(state.saveTimer);
    if (immediate) send();
    else state.saveTimer = setTimeout(send, 140);
  }

  function connectConfigStream() {
    // Immediate fetch first so initial frame renders with saved y540 config fast
    fetch('/api/config')
      .then((r) => r.json())
      .then((cfg) => applyConfig(cfg))
      .catch(() => applyConfig(DEFAULT_CONFIG));

    // SSE live sync so edits from any LAN browser hit the Kraken LCD instantly
    if (typeof EventSource === 'undefined') return;
    let es = null;
    const open = () => {
      es = new EventSource('/api/events');
      es.onmessage = (ev) => {
        if (!IS_KRAKEN && Date.now() - state.lastLocalEditAt < 650) return;
        try {
          const cfg = JSON.parse(ev.data);
          applyConfig(cfg);
        } catch {}
      };
      es.onerror = () => {
        try { es.close(); } catch {}
        setTimeout(open, 3500);
      };
    };
    open();
  }

  // ========================================================================
  // Configuration Deck Bindings (Skipped when ?kraken=1)
  // ========================================================================

  function syncDeckInputs() {
    const cfg = state.config;
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && document.activeElement !== el) el.value = v;
    };

    setVal('input-youtube', cfg.youtubeId);
    setVal('input-video-url', cfg.videoUrl);
    setVal('input-loop-start', cfg.loopStart);
    setVal('input-loop-end', cfg.loopEnd);
    setVal('input-name', cfg.machineName);
    setVal('select-gpu', String(cfg.gpuIndex));

    const setRange = (id, v) => {
      const el = document.getElementById(id);
      if (el && document.activeElement !== el) el.value = v;
    };

    setRange('slider-zoom', cfg.zoom);
    document.getElementById('out-zoom').textContent = `${Number(cfg.zoom).toFixed(2)}×`;

    const vigPct = Math.round(Number(cfg.vignette) * 100);
    setRange('slider-vignette', vigPct);
    document.getElementById('out-vignette').textContent = `${vigPct}%`;

    setRange('slider-panx', cfg.panX);
    document.getElementById('out-panx').textContent = `${Number(cfg.panX).toFixed(1)}%`;

    setRange('slider-pany', cfg.panY);
    document.getElementById('out-pany').textContent = `${Number(cfg.panY).toFixed(1)}%`;

    const brPct = Math.round(Number(cfg.videoBrightness) * 100);
    setRange('slider-brightness', brPct);
    document.getElementById('out-brightness').textContent = `${brPct}%`;

    const ctPct = Math.round(Number(cfg.videoContrast) * 100);
    setRange('slider-contrast', ctPct);
    document.getElementById('out-contrast').textContent = `${ctPct}%`;

    document.getElementById('chk-arcs').checked = Boolean(cfg.showArcs);
    document.getElementById('chk-ticks').checked = Boolean(cfg.showTicks);
    document.getElementById('chk-clocks').checked = Boolean(cfg.showClocks);
    document.getElementById('chk-ram').checked = Boolean(cfg.showRam);

    document.getElementById('field-youtube').classList.toggle('is-hidden', cfg.sourceType !== 'youtube');
    document.getElementById('field-video').classList.toggle('is-hidden', cfg.sourceType !== 'video');

    const markActive = (selector, attr, val) => {
      document.querySelectorAll(selector).forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset[attr] === String(val));
      });
    };
    markActive('#source-type-group .seg-btn', 'sourceType', cfg.sourceType);
    markActive('#crop-preset-group .pill-btn', 'cropPreset', cfg.cropPreset);
    markActive('#layout-group .pill-btn', 'layout', cfg.layout);
    markActive('#accent-group .swatch-btn', 'accent', cfg.accent);
    markActive('#unit-group .seg-btn', 'unit', cfg.unit);
  }

  function initDeck() {
    if (IS_KRAKEN) return;

    const urlText = document.getElementById('cam-url-text');
    urlText.textContent = window.location.origin;

    document.getElementById('btn-copy-url').addEventListener('click', (e) => {
      navigator.clipboard?.writeText(window.location.origin).then(() => {
        e.target.textContent = 'Copied';
        setTimeout(() => { e.target.textContent = 'Copy'; }, 1400);
      });
    });

    // Preview bezel shape
    document.querySelectorAll('#preview-shape-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.previewShape = btn.dataset.previewShape;
        document.querySelectorAll('#preview-shape-group .seg-btn').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        const bezel = document.getElementById('preview-bezel');
        bezel.classList.toggle('is-circle', state.previewShape === 'circle');
        bezel.classList.toggle('is-square', state.previewShape === 'square');
        detectHardwareShape();
      });
    });

    // Simulation mode
    document.querySelectorAll('#preview-sim-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.simMode = btn.dataset.simMode;
        document.querySelectorAll('#preview-sim-group .seg-btn').forEach((b) => b.classList.remove('is-active'));
        btn.classList.add('is-active');
        tickSimulation();
      });
    });

    // Source type
    document.querySelectorAll('#source-type-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        persistPatch({ sourceType: btn.dataset.sourceType }, true);
      });
    });

    // YouTube load
    const loadYt = () => {
      const id = extractYouTubeId(document.getElementById('input-youtube').value);
      if (!id) return;
      persistPatch({ sourceType: 'youtube', youtubeId: id }, true);
    };
    document.getElementById('btn-apply-yt').addEventListener('click', loadYt);
    document.getElementById('input-youtube').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') loadYt();
    });

    // Direct MP4 load
    const loadVideo = () => {
      const url = document.getElementById('input-video-url').value.trim();
      if (!url) return;
      persistPatch({ sourceType: 'video', videoUrl: url }, true);
    };
    document.getElementById('btn-apply-video').addEventListener('click', loadVideo);
    document.getElementById('input-video-url').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') loadVideo();
    });

    // Discover local /media files on y540
    fetch('/api/media')
      .then((r) => r.json())
      .then(({ files }) => {
        const list = document.getElementById('local-media-list');
        if (!Array.isArray(files) || !files.length) return;
        list.innerHTML = '';
        files.forEach((f) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'btn-ghost btn-sm';
          btn.textContent = f.replace('/media/', '');
          btn.addEventListener('click', () => {
            document.getElementById('input-video-url').value = f;
            persistPatch({ sourceType: 'video', videoUrl: f }, true);
          });
          list.appendChild(btn);
        });
      })
      .catch(() => {});

    // Aspect crop presets
    document.querySelectorAll('#crop-preset-group .pill-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.cropPreset;
        persistPatch({ cropPreset: preset, zoom: CROP_PRESETS[preset] ?? 1.35 }, true);
      });
    });

    // Sliders
    document.getElementById('slider-zoom').addEventListener('input', (e) => {
      persistPatch({ cropPreset: 'custom', zoom: Number(e.target.value) });
    });
    document.getElementById('slider-vignette').addEventListener('input', (e) => {
      persistPatch({ vignette: Number(e.target.value) / 100 });
    });
    document.getElementById('slider-panx').addEventListener('input', (e) => {
      persistPatch({ panX: Number(e.target.value) });
    });
    document.getElementById('slider-pany').addEventListener('input', (e) => {
      persistPatch({ panY: Number(e.target.value) });
    });
    document.getElementById('slider-brightness').addEventListener('input', (e) => {
      persistPatch({ videoBrightness: Number(e.target.value) / 100 });
    });
    document.getElementById('slider-contrast').addEventListener('input', (e) => {
      persistPatch({ videoContrast: Number(e.target.value) / 100 });
    });

    // Loop range
    document.getElementById('input-loop-start').addEventListener('change', (e) => {
      persistPatch({ loopStart: Math.max(0, Number(e.target.value) || 0) }, true);
    });
    document.getElementById('input-loop-end').addEventListener('change', (e) => {
      persistPatch({ loopEnd: Math.max(0, Number(e.target.value) || 0) }, true);
    });
    document.getElementById('btn-seek-start').addEventListener('click', seekYouTubeToStart);

    // Layout & Palette & Unit
    document.querySelectorAll('#layout-group .pill-btn').forEach((btn) => {
      btn.addEventListener('click', () => persistPatch({ layout: btn.dataset.layout }, true));
    });
    document.querySelectorAll('#accent-group .swatch-btn').forEach((btn) => {
      btn.addEventListener('click', () => persistPatch({ accent: btn.dataset.accent }, true));
    });
    document.querySelectorAll('#unit-group .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => persistPatch({ unit: btn.dataset.unit }, true));
    });

    // Name, GPU & Toggles
    document.getElementById('input-name').addEventListener('input', (e) => {
      persistPatch({ machineName: e.target.value });
    });
    document.getElementById('select-gpu').addEventListener('change', (e) => {
      persistPatch({ gpuIndex: e.target.value }, true);
    });
    document.getElementById('chk-arcs').addEventListener('change', (e) => {
      persistPatch({ showArcs: e.target.checked }, true);
    });
    document.getElementById('chk-ticks').addEventListener('change', (e) => {
      persistPatch({ showTicks: e.target.checked }, true);
    });
    document.getElementById('chk-clocks').addEventListener('change', (e) => {
      persistPatch({ showClocks: e.target.checked }, true);
    });
    document.getElementById('chk-ram').addEventListener('change', (e) => {
      persistPatch({ showRam: e.target.checked }, true);
    });

    // Reset
    document.getElementById('btn-reset').addEventListener('click', () => {
      fetch('/api/config/reset', { method: 'POST' })
        .then((r) => r.json())
        .then((cfg) => applyConfig(cfg, { forceReloadMedia: true }))
        .catch(() => applyConfig(DEFAULT_CONFIG, { forceReloadMedia: true }));
    });
  }

  // ========================================================================
  // Boot
  // ========================================================================

  const timeFormat = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  function updateTime() {
    const now = new Date();
    const time = timeFormat.format(now);
    dom.time.textContent = time;
    dom.time.dateTime = time;
    setTimeout(updateTime, 60000 - (now.getTime() % 60000));
  }

  updateTime();
  initAstrolabe();
  initDeck();
  detectHardwareShape();
  connectConfigStream();

  if (!IS_KRAKEN || FORCE_DEMO) {
    if (FORCE_DEMO && SEARCH.get('sim')) state.simMode = SEARCH.get('sim');
    tickSimulation();
    setInterval(tickSimulation, 1000);
  }

  // Report one lightweight runtime diagnostic beacon so we can verify CAM playback & codecs
  function sendDiag() {
    const v = dom.localVideo;
    const payload = {
      isKraken: IS_KRAKEN,
      ua: navigator.userAgent,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      nzxtV1: window.nzxt?.v1 ? {
        width: window.nzxt.v1.width,
        height: window.nzxt.v1.height,
        shape: window.nzxt.v1.shape,
        targetFps: window.nzxt.v1.targetFps,
      } : null,
      liveCam: state.liveCam,
      sourceType: state.config.sourceType,
      videoUrl: state.config.videoUrl,
      canPlayVP9: v.canPlayType('video/webm; codecs="vp9"'),
      canPlayH264: v.canPlayType('video/mp4; codecs="avc1.42E01E"'),
      videoReadyState: v.readyState,
      videoPaused: v.paused,
      videoDims: `${v.videoWidth}x${v.videoHeight}`,
      videoTime: Number((v.currentTime || 0).toFixed(2)),
      videoCurrentSrc: v.currentSrc || null,
      videoError: v.error ? { code: v.error.code, msg: v.error.message } : null,
      veilVisible: dom.loopVeil.classList.contains('is-visible'),
    };
    fetch('/api/diag', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {});
  }
  setTimeout(sendDiag, 2500);
  setTimeout(sendDiag, 7000);
})();
