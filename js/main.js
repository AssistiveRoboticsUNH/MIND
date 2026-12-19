/* MIND project page. Vanilla JS, no build step.
   Data: assets/data/{steering,detection_openvla,robot_pi05}.json, fetched once.
   Timing: video frame k = simulator / robot step k at 20 fps, so step = floor(t * 20).
   OpenVLA detection: fires/truth are [start, end) indices into score_steps (one score every
   2 simulator steps); alarm, dense_alarm, onset and note steps are simulator steps.
   Robot: fires are [start, end) robot steps (20 a second). */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
  const C = {
    dec: '#2F6FAD', state: '#1F7A6B', alarm: '#C0392B', ink: '#1b2028', fig: '#3E4A59',
    rule: '#AEB8C4', light: '#E7EBF1', grey: '#6b7683', grey2: '#98a2ae',
    baseDec: '#8a939e', baseState: '#c5cbd3'
  };
  const VEIL = 'rgba(255,255,255,0.62)';
  const FONT = '"IBM Plex Sans", "Helvetica Neue", Arial, sans-serif';
  const famColor = f => (f === 'decision' ? C.dec : C.state);
  const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  /* SVG text with a real subscript for pi_0.5 */
  const svgText = s => esc(s).replace(/PI05/g, 'π<tspan baseline-shift="sub" font-size="0.78em">0.5</tspan>');
  const redrawers = [];

  /* One plain name per concept, the same everywhere on the page. Keys are the labels stored in
     the data files; a label that is not listed is shown as stored. */
  const PLAIN = {
    'gripper closed': 'the gripper is closed',
    'gripper open': 'the gripper is open',
    'object lifted': 'the object is lifted',
    'approaching': 'approach phase',
    'next move: forward': 'moving forward soon',
    'next move: to the left': 'moving to the left soon',
    'next move: to the right': 'moving to the right soon',
    'next move: down': 'moving down soon',
    'move forward': 'about to move forward',
    'move up': 'about to move up',
    'move down': 'about to move down',
    'move left': 'about to move to the left',
    'move right': 'about to move to the right'
  };
  const plain = s => PLAIN[s] || s;

  /* ---------------------------------------------------------------- small helpers */
  function bindSeg(root, key, cb) {
    root.addEventListener('click', e => {
      const b = e.target.closest('button[data-' + key + ']');
      if (!b || !root.contains(b) || b.getAttribute('role') === 'tab') return;
      $$('button[data-' + key + ']', root).forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
      cb(b.dataset[key], b);
    });
  }
  function setPressed(root, key, val) {
    $$('button[data-' + key + ']', root).forEach(x => x.setAttribute('aria-pressed', x.dataset[key] === String(val) ? 'true' : 'false'));
  }
  function safePlay(v) { const p = v.play(); if (p && p.catch) p.catch(() => {}); }
  function setupCanvas(cv, cssH) {
    const w = cv.clientWidth || cv.parentElement.clientWidth;
    const dpr = DPR();
    if (cssH != null) cv.style.height = cssH + 'px';
    const h = cssH != null ? cssH : cv.clientHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }
  const f2 = v => Number(v).toFixed(2);

  /* ---------------------------------------------------------------- run only while on screen */
  const watchers = new Map();
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    for (const e of entries) { const fn = watchers.get(e.target); if (fn) fn(e.isIntersecting); }
  }, { threshold: 0.2 }) : null;
  function onVisible(el, fn) { if (io) { watchers.set(el, fn); io.observe(el); } else fn(true); }

  /* Loop clips: muted, play while visible, pause off screen, click to pause or resume. */
  function loopClip(v) {
    const rate = parseFloat(v.dataset.rate || '1');
    const applyRate = () => { v.playbackRate = rate; v.defaultPlaybackRate = rate; };
    v.addEventListener('loadedmetadata', applyRate);
    v.addEventListener('play', applyRate);
    v.addEventListener('click', () => {
      if (v.paused) { v._userPaused = false; safePlay(v); } else { v._userPaused = true; v.pause(); }
    });
    onVisible(v, vis => {
      v._visible = vis;
      if (vis && !v._userPaused && !REDUCED) safePlay(v);
      else if (!vis && !v.paused) v.pause();
    });
  }

  /* ---------------------------------------------------------------- a sequence that plays by itself
     The tabs advance on their own while the figure is on screen, and loop. The line under the
     current tab fills as its time runs. A click on a tab or on the panel stops the sequence on
     that step; the control at the end of the tab row resumes it. */
  const steppers = [];
  class Stepper {
    constructor({ root, tabs, show, dur = 5600, order, panels = [] }) {
      this.root = root; this.tabs = tabs; this.show = show; this.dur = dur;
      this.order = order || (() => tabs.map((_, i) => i));
      this.i = Math.max(0, tabs.findIndex(t => t.getAttribute('aria-selected') === 'true'));
      this.running = !REDUCED; this.visible = false; this.elapsed = 0; this.raf = 0; this.last = 0;
      this.list = tabs[0].parentElement;
      tabs.forEach((b, i) => {
        const p = document.createElement('span'); p.className = 'prog'; p.setAttribute('aria-hidden', 'true');
        p.appendChild(document.createElement('i')); b.appendChild(p);
        b.tabIndex = i === this.i ? 0 : -1;
        b.addEventListener('click', () => this.go(i, true));
        b.addEventListener('keydown', e => {
          if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
          e.preventDefault();
          const n = (i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
          tabs[n].focus(); this.go(n, true);
        });
      });
      this.toggle = document.createElement('button');
      this.toggle.type = 'button'; this.toggle.className = 'stepper-toggle';
      this.toggle.addEventListener('click', () => (this.running ? this.pause() : this.play()));
      this.list.appendChild(this.toggle);
      panels.forEach(p => p.addEventListener('click', e => {
        if (e.target.closest('a, button, input')) return;
        if (this.running) this.pause();
      }));
      steppers.push(this);
      this.go(this.i, false);
      onVisible(root, vis => { this.visible = vis; this.loop(); });
    }
    go(i, user) {
      this.i = i; this.elapsed = 0;
      this.tabs.forEach((x, k) => { const on = k === i; x.setAttribute('aria-selected', on ? 'true' : 'false'); x.tabIndex = on ? 0 : -1; });
      this.show(i, this.tabs[i]);
      if (user) this.pause(); else this.paint();
    }
    next() {
      const ord = this.order();
      const at = ord.indexOf(this.i);
      this.go(ord[(at + 1) % ord.length], false);
    }
    pause() { this.running = false; this.paint(); }
    play() { if (!this.running) { this.running = true; this.elapsed = 0; } this.paint(); this.loop(); }
    paint() {
      const p = this.running ? Math.min(1, this.elapsed / this.dur) : 1;
      $('.prog i', this.tabs[this.i]).style.setProperty('--p', p.toFixed(4));
      const label = this.running ? 'pause' : 'paused · <b>play</b>';
      if (this._label !== label) {
        this._label = label; this.toggle.innerHTML = label;
        this.toggle.setAttribute('aria-label', this.running ? 'Pause the sequence' : 'Paused. Play the sequence');
        this.list.classList.toggle('is-paused', !this.running);
      }
    }
    loop() {
      if (this.raf || !this.running || !this.visible) return;
      this.last = performance.now();
      const step = now => {
        this.raf = 0;
        if (!this.running || !this.visible) return;
        this.elapsed += Math.min(120, now - this.last); this.last = now;
        if (this.elapsed >= this.dur) this.next(); else this.paint();
        this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    }
  }
  /* Show child k of a .stack and hide the others; the stack keeps the height of its tallest child. */
  function showInStack(stack, k) { Array.from(stack.children).forEach((el, i) => el.classList.toggle('on', i === k)); }

  /* ---------------------------------------------------------------- synced player
     Plays like a GIF: muted, starts when on screen, loops after a short hold on the last frame.
     A click on the video or on "pause" stops it; choosing another clip starts it again. */
  class Player {
    constructor({ videos, transport, root, fps = 20, holdMs = 1200, onTime, rate = 1 }) {
      this.videos = videos; this.m = videos[0]; this.fps = fps; this.holdMs = holdMs;
      this.onTime = onTime || (() => {}); this.rate = rate; this.frames = 1;
      this.userPaused = REDUCED; this.visible = false; this._hold = null;
      this.buildTransport(transport);
      const m = this.m;
      const tick = t => this.update(t);
      if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
        const cb = (now, meta) => { tick(meta.mediaTime); m.requestVideoFrameCallback(cb); };
        m.requestVideoFrameCallback(cb);
      } else {
        const loop = () => { if (!m.paused) { tick(m.currentTime); requestAnimationFrame(loop); } };
        m.addEventListener('play', () => requestAnimationFrame(loop));
      }
      m.addEventListener('timeupdate', () => { if (m.paused) tick(m.currentTime); });
      m.addEventListener('seeked', () => tick(m.currentTime));
      m.addEventListener('loadedmetadata', () => { this.applyRate(); tick(m.currentTime); });
      m.addEventListener('play', () => { this.applyRate(); this.followers(f => { if (f.paused) safePlay(f); }); this.syncBtn(); });
      m.addEventListener('pause', () => { this.followers(f => f.pause()); this.syncBtn(); });
      m.addEventListener('ended', () => {
        this.syncBtn();
        clearTimeout(this._hold);
        this._hold = setTimeout(() => { if (!this.userPaused && this.visible) { this.seek(0); this.play(); } }, this.holdMs);
      });
      videos.forEach(v => v.addEventListener('click', () => this.toggle()));
      onVisible(root, vis => {
        this.visible = vis;
        if (vis && !this.userPaused) this.play(); else if (!vis) this.pause();
      });
    }
    followers(fn) { for (let i = 1; i < this.videos.length; i++) fn(this.videos[i]); }
    applyRate() { this.videos.forEach(v => { v.playbackRate = this.rate; v.defaultPlaybackRate = this.rate; }); }
    setRate(r) { this.rate = r; this.applyRate(); }
    toggle() {
      if (this.m.paused || this.m.ended) { this.userPaused = false; if (this.m.ended) this.seek(0); this.play(); }
      else { this.userPaused = true; this.pause(); }
    }
    buildTransport(el) {
      el.innerHTML = '<button type="button" class="tp-play">play</button>' +
        '<input type="range" min="0" max="1000" step="1" value="0" aria-label="Position in the clip">' +
        '<span class="step" aria-live="off"></span>';
      this.btn = $('.tp-play', el); this.range = $('input', el); this.stepEl = $('.step', el);
      this.btn.addEventListener('click', () => this.toggle());
      this.range.addEventListener('input', () => {
        const d = this.duration();
        if (d) this.seek(this.range.value / 1000 * d);
      });
    }
    syncBtn() { this.btn.textContent = this.m.paused ? 'play' : 'pause'; this.btn.setAttribute('aria-label', this.m.paused ? 'Play' : 'Pause'); }
    duration() { const d = this.m.duration; return isFinite(d) && d > 0 ? d : (this.frames / this.fps); }
    /* Load another clip. It starts playing if the figure is on screen. */
    load(srcs, poster, frames) {
      clearTimeout(this._hold);
      this.frames = frames;
      if (!REDUCED) this.userPaused = false;
      this.videos.forEach((v, i) => {
        v.pause();
        if (poster && poster[i]) v.poster = poster[i];
        v.src = srcs[i];
        v.load();
      });
      this.applyRate();
      this.update(0);
      if (this.visible && !this.userPaused) this.play();
      this.syncBtn();
    }
    swapSources(srcs) {
      const t = this.m.currentTime, playing = !this.m.paused;
      this.videos.forEach((v, i) => {
        if (!srcs[i]) return;
        v.src = srcs[i];
        v.addEventListener('loadedmetadata', () => { v.currentTime = t; if (playing) safePlay(v); }, { once: true });
        v.load();
      });
    }
    play() { clearTimeout(this._hold); if (this.m.ended) this.seek(0); safePlay(this.m); this.followers(f => safePlay(f)); }
    pause() { this.videos.forEach(v => v.pause()); }
    seek(t) {
      const d = this.duration();
      t = Math.max(0, Math.min(t, Math.max(0, d - 0.001)));
      this.videos.forEach(v => { try { v.currentTime = t; } catch (e) { /* not loaded */ } });
      this.update(t);
    }
    seekStep(step) { this.seek((step + 0.5) / this.fps); }
    update(t) {
      const step = Math.max(0, Math.min(this.frames - 1, Math.floor(t * this.fps + 1e-4)));
      const d = this.duration();
      if (d && document.activeElement !== this.range) this.range.value = Math.round(t / d * 1000);
      this.followers(f => { if (Math.abs(f.currentTime - t) > 0.07 && !f.seeking) { try { f.currentTime = t; } catch (e) { /* not loaded */ } } });
      this.step = step;
      const txt = 'step ' + step + ' of ' + (this.frames - 1);
      if (this.stepEl.textContent !== txt) this.stepEl.textContent = txt;
      this.onTime(step, t);
    }
  }

  /* ---------------------------------------------------------------- outline: mark the section in view */
  function outline() {
    const nav = $('#outline'); if (!nav || !('IntersectionObserver' in window)) return;
    const links = $$('a', nav);
    const byId = new Map(links.map(a => [a.getAttribute('href').slice(1), a]));
    const sections = $$('section[id]').filter(s => byId.has(s.id) || s.id === 'limits' || s.id === 'bibtex' || s.id === 'overview');
    let current = null;
    const mark = id => {
      const key = byId.has(id) ? id : (id === 'limits' || id === 'bibtex' ? 'results' : null);
      if (key === current) return; current = key;
      links.forEach(a => {
        const on = a === byId.get(key);
        if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
      });
      const a = byId.get(key), list = $('ol', nav);
      if (a && list.scrollWidth > list.clientWidth) {
        const r = a.getBoundingClientRect(), lr = list.getBoundingClientRect();
        list.scrollLeft += r.left - lr.left - (lr.width - r.width) / 2;
      }
    };
    const spy = new IntersectionObserver(entries => {
      for (const e of entries) if (e.isIntersecting) mark(e.target.id);
    }, { rootMargin: '-45% 0px -54% 0px', threshold: 0 });
    sections.forEach(s => spy.observe(s));
  }

  /* ---------------------------------------------------------------- overview video */
  function overview() {
    const v = $('#ov'), frame = $('#ov-frame'), src = $('source', v);
    let missing = false;
    const markMissing = () => {
      if (missing) return; missing = true;
      frame.classList.add('missing'); $('#ov-missing').hidden = false;
      v.controls = false; v.removeAttribute('controls'); v.tabIndex = -1; v.setAttribute('aria-hidden', 'true');
      $('.ov-caption').hidden = true; $('#ov-chapters').hidden = true;
    };
    src.addEventListener('error', markMissing);
    fetch(src.getAttribute('src'), { method: 'HEAD' }).then(r => { if (r.status === 404) markMissing(); }).catch(() => {});
    // the captions are burned into the picture; the text track stays available but is not shown by default
    const hideTrack = () => { for (const t of v.textTracks) if (t.mode === 'showing') t.mode = 'disabled'; };
    v.addEventListener('loadedmetadata', () => {
      const d = v.duration;
      if (isFinite(d) && d > 0) $('#ov-dur').textContent = ', ' + Math.floor(d / 60) + ' min ' + String(Math.round(d % 60)).padStart(2, '0') + ' s';
      hideTrack();
    }, { once: true });
    loadChapters().then(ch => {
      if (!ch.length || missing) return;
      const ol = $('#ov-chapters');
      ol.innerHTML = ch.map((c, i) => '<li><button type="button" data-i="' + i + '"><span class="t">' +
        Math.floor(c.t / 60) + ':' + String(Math.floor(c.t % 60)).padStart(2, '0') + '</span>' + esc(c.title) + '</button></li>').join('');
      ol.hidden = false;
      ol.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return;
        v.currentTime = ch[+b.dataset.i].t; safePlay(v);
      });
    });
  }
  function parseClock(s) { return s.trim().split(':').map(Number).reduce((a, b) => a * 60 + b, 0); }
  async function loadChapters() {
    try {
      const r = await fetch('assets/video/mind_overview_chapters.json');
      if (r.ok) {
        const j = await r.json();
        const arr = Array.isArray(j) ? j : (j.chapters || []);
        const out = arr.map(c => ({ t: typeof c.start === 'string' ? parseClock(c.start) : +(c.start ?? c.time ?? c.t ?? 0), title: c.title || c.name }))
          .filter(c => c.title && isFinite(c.t));
        if (out.length) return out;
      }
    } catch (e) { /* no chapters file */ }
    try {
      const r = await fetch('assets/video/mind_overview.vtt');
      if (!r.ok) return [];
      const txt = (await r.text()).replace(/\r/g, '');
      const out = [];
      for (const block of txt.split(/\n\n+/)) {
        if (!/^NOTE/.test(block)) continue;
        for (const line of (block.split('\n'))) {
          const m = line.replace(/^NOTE\s*/, '').match(/^\s*(?:chapter\s*\d*\s*[:.]?\s*)?((?:\d+:)?\d{1,2}:\d{2}(?:\.\d+)?)\s*(?:[-–—|]\s*)?(.+)$/i);
          if (m) out.push({ t: parseClock(m[1]), title: m[2].trim() });
        }
      }
      return out.filter(c => c.title && isFinite(c.t));
    } catch (e) { return []; }
  }

  /* ---------------------------------------------------------------- method figure, three stages */
  const TEX = {
    sae: '\\begin{aligned} f(x) &= \\mathrm{ReLU}\\bigl(W_{\\mathrm{enc}}\\,x+b_{\\mathrm{enc}}\\bigr)\\in\\mathbb{R}^{m} \\\\ \\alpha_i(x) &= \\gamma_i\\,f_i(x) \\\\ \\hat{x} &= b_{\\mathrm{dec}}+\\textstyle\\sum_{i=1}^{m}\\alpha_i(x)\\,u_i \\end{aligned}',
    loss: '\\mathcal{L}(x)=\\underbrace{\\lVert x-\\hat{x}\\rVert_2^2}_{\\text{reconstruction}}\\;+\\;\\lambda\\underbrace{\\textstyle\\sum_{i=1}^{m}\\alpha_i(x)}_{\\text{sparsity}}',
    pr: 'P_i(c,\\tau)=\\frac{\\lvert\\mathcal{F}^{\\tau}_i\\cap\\mathcal{X}_c\\rvert}{\\lvert\\mathcal{F}^{\\tau}_i\\rvert},\\qquad R_i(c,\\tau)=\\frac{\\lvert\\mathcal{F}^{\\tau}_i\\cap\\mathcal{X}_c\\rvert}{\\lvert\\mathcal{X}_c\\rvert}',
    name: '\\begin{aligned} \\nu(i) &= \\operatorname*{arg\\,max}_{(c,\\tau)\\in\\mathcal{A}_i}R_i(c,\\tau) \\\\ \\mathcal{A}_i &= \\bigl\\{(c,\\tau):P_i\\ge p_{\\min},\\;R_i\\ge r_{\\min},\\;\\lvert\\mathcal{F}^{\\tau}_i\\rvert\\ge n_{\\min}\\bigr\\} \\end{aligned}',
    split: '\\begin{aligned} s_t-\\bar{s} &= \\textstyle\\sum_{j}w_j\\bigl(z_{t,j}-\\bar{z}_j\\bigr) \\\\ \\bar{s} &= w^{\\top}\\bar{z}+w_0 \\end{aligned}'
  };
  function tex(src) {
    if (window.katex) {
      try { return window.katex.renderToString(src, { displayMode: true, throwOnError: false, output: 'html' }); } catch (e) { /* fall through */ }
    }
    return '<div class="eq-fallback">' + esc(src) + '</div>';
  }
  /* region 0 = left third (1-5), region 1 = top right (6-7), region 2 = bottom right (8-11) */
  const STAGES = [
    { clear: [0],
      prose: 'The policy runs untouched (1&ndash;2). A sparse autoencoder, fitted on its own activations without labels, rewrites one activation as a sparse code: only a few basis features are on (3&ndash;5).',
      eqs: [['The code, the activation of basis feature <i>i</i>, and the reconstruction', 'sae'], ['The loss, where a larger &lambda; leaves fewer basis features on', 'loss']] },
    { clear: [1],
      prose: 'A basis feature takes a concept&rsquo;s name only if the concept is true almost every time it fires (6), and the name must hold again on held-out runs. A clamp then tests whether the policy acts through it (7).',
      eqs: [['Precision and recall of basis feature <i>i</i> for concept <i>c</i> at level &tau;', 'pr'], ['The naming rule', 'name']] },
    { clear: [2],
      prose: 'The named basis features form a short record at every step (8). A linear model scores it and raises an alarm (9). The score splits into one term per concept (10), and a language model writes the largest into a note (11).',
      eqs: [['The split of the score around an average successful frame', 'split']] },
    { clear: [0, 1, 2],
      prose: 'One set of basis features serves all three stages, so every input of the alarm has a name.' }
  ];
  function method() {
    const fig = $('#fig-system'), out = $('#stage-text'), regions = $$('.system-mask path', fig);
    out.innerHTML = STAGES.map(s => '<div class="st-panel"><p class="st-prose">' + s.prose + '</p><div class="st-eq">' +
      (s.eqs ? s.eqs.map(([lab, k]) => '<p class="eq-lab">' + lab + '</p><div class="eq">' + tex(TEX[k]) + '</div>').join('') : '') +
      (s.legend ? '<p class="eq-lab">The numbers in the figure</p><ol class="sys-legend">' + s.legend.map(l => '<li>' + l + '</li>').join('') + '</ol>' : '') +
      '</div></div>').join('');
    new Stepper({
      root: fig, tabs: $$('button[data-stage]', fig), panels: [$('.step-panel', fig)], dur: 7000,
      show: i => {
        regions.forEach(p => p.classList.toggle('dim', !STAGES[i].clear.includes(+p.dataset.region)));
        const sc = $('#system-scroll');
        if (sc && sc.scrollWidth > sc.clientWidth + 4) sc.scrollTo({ left: i === 1 || i === 2 ? sc.scrollWidth * 0.5 : 0, behavior: REDUCED ? 'auto' : 'smooth' });
        showInStack(out, i);
      }
    });
  }

  /* ---------------------------------------------------------------- toy vector */
  const TOY = [
    { v: 0.8, name: 'the arm approaching the bowl', fam: 'state' },
    { v: 0, name: 'the gripper near the bowl', fam: 'state' },
    { v: 1.2, name: 'the gripper closing next', fam: 'decision' },
    { v: 0, name: 'the bowl grasped', fam: 'state' },
    { v: 0, name: 'the bowl lifted', fam: 'state' },
    { v: 0.5, name: 'the arm going down next', fam: 'decision' }
  ];
  const TOY_TEXT = [
    'One frame&rsquo;s code: six numbers, three of them exactly zero. Nothing yet says what they mean.',
    'Naming gives each number a concept: four <span class="c-state">states</span> (approaching, near the bowl, grasped, lifted) and two <span class="c-dec">decisions</span> (close the gripper next, go down next).',
    'Here <i>g</i><sub>1</sub>, <i>g</i><sub>3</sub> and <i>g</i><sub>6</sub> are on: the arm is coming down and about to close the gripper, though it is not yet near the bowl.',
    'On a failed attempt the alarm traces back to <i>g</i><sub>3</sub> and <i>g</i><sub>4</sub>: the policy decided to close before the bowl was in reach, and never represented it as grasped.'
  ];
  function toy() {
    const root = $('#toy'), cells = $('#toy-cells'), read = $('#toy-read');
    cells.innerHTML = TOY.map((g, i) =>
      '<div class="toy-cell ' + (g.fam === 'decision' ? 'dec' : 'state') + '">' +
      '<span class="toy-val">' + g.v + '</span>' +
      '<div class="toy-bar-wrap"><div class="toy-bar" style="height:' + (g.v / 1.2 * 100) + '%"></div></div>' +
      '<span class="toy-g">g<sub>' + (i + 1) + '</sub></span>' +
      '<span class="toy-name">' + esc(g.name) + '<span class="toy-fam">' + g.fam + '</span></span></div>').join('');
    read.innerHTML = TOY_TEXT.map(t => '<p>' + t + '</p>').join('');
    new Stepper({
      root, tabs: $$('button[data-toy]', root), panels: [$('.toy-fig', root), read], dur: 6500,
      show: k => {
        $$('.toy-cell', cells).forEach((el, i) => {
          const g = TOY[i];
          el.classList.toggle('named', k >= 1);
          el.classList.toggle('on', k !== 3 && g.v > 0);
          el.classList.toggle('faded', k === 3);
          el.classList.toggle('resp', k === 3 && (i === 2 || i === 3));
        });
        showInStack(read, k);
      }
    });
  }

  /* ---------------------------------------------------------------- naming chart (paper Figure 3 + appendix tables) */
  const ZERO = n => ({ n, zero: true });
  const PANELS = [
    { id: 'a', t: 'OpenVLA', s: 'unseen initial states', g: [['Spatial', 15, 25], ['Object', 31, 28], ['Goal', 20, 13]],
      base: ['feed-forward neurons', 'raw coordinates', 'random directions', 'shuffled labels', 'untrained copy'].map(ZERO),
      note: 'OpenVLA at unseen initial states, by LIBERO suite. No baseline, neurons and the untrained copy included, names a single concept.' },
    { id: 'b', t: 'OpenVLA', s: 'unseen task', g: [['Spatial', 6, 5], ['Object', 16, 14], ['Goal', 3, 2]],
      base: ['feed-forward neurons', 'raw coordinates', 'random directions', 'shuffled labels', 'untrained copy'].map(ZERO),
      note: 'OpenVLA on a task that no part of MIND has seen, by LIBERO suite. No baseline names a single concept.' },
    { id: 'c', t: 'LingBot-VLA', s: 'held-out attempts', g: [['lift the pot', 28, 9], ['click the bell', 11, 5]],
      base: [{ n: 'raw coordinates, positive', v: [[25, 4], [9, 3]] }, { n: 'raw coordinates, negative', v: [[18, 4], [11, 3]] },
        { n: 'random directions', v: [[10, 4], [10, 2]] }, { n: 'shuffled labels', v: [[0, 0], [0, 0]] }],
      note: 'LingBot-VLA, action expert, layer 22, on the two RoboTwin tasks. Raw coordinates are counted for each sign. They come closer on the coming motion, which many directions of an action expert already follow; the dictionary’s lead is widest on the state of the robot.' },
    { id: 'd', t: 'PI05, LIBERO', s: 'held-out layouts', g: [['LIBERO-10', 17, 36], ['Goal', 16, 32], ['Object', 16, 26], ['Spatial', 15, 35]],
      base: [{ n: 'raw coordinates', tot: [16, 14, 16, 13] }, { n: 'random directions', tot: [11, 8, 8, 8] }],
      note: 'PI05 in LIBERO, both streams, layers 7, 11 and 15. The paper reports the baselines of this setting for decisions and states together.' },
    { id: 'e', t: 'PI05, robot', s: 'held-out attempts', g: [['stove', 3, 11], ['cups', 1, 5]],
      base: ['raw coordinates', 'random directions', 'shuffled labels'].map(ZERO),
      note: 'PI05 on the physical robot, backbone, layer 11, at the last token of the instruction. No baseline names any of these concepts.' }
  ];
  function namesChart() {
    const fig = $('#names-fig'), host = $('#names-chart'), note = $('#names-note');
    const tabs = $$('button[data-panel]', fig);
    const ids = tabs.map(t => t.dataset.panel);
    const st = { panel: 'all', fam: 'both', cmp: 'mind', lastPanel: 'a' };
    const panelEl = $('.step-panel', fig);
    const fullW = () => Math.max(300, panelEl.clientWidth);
    const wide = () => fullW() >= 700;
    const panelsOf = id => (id === 'all' ? PANELS : PANELS.filter(p => p.id === id));
    // one setting alone is a small chart: on a wide screen its note sits beside it instead of under it
    const isSingle = id => id !== 'all' && st.cmp === 'mind' && fullW() >= 900;
    const widthFor = id => (isSingle(id) ? Math.min(620, fullW()) : fullW());
    const isVertical = id => st.cmp === 'mind' && (wide() || id !== 'all');
    const render = (id, scale) => (isVertical(id) ? vertical(panelsOf(id), widthFor(id)) : horizontal(panelsOf(id), widthFor(id), scale || 1));
    // the views the sequence plays through: on a narrow screen and beside the baselines, one setting at a time
    const cycle = () => ids.map((id, i) => i).filter(i => ids[i] !== 'all' || (st.cmp === 'mind' && wide()));
    const noteOf = id => {
      if (id === 'all') return 'The five settings side by side, as in the paper’s figure. Each group of bars is one suite or task.';
      const p = panelsOf(id)[0];
      return p.note + (st.cmp === 'base' && p.id === 'd' && st.fam !== 'both' ? ' They are left out of this view.' : '');
    };
    let swapT = 0;
    const draw = (fade) => {
      const put = () => {
        panelEl.classList.toggle('single', isSingle(st.panel));
        // every view of the sequence gets the height of the tallest one, so the page below does not move;
        // a bar list with few rows is drawn with taller rows instead of an empty band under it
        const maxH = Math.max(...cycle().map(i => render(ids[i]).h));
        let r = render(st.panel);
        if (!isVertical(st.panel) && r.h < maxH) r = render(st.panel, Math.min(1.6, (maxH - 68) / (r.h - 68)));
        host.innerHTML = r.svg;
        host.style.minHeight = Math.max(maxH, r.h) + 'px';
        note.innerHTML = esc(noteOf(st.panel)).replace(/PI05/g, 'π<sub>0.5</sub>');
        host.classList.remove('swap');
      };
      clearTimeout(swapT);
      if (fade && !REDUCED) { host.classList.add('swap'); swapT = setTimeout(put, 200); } else put();
    };
    const famVals = (d, s) => (st.fam === 'both' ? [[d, C.dec], [s, C.state]] : st.fam === 'decision' ? [[d, C.dec]] : [[s, C.state]]);
    function vertical(panels, W) {
      const single = panels.length === 1;
      const H = 300, top = 22, base = 222, axisW = 30, pgap = 30;
      const nG = panels.reduce((a, p) => a + p.g.length, 0);
      const usable = Math.min(W, single ? 150 + nG * 150 : W) - axisW - 8 - pgap * (panels.length - 1);
      const slot = usable / nG;
      const nb = st.fam === 'both' ? 2 : 1;
      const bw = Math.min(single ? 40 : 26, slot * (nb === 2 ? 0.32 : 0.42));
      const ymax = 40, y = v => base - v / ymax * (base - top);
      const xEnd = axisW + 8 + usable + pgap * (panels.length - 1);
      let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Number of concepts named on held-out episodes">';
      for (const t of [10, 20, 30, 40]) s += '<line class="grid" x1="' + axisW + '" x2="' + xEnd + '" y1="' + y(t) + '" y2="' + y(t) + '"/>';
      for (const t of [0, 10, 20, 30, 40]) s += '<text x="' + (axisW - 6) + '" y="' + (y(t) + 4) + '" text-anchor="end" font-size="11">' + t + '</text>';
      let x = axisW + 8;
      panels.forEach((p, pi) => {
        const x0 = x;
        p.g.forEach(([name, d, sv]) => {
          const cx = x + slot / 2;
          const vals = famVals(d, sv);
          const totalW = vals.length * bw + (vals.length - 1) * 3;
          vals.forEach(([v, col], k) => {
            const bx = cx - totalW / 2 + k * (bw + 3);
            s += '<rect x="' + bx.toFixed(1) + '" y="' + y(v).toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + (base - y(v)).toFixed(1) + '" fill="' + col + '"><title>' + esc(name) + ', ' + (col === C.dec ? 'decision' : 'state') + ': ' + v + '</title></rect>';
            s += '<text class="v" x="' + (bx + bw / 2).toFixed(1) + '" y="' + (y(v) - 4).toFixed(1) + '" text-anchor="middle">' + v + '</text>';
          });
          const short = !single && W < 900 && name === 'LIBERO-10' ? '10' : name;
          s += '<text x="' + cx.toFixed(1) + '" y="' + (base + 16) + '" text-anchor="middle" font-size="12">' + esc(short) + '</text>';
          x += slot;
        });
        const mid = (x0 + x) / 2;
        s += '<line class="axis" x1="' + (x0 - 4) + '" x2="' + x + '" y1="' + base + '" y2="' + base + '"/>';
        s += '<text x="' + mid.toFixed(1) + '" y="' + (base + 40) + '" text-anchor="middle" font-size="13" font-weight="600" style="fill:#1b2028">' + svgText(p.t) + '</text>';
        s += '<text x="' + mid.toFixed(1) + '" y="' + (base + 57) + '" text-anchor="middle" font-size="12">' + esc(p.s) + '</text>';
        if (pi < panels.length - 1) {
          x += pgap;
          s += '<line class="sep" x1="' + (x - pgap / 2) + '" x2="' + (x - pgap / 2) + '" y1="' + (top - 10) + '" y2="' + (H - 4) + '"/>';
        }
      });
      s += '<line class="axis" x1="' + axisW + '" x2="' + axisW + '" y1="' + top + '" y2="' + base + '"/>';
      s += legend(single ? Math.min(W - 8, xEnd + 190) : W - 8, 10);
      return { svg: s + '</svg>', h: H };
    }
    function legend(xr, yy) {
      const items = [];
      if (st.fam !== 'state') items.push(['decision', C.dec]);
      if (st.fam !== 'decision') items.push(['state', C.state]);
      let s = '', x = xr;
      for (let i = items.length - 1; i >= 0; i--) {
        const [lab, col] = items[i];
        const w = lab.length * 6.6 + 18;
        x -= w;
        s += '<rect x="' + x + '" y="' + (yy - 8) + '" width="10" height="10" fill="' + col + '"/><text x="' + (x + 14) + '" y="' + (yy + 1) + '" font-size="12">' + lab + '</text>';
        x -= 10;
      }
      return s;
    }
    function horizontal(panels, W, scale) {
      const rows = [];
      const cmp = st.cmp === 'base';
      panels.forEach(p => {
        rows.push({ k: 'panel', t: p.t + ', ' + p.s });
        p.g.forEach(([name, d, sv], gi) => {
          if (!cmp) { rows.push({ k: 'bar', label: name, segs: famVals(d, sv), mind: true }); return; }
          rows.push({ k: 'group', t: name });
          rows.push({ k: 'bar', label: 'MIND dictionary', segs: famVals(d, sv), mind: true });
          p.base.forEach(b => {
            if (b.zero) rows.push({ k: 'bar', label: b.n, segs: [], zero: true });
            else if (b.tot) rows.push(st.fam === 'both' ? { k: 'bar', label: b.n, segs: [[b.tot[gi], C.baseDec]], tot: true } : { k: 'bar', label: b.n, segs: [], na: true });
            else {
              const [bd, bs] = b.v[gi];
              const segs = st.fam === 'both' ? [[bd, C.baseDec], [bs, C.baseState]] : st.fam === 'decision' ? [[bd, C.baseDec]] : [[bs, C.baseState]];
              rows.push({ k: 'bar', label: b.n, segs, base: true });
            }
          });
        });
      });
      const hOf = r => (r.k === 'panel' ? 34 : Math.round((r.k === 'group' ? 24 : 22) * scale));
      const H = rows.reduce((a, r) => a + hOf(r), 0) + 34;
      const L = Math.min(cmp ? 190 : 120, W * 0.44), x0 = L + 8, x1 = Math.min(W - 64, x0 + 820);
      const longest = Math.max(40, ...rows.filter(r => r.k === 'bar').map(r => r.segs.reduce((a, [v]) => a + v, 0)));
      const vmax = Math.ceil(longest / 10) * 10, sx = v => x0 + v / vmax * (x1 - x0);
      const step = W < 500 && vmax > 40 ? 20 : 10, ticks = [];
      for (let t = 0; t <= vmax; t += step) ticks.push(t);
      let s = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Number of concepts named on held-out episodes">';
      let yy = 6;
      for (const t of ticks) s += '<line class="grid" x1="' + sx(t) + '" x2="' + sx(t) + '" y1="20" y2="' + (H - 22) + '"/><text x="' + sx(t) + '" y="' + (H - 6) + '" text-anchor="middle" font-size="11">' + t + '</text>';
      s += legend(Math.min(W - 4, x1 + 64), 12);
      rows.forEach(r => {
        const h = hOf(r);
        if (r.k === 'panel') s += '<text x="0" y="' + (yy + 26) + '" font-size="13" font-weight="600" style="fill:#1b2028">' + svgText(r.t) + '</text>';
        else if (r.k === 'group') s += '<text x="0" y="' + (yy + 17) + '" font-size="12.5" font-weight="500" style="fill:#1b2028">' + esc(r.t) + '</text>';
        else {
          const cy = yy + h / 2;
          s += '<text x="' + (cmp ? 12 : 0) + '" y="' + (cy + 4) + '" font-size="12"' + (r.mind ? ' style="fill:#1b2028"' : '') + '>' + esc(r.label) + '</text>';
          let x = x0;
          const bh = Math.round(12 * Math.min(scale, 1.4));
          r.segs.forEach(([v, col]) => {
            const w = sx(v) - x0;
            s += '<rect x="' + x.toFixed(1) + '" y="' + (cy - bh / 2) + '" width="' + Math.max(0, w).toFixed(1) + '" height="' + bh + '" fill="' + col + '"/>';
            x += w;
          });
          let lab;
          if (r.zero) lab = '0';
          else if (r.na) lab = 'not reported by family';
          else lab = r.segs.map(([v]) => v).join(' / ');
          s += '<text class="v" x="' + (x + 6).toFixed(1) + '" y="' + (cy + 4) + '"' + (r.na ? ' style="fill:#98a2ae"' : '') + '>' + lab + '</text>';
          s += '<line class="axis" x1="' + x0 + '" x2="' + x0 + '" y1="' + (cy - 9) + '" y2="' + (cy + 9) + '"/>';
        }
        yy += h;
      });
      s += '<text x="' + x1 + '" y="' + (H - 6) + '" font-size="11" text-anchor="start" dx="' + (step === 20 ? 10 : 14) + '">concepts</text>';
      if (st.fam === 'both') s += '<text x="0" y="' + (H - 6) + '" font-size="11">decision / state</text>';
      return { svg: s + '</svg>', h: H };
    }
    let booted = false;
    const stepper = new Stepper({
      root: fig, tabs, panels: [$('.step-panel', fig)], dur: 5200, order: cycle,
      show: i => {
        st.panel = ids[i];
        if (st.panel !== 'all') st.lastPanel = st.panel;
        if (st.panel === 'all' && st.cmp === 'base') { st.cmp = 'mind'; setPressed(fig, 'cmp', 'mind'); }
        draw(booted);
      }
    });
    booted = true;
    bindSeg(fig, 'fam', v => { st.fam = v; stepper.pause(); draw(true); });
    bindSeg(fig, 'cmp', v => {
      st.cmp = v; stepper.pause();
      if (v === 'base' && st.panel === 'all') { stepper.go(ids.indexOf(st.lastPanel), true); return; }
      draw(true);
    });
    redrawers.push(() => draw(false));
  }

  /* ---------------------------------------------------------------- gallery of the paper's concept figures */
  const GALLERY = [
    { src: 'extra/fig/fig_concepts.webp', full: 'assets/figures/fig_concepts.png', w: 2400, h: 1059,
      alt: 'Eight LIBERO-Spatial frames, each beside the concept its basis feature is named for, with held-out precision and recall.',
      cap: 'OpenVLA (LIBERO-Spatial): eight named basis features, each at the frame where it fires hardest on held-out episodes.' },
    { src: 'extra/fig/fig_patches.webp', full: 'assets/figures/fig_patches.png', w: 2400, h: 1479,
      alt: 'Four pairs of images: the patches where a basis feature fires on a held-out frame, and where the simulator puts the named object.',
      cap: 'OpenVLA: basis features named for objects. Left: patches where the feature fires. Right: where the simulator puts the object.' },
    { src: 'extra/fig/fig_concepts_robot.webp', full: 'assets/figures/fig_concepts_robot.png', w: 1579, h: 911,
      alt: 'Eight robot camera frames for the stove and cup tasks, each beside the concept its basis feature is named for.',
      cap: 'π<sub>0.5</sub> on the real robot: eight named basis features, each at the frame where it fires hardest on held-out attempts.' }
  ];
  function gallery() {
    const fig = $('#gallery'), stage = $('#gallery-stage'), caps = $('#gallery-caps');
    stage.innerHTML = GALLERY.map(g => '<a href="' + g.full + '" title="Open the figure at full size"><img loading="lazy" src="' + g.src + '" width="' + g.w + '" height="' + g.h + '" alt="' + esc(g.alt) + '"></a>').join('');
    caps.innerHTML = GALLERY.map((g, i) => '<figcaption><span class="fig-no">Figure 5.</span> ' + g.cap + ' <a href="' + g.full + '">Full size</a>.</figcaption>').join('');
    new Stepper({
      root: fig, tabs: $$('button[data-g]', fig), panels: [$('.step-panel', fig)], dur: 6500,
      show: i => { showInStack(stage, i); showInStack(caps, i); }
    });
  }

  /* ---------------------------------------------------------------- steering explorer */
  const STEER_PAPER = {
    libero_goal: { 'x+': ['0.06', '1.00', '0.06', '0.03', '12 cm'], 'y+': ['0.00', '0.97', '0.08', '0.01', '20 cm'],
      'y-': ['0.17', '1.00', '0.10', '0.06', '17 cm'], 'z+': ['0.14', '1.00', '0.10', '0.06', '22 cm'],
      'z-': ['0.19', '1.00', '0.11', '0.19', '21 cm'] },
    libero_object: { 'x+': ['0.16', '1.00', '0.21', '0.14', '14 cm'], 'y+': ['0.19', '1.00', '0.19', '0.26', '21 cm'],
      'z+': ['0.14', '1.00', '0.13', '0.11', '22 cm'] }
  };
  const WAY = { 'x+': 'forward', 'y+': 'to the left', 'y-': 'to the right', 'z+': 'up', 'z-': 'down' };
  function steering(D) {
    const fig = $('#steer-ex');
    const vb = $('#steer-base'), vc = $('#steer-clamp');
    const st = { suite: 'libero_goal', key: 'z+', path: true, step: 0 };
    const strip = $('#steer-strip'), pathCv = $('#steer-path'), share = $('#steer-share');
    const featsEl = $('#steer-feats');
    const player = new Player({ videos: [vc, vb], transport: $('#steer-transport'), root: fig, holdMs: 1400,
      onTime: s => { st.step = s; drawData(); } });
    const suite = () => D[st.suite];
    const run = k => suite().runs.find(r => r.key === k);
    const src = r => 'assets/' + (st.path ? r.video_path : r.video);
    const buildFeats = () => {
      const runs = suite().runs.filter(r => r.key !== 'base');
      if (!runs.find(r => r.key === st.key)) st.key = runs.find(r => r.key === 'z+') ? 'z+' : runs[0].key;
      featsEl.innerHTML = '<span class="seg-label">Clamp the basis feature named</span>' + runs.map(r =>
        '<button aria-pressed="' + (r.key === st.key) + '" data-feat="' + r.key + '">' + esc(plain(r.label)) + '</button>').join('');
    };
    const load = () => {
      const r = run(st.key), b = run('base');
      $('#steer-label-clamp').innerHTML = 'clamped: <b>' + esc(plain(r.label)) + '</b> (basis feature ' + r.feature + ')';
      $('#steer-label-base').innerHTML = '<b>no clamp</b>, same start and instruction';
      $('.dlabel', strip.parentElement).textContent = 'Steps of the clamped run that moved ' + WAY[st.key];
      player.load([src(r), src(b)], ['assets/' + r.poster, 'assets/' + b.poster], r.steps);
      const p = STEER_PAPER[st.suite][st.key];
      $('#steer-paper-head').textContent = 'In the paper, over six to eight starts';
      $('#steer-paper').innerHTML =
        '<tr class="mini-h"><td>share of steps that moved ' + WAY[st.key] + '</td><td></td></tr>' +
        '<tr><td>no clamp</td><td>' + p[0] + '</td></tr>' +
        '<tr class="hl"><td>this basis feature clamped</td><td>' + p[1] + '</td></tr>' +
        '<tr><td>other basis features clamped</td><td>' + p[2] + '</td></tr>' +
        '<tr><td>a random direction</td><td>' + p[3] + '</td></tr>' +
        '<tr><td>the arm is moved, in 20 steps, by</td><td>' + p[4] + '</td></tr>';
      drawData();
    };
    function drawData() {
      const r = run(st.key), b = run('base');
      if (!r) return;
      const n = r.on_side.length;
      const done = Math.min(st.step, n);
      // strip: one cell per step of the clamped run
      const { ctx, w } = setupCanvas(strip, 44);
      const cw = w / n;
      for (let i = 0; i < n; i++) {
        const x = i * cw;
        if (i < done) {
          ctx.fillStyle = r.on_side[i] ? C.dec : C.light;
          ctx.fillRect(x + 0.5, 6, Math.max(1, cw - 1.5), 22);
          if (!r.on_side[i]) { ctx.strokeStyle = C.rule; ctx.strokeRect(x + 1, 6.5, Math.max(1, cw - 2.5), 21); }
        } else {
          ctx.fillStyle = C.light; ctx.fillRect(x + 0.5, 15, Math.max(1, cw - 1.5), 4);
        }
      }
      ctx.fillStyle = C.grey; ctx.font = '11px ' + FONT; ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left'; ctx.fillText('step 0', 0, 42);
      ctx.textAlign = 'right'; ctx.fillText(String(n), w, 42);
      const k = r.on_side.slice(0, done).reduce((a, v) => a + v, 0);
      share.innerHTML = (done === 0 ? 'So far: none yet.' : 'So far: <b>' + k + ' of ' + done + '</b> steps (' + f2(k / done) + ').') +
        ' Whole run: <b>' + f2(r.share_named_way) + '</b>.';
      // hand paths, zoomed to the box that holds both, same scale on both axes (image coordinates 0 to 1)
      const S = pathCv.clientWidth || 128;
      const g = setupCanvas(pathCv, S).ctx;
      const all = b.hand_path.concat(r.hand_path);
      const xs = all.map(p => p[0]), ys = all.map(p => p[1]);
      const cx0 = (Math.min(...xs) + Math.max(...xs)) / 2, cy0 = (Math.min(...ys) + Math.max(...ys)) / 2;
      const span = Math.max(0.12, Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) * 1.3;
      const P = pt => [(pt[0] - cx0) / span * S + S / 2, (pt[1] - cy0) / span * S + S / 2];
      g.strokeStyle = C.light; g.lineWidth = 1;
      const gridStep = span > 0.5 ? 0.25 : 0.1;
      for (let v = Math.ceil((cx0 - span / 2) / gridStep) * gridStep; v < cx0 + span / 2; v += gridStep) { const X = P([v, 0])[0]; g.beginPath(); g.moveTo(X, 0); g.lineTo(X, S); g.stroke(); }
      for (let v = Math.ceil((cy0 - span / 2) / gridStep) * gridStep; v < cy0 + span / 2; v += gridStep) { const Y = P([0, v])[1]; g.beginPath(); g.moveTo(0, Y); g.lineTo(S, Y); g.stroke(); }
      const drawPath = (path, col, upto, lw) => {
        g.strokeStyle = col; g.lineWidth = lw; g.lineJoin = 'round'; g.lineCap = 'round';
        g.globalAlpha = 0.22; g.beginPath(); path.forEach((pt, i) => { const [x, y] = P(pt); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke();
        g.globalAlpha = 1; g.beginPath();
        for (let i = 0; i <= Math.min(upto, path.length - 1); i++) { const [x, y] = P(path[i]); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
        g.stroke();
        const [cx, cy] = P(path[Math.min(upto, path.length - 1)]);
        g.fillStyle = col; g.beginPath(); g.arc(cx, cy, 3.2, 0, 7); g.fill();
      };
      drawPath(b.hand_path, C.grey, st.step, 1.6);
      drawPath(r.hand_path, C.dec, st.step, 2.2);
    }
    bindSeg(fig, 'suite', v => { st.suite = v; buildFeats(); load(); });
    featsEl.addEventListener('click', e => {
      const b = e.target.closest('button[data-feat]'); if (!b) return;
      st.key = b.dataset.feat; setPressed(featsEl, 'feat', st.key); load();
    });
    bindSeg(fig, 'path', v => { st.path = v === '1'; player.swapSources([src(run(st.key)), src(run('base'))]); });
    buildFeats(); load();
    redrawers.push(drawData);
  }

  /* ---------------------------------------------------------------- failure monitor explorer */
  const CAT = { reached_no_grasp: 'reached the object, never grasped it', grasped_dropped: 'grasped the object, then dropped it' };
  const catName = k => (k ? (CAT[k] || k.replace(/_/g, ' ')) : 'none');
  const THIS_ATTEMPT = 17;
  function monitor(D) {
    const fig = $('#mon'), cv = $('#mon-canvas'), video = $('#mon-video');
    const eps = D.episodes;
    const st = { ep: Math.max(0, eps.findIndex(e => e.init === THIS_ATTEMPT)), mon: 'named', truth: true, step: 0 };
    const dec = D.labels.filter(l => l.family === 'decision'), sta = D.labels.filter(l => l.family !== 'decision');
    const epsEl = $('#mon-eps');
    epsEl.innerHTML = '<span class="seg-label">Held-out start</span>' + eps.map((e, i) =>
      '<button aria-pressed="' + (i === st.ep) + '" data-ep="' + i + '">' + e.init + '<span class="o">' + (e.success ? 'succeeds' : 'fails') + (e.init === THIS_ATTEMPT ? ', this attempt' : '') + '</span></button>').join('');
    // the five attempts side by side, for the margin
    if ($('#mon-summary')) $('#mon-summary').innerHTML = '<tr class="mini-h"><td>start</td><td>named alarm</td><td>dense alarm</td><td>onset</td></tr>' +
      eps.map(e => '<tr' + (e.init === THIS_ATTEMPT ? ' class="hl"' : '') + '><td>' + e.init + ', ' + (e.success ? 'succeeds' : 'fails') + '</td><td>' +
        (e.alarm == null ? 'none' : e.alarm) + '</td><td>' + (e.dense_alarm == null ? 'none' : e.dense_alarm) + '</td><td>' + (e.onset == null ? 'none' : e.onset) + '</td></tr>').join('');
    const player = new Player({ videos: [video], transport: $('#mon-transport'), root: fig, holdMs: 1800,
      onTime: s => { st.step = s; draw(); side(); } });
    const ep = () => eps[st.ep];
    /* index of the last score at or before a simulator step */
    const idxAt = (e, step) => { let i = 0; const ss = e.score_steps; while (i + 1 < ss.length && ss[i + 1] <= step) i++; return i; };
    const alarmOf = e => (st.mon === 'named' ? e.alarm : e.dense_alarm);
    const load = () => {
      const e = ep();
      player.load(['assets/' + e.video], ['assets/' + e.poster], e.frames);
      $('#mon-log').innerHTML = e.notes.length ? e.notes.map(n => '<li data-s="' + n.step + '"' + (n.step === e.alarm ? ' class="at-alarm"' : '') + '><button type="button" title="Jump to step ' + n.step + '"><span class="s">step ' + n.step + '</span><span>' + esc(n.note) +
        (n.step === e.alarm ? ' <span class="tag">(at the alarm)</span>' : n.final ? ' <span class="tag">(last note)</span>' : '') + '</span></button></li>').join('')
        : '<li class="none">None. The named monitor raises no alarm in this attempt, and the attempt succeeds.</li>';
      side(); draw();
    };
    $('#mon-log').addEventListener('click', ev => {
      const li = ev.target.closest('li[data-s]'); if (li) player.seekStep(+li.dataset.s);
    });
    function side() {
      const e = ep(), s = st.step, i = idxAt(e, s);
      const score = st.mon === 'named' ? e.score : e.dense_score, thr = st.mon === 'named' ? e.threshold : e.dense_threshold;
      const a = alarmOf(e);
      const facts = '<div><dt>Simulator step</dt><dd>' + s + ' of ' + e.steps + '</dd></div>' +
        '<div><dt>Failure score</dt><dd>' + score[i].toFixed(2).replace('-', '\u2212') + ' <span class="sub">threshold ' + thr + '</span></dd></div>' +
        '<div><dt>Alarm</dt><dd' + (a != null && s >= a ? ' class="bad"' : '') + '>' + (a != null ? 'step ' + a : 'none') + '</dd></div>' +
        '<div><dt>Failure onset</dt><dd>' + (e.onset != null ? 'step ' + e.onset : 'none') + '</dd></div>';
      const fEl = $('#mon-facts'); if (fEl._h !== facts) { fEl.innerHTML = facts; fEl._h = facts; }
      const latest = e.notes.filter(n => n.step <= s).pop() || null;
      let h;
      if (st.mon === 'dense') {
        h = (a == null ? '<b>Dense monitor: no alarm in this attempt.</b> ' : s < a ? '<b>Dense monitor: no alarm yet.</b> It fires at step ' + a + '. '
          : '<b class="alarm">Dense monitor: alarm at step ' + a + '.</b> ' + (e.success ? 'This attempt succeeds, so it is a false alarm. ' : '')) +
          'The inputs of the dense monitor have no names, so its alarm comes with no concepts and no note. The notes below belong to the named monitor.';
      } else if (e.alarm == null) {
        h = '<b>No alarm in this attempt' + (e.success ? ', which succeeds' : '') + '.</b> The language model writes no note.';
      } else if (s < e.alarm) {
        h = '<b>No alarm yet.</b> ' + (latest ? 'The latest note was written at step ' + latest.step + '. ' : 'The first note is written at step ' + e.notes[0].step + '. ') +
          'The alarm fires at step ' + e.alarm + (e.onset != null ? ', and the simulator marks the failure onset at step ' + e.onset : '') + '.';
      } else {
        h = '<b class="alarm">Alarm at step ' + e.alarm + '.</b>' + (e.onset != null ? ' The simulator marks the failure onset at step ' + e.onset + '.' : '');
      }
      const box = $('#mon-note');
      if (box._h !== h) { box.innerHTML = h; box._h = h; }
      $$('#mon-log li[data-s]').forEach(li => {
        const ls = +li.dataset.s;
        li.classList.toggle('future', ls > s);
        li.classList.toggle('cur', !!latest && ls === latest.step);
      });
    }
    let layout = null;
    function draw() {
      const e = ep();
      const W = cv.clientWidth || cv.parentElement.clientWidth;
      const narrow = W < 520;
      const rowH = 15, headH = 20, gap = 8, scoreH = narrow ? 96 : 112, axisH = 28;
      const H = headH + dec.length * rowH + gap + headH + sta.length * rowH + 18 + scoreH + axisH;
      const { ctx } = setupCanvas(cv, H);
      const L = narrow ? 138 : 168, x0 = L + 6, x1 = W - 10;
      const T = e.steps, sx = s => x0 + s / T * (x1 - x0);
      const n = e.score_steps.length;
      /* fires and truth index score_steps; an interval that runs to the end closes at the last step */
      const stepOf = j => (j < n ? e.score_steps[j] : T);
      ctx.textBaseline = 'middle';
      const curI = idxAt(e, st.step);
      let y = 0;
      const rows = (list, fam, title) => {
        ctx.fillStyle = famColor(fam); ctx.font = '600 12px ' + FONT; ctx.textAlign = 'left';
        ctx.fillText(title, 0, y + headH / 2 + 1);
        y += headH;
        for (const l of list) {
          const cy = y + rowH / 2;
          ctx.strokeStyle = C.light; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(x0, cy + 0.5); ctx.lineTo(x1, cy + 0.5); ctx.stroke();
          if (st.truth && e.truth[l.key]) {
            ctx.fillStyle = fam === 'decision' ? 'rgba(47,111,173,0.16)' : 'rgba(31,122,107,0.16)';
            for (const [a, b] of e.truth[l.key]) ctx.fillRect(sx(stepOf(a)), y + 1, Math.max(1, sx(stepOf(b)) - sx(stepOf(a))), rowH - 2);
          }
          ctx.fillStyle = famColor(fam);
          let onNow = false;
          for (const [a, b] of e.fires[l.key] || []) {
            ctx.fillRect(sx(stepOf(a)), cy - 4, Math.max(1.2, sx(stepOf(b)) - sx(stepOf(a))), 8);
            if (curI >= a && curI < b) onNow = true;
          }
          ctx.textAlign = 'right';
          ctx.font = (onNow ? '600 ' : '') + (narrow ? '10.5px ' : '12px ') + FONT;
          ctx.fillStyle = onNow ? famColor(fam) : C.fig;
          ctx.fillText(plain(l.label), L - 4, cy + 1);
          y += rowH;
        }
      };
      rows(dec, 'decision', 'decision concepts');
      y += gap;
      rows(sta, 'state', 'state concepts');
      y += 18;
      // score
      const score = st.mon === 'named' ? e.score : e.dense_score, thr = st.mon === 'named' ? e.threshold : e.dense_threshold;
      let lo = Math.min(...score, thr), hi = Math.max(...score, thr);
      const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
      const scoreY = y;                                  // top of the score plot; y moves on below
      const sy = v => scoreY + scoreH - (v - lo) / (hi - lo) * scoreH;
      ctx.strokeStyle = C.fig; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x0, y + scoreH + 0.5); ctx.lineTo(x1, y + scoreH + 0.5); ctx.stroke();
      ctx.setLineDash([4, 3]); ctx.strokeStyle = C.grey;
      ctx.beginPath(); ctx.moveTo(x0, sy(thr)); ctx.lineTo(x1, sy(thr)); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = C.grey; ctx.font = '11px ' + FONT; ctx.textAlign = 'right';
      ctx.fillText('threshold ' + thr, L - 4, sy(thr));
      ctx.strokeStyle = C.ink; ctx.lineWidth = 1.5; ctx.lineJoin = 'round';
      ctx.beginPath(); score.forEach((v, j) => { const X = sx(e.score_steps[j]), Y = sy(v); if (j) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); }); ctx.stroke();
      ctx.textAlign = 'left'; ctx.fillStyle = C.ink; ctx.font = '600 12px ' + FONT;
      ctx.fillText('failure score', 0, y + 8);
      ctx.font = '11px ' + FONT; ctx.fillStyle = C.grey;
      ctx.fillText(st.mon === 'named' ? 'named basis features' : 'dense activation', 0, y + 23);
      const scoreTop = y;
      y += scoreH;
      // onset (grey, dashed) and alarm (red)
      const a = alarmOf(e);
      if (e.onset != null) {
        const X = Math.round(sx(e.onset)) + 0.5;
        ctx.setLineDash([3, 3]); ctx.strokeStyle = C.grey; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(X, headH); ctx.lineTo(X, y); ctx.stroke(); ctx.setLineDash([]);
        const left = a != null && e.onset < a;
        ctx.fillStyle = C.grey; ctx.textAlign = left ? 'right' : 'left'; ctx.font = '11px ' + FONT;
        ctx.fillText('onset ' + e.onset, left ? X - 4 : X + 4, scoreTop + 7);
      }
      if (a != null) {
        const X = Math.round(sx(a)) + 0.5;
        ctx.strokeStyle = C.alarm; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(X, headH); ctx.lineTo(X, y); ctx.stroke();
        const left = e.onset == null ? false : a <= e.onset;
        ctx.fillStyle = C.alarm; ctx.textAlign = left ? 'right' : 'left'; ctx.font = '600 11px ' + FONT;
        ctx.fillText('alarm ' + a, left ? X - 4 : X + 4, scoreTop + 7);
        ctx.beginPath(); ctx.arc(X, sy(score[idxAt(e, a)]), 3.5, 0, 7); ctx.fill();
      }
      // veil over what has not been played yet, and the playhead
      const px = sx(st.step);
      ctx.fillStyle = VEIL;
      ctx.fillRect(px, 0, x1 - px + 4, y);
      ctx.strokeStyle = C.ink; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(px) + 0.5, 0); ctx.lineTo(Math.round(px) + 0.5, y + 4); ctx.stroke();
      // axis
      ctx.fillStyle = C.fig; ctx.font = '11px ' + FONT; ctx.textAlign = 'center';
      for (let t = 0; t <= T; t += 40) {
        ctx.fillRect(Math.round(sx(t)), y, 1, 4);
        ctx.fillText(String(t), sx(t), y + 13);
      }
      ctx.textAlign = 'left'; ctx.fillText('simulator step', 0, y + 13);
      layout = { x0, x1, T };
    }
    cv.addEventListener('click', ev => {
      if (!layout) return;
      const r = cv.getBoundingClientRect(), x = ev.clientX - r.left;
      if (x < layout.x0 - 4) return;
      const s = Math.round((x - layout.x0) / (layout.x1 - layout.x0) * layout.T);
      player.seekStep(Math.max(0, Math.min(layout.T, s)));
    });
    epsEl.addEventListener('click', ev => {
      const b = ev.target.closest('button[data-ep]'); if (!b) return;
      st.ep = +b.dataset.ep; setPressed(epsEl, 'ep', st.ep); load();
    });
    bindSeg(fig, 'mon', v => { st.mon = v; side(); draw(); });
    bindSeg(fig, 'truth', v => { st.truth = v === '1'; draw(); });
    load();
    redrawers.push(draw);
  }

  /* ---------------------------------------------------------------- Figure 11: the notes of this attempt */
  function notes(D) {
    const fig = $('#notes-fig'), tabsEl = $('#notes-tabs'), stills = $('#notes-stills'), read = $('#notes-read');
    const e = D.episodes.find(x => x.init === THIS_ATTEMPT);
    if (!e || !e.notes.length) { fig.hidden = true; return; }
    const when = n => (n.step === e.alarm ? 'Simulator step ' + n.step + ' of ' + e.steps + ': the alarm fires'
      : n.step < e.alarm ? 'Simulator step ' + n.step + ' of ' + e.steps + ', before the alarm'
      : 'Simulator step ' + n.step + ' of ' + e.steps + (n.final ? ', the last note' : ', after the alarm'));
    tabsEl.innerHTML = e.notes.map((n, i) => '<button role="tab" aria-selected="' + (i === 0) + '" data-note="' + i + '">Step ' + n.step +
      (n.step === e.alarm ? ', the alarm' : n.final ? ', the last note' : '') + '</button>').join('');
    stills.innerHTML = e.notes.map(n => '<img loading="lazy" width="800" height="450" src="extra/notes/butter17_wide_step' + String(n.step).padStart(3, '0') +
      '.jpg" alt="The scene at simulator step ' + n.step + ' of this attempt">').join('');
    read.innerHTML = e.notes.map(n => '<div><p class="notes-when' + (n.step === e.alarm ? ' alarm' : '') + '">' + when(n) + '</p><blockquote>“' + esc(n.note) + '”</blockquote></div>').join('');
    new Stepper({
      root: fig, tabs: $$('button[data-note]', tabsEl), panels: [$('.step-panel', fig)], dur: 6000,
      show: i => { showInStack(stills, i); showInStack(read, i); }
    });
  }

  /* ---------------------------------------------------------------- real robot explorer */
  function robot(D) {
    const fig = $('#rob'), cv = $('#rob-canvas'), video = $('#rob-video'), attsEl = $('#rob-atts');
    const st = { task: 'stove_pot', att: 0, step: 0, rate: 2 };
    const player = new Player({ videos: [video], transport: $('#rob-transport'), root: fig, holdMs: 1500, rate: st.rate,
      onTime: s => { st.step = s; draw(); side(); } });
    const T = () => D[st.task];
    const A = () => T().attempts[st.att];
    const ordered = () => {
      const f = T().features;
      return f.filter(x => x.family === 'decision').concat(f.filter(x => x.family !== 'decision'));
    };
    const doneText = a => (a.subgoals_done === a.of_subgoals ? 'both steps done' : a.subgoals_done + ' of ' + a.of_subgoals + ' steps done');
    const buildAtts = () => {
      attsEl.innerHTML = '<span class="seg-label">Held-out attempt</span>' + T().attempts.map((a, i) =>
        '<button aria-pressed="' + (i === st.att) + '" data-att="' + i + '">' + a.id + '<span class="o">' + doneText(a) + '</span></button>').join('');
    };
    const load = () => {
      const a = A();
      player.load(['assets/' + a.video], ['assets/' + a.poster], a.steps);
      side(); draw();
    };
    function side() {
      const t = T(), a = A();
      const on = ordered().filter(f => (a.fires[String(f.feature)] || []).some(([s, e]) => st.step >= s && st.step < e));
      const onHtml = on.length ? on.map(f => '<span class="' + (f.family === 'decision' ? 'c-dec' : 'c-state') + '">' + esc(plain(f.label)) + '</span>').join(', ') : '<span style="color:#98a2ae">none at this step</span>';
      const h = '<dt>Instruction</dt><dd>“' + esc(t.instruction) + '”</dd>' +
        '<dt>Outcome</dt><dd' + (a.subgoals_done < a.of_subgoals ? ' class="bad"' : '') + '>' + esc(a.outcome) + ' (' + a.subgoals_done + ' of ' + a.of_subgoals + ')</dd>' +
        '<dt>Robot step</dt><dd>' + st.step + ' of ' + (a.steps - 1) + ', shown at ' + st.rate + '×</dd>' +
        '<dt>On now</dt><dd class="on-now">' + onHtml + '</dd>';
      const el = $('#rob-facts'); if (el._h !== h) { el.innerHTML = h; el._h = h; }
    }
    let layout = null;
    function draw() {
      const a = A(), feats = ordered();
      const W = cv.clientWidth || cv.parentElement.clientWidth;
      const narrow = W < 520;
      const nd = feats.filter(f => f.family === 'decision').length;
      const rowH = narrow ? 34 : (feats.length <= 8 ? 26 : 19), headH = 22, gap = 8, axisH = 28;
      const H = headH * 2 + gap + feats.length * rowH + axisH;
      const { ctx } = setupCanvas(cv, H);
      const numW = 46;                                   // one column each for precision and recall
      const L = narrow ? 0 : 176, x0 = L + (narrow ? 0 : 8), x1 = narrow ? W - 8 : W - 2 * numW - 10;
      const N = a.steps, sx = s => x0 + s / N * (x1 - x0);
      let y = 0;
      const texts = [];
      ctx.textBaseline = 'middle';
      const group = (list, fam, title, first) => {
        ctx.fillStyle = famColor(fam); ctx.font = '600 12px ' + FONT; ctx.textAlign = 'left';
        ctx.fillText(title, 0, y + headH / 2 + 1);
        if (first) {
          ctx.fillStyle = C.grey; ctx.font = '11px ' + FONT; ctx.textAlign = 'right';
          if (narrow) ctx.fillText('held-out precision, recall', W - 8, y + headH / 2 + 1);
          else { ctx.fillText('precision', W - numW - 4, y + headH / 2 + 1); ctx.fillText('recall', W, y + headH / 2 + 1); }
        }
        y += headH;
        for (const f of list) {
          const trackY = narrow ? y + rowH - 9 : y + rowH / 2;
          ctx.strokeStyle = C.light; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(x0, trackY + 0.5); ctx.lineTo(x1, trackY + 0.5); ctx.stroke();
          ctx.fillStyle = famColor(fam);
          let onNow = false;
          for (const [s, e] of a.fires[String(f.feature)] || []) {
            ctx.fillRect(sx(s), trackY - (narrow ? 4 : 5), Math.max(1.5, sx(e) - sx(s)), narrow ? 8 : 10);
            if (st.step >= s && st.step < e) onNow = true;
          }
          const p = f2(f.precision), r = f2(f.recall);
          const yy = y, col = onNow ? famColor(fam) : C.fig, bold = onNow;
          texts.push(() => {
            ctx.textAlign = 'left';
            ctx.font = (bold ? '600 ' : '') + '12px ' + FONT;
            ctx.fillStyle = col;
            if (narrow) {
              ctx.fillText(plain(f.label), 0, yy + 9);
              ctx.font = '11px ' + FONT; ctx.fillStyle = C.grey; ctx.textAlign = 'right';
              ctx.fillText(p + ', ' + r, W - 8, yy + 9);
            } else {
              ctx.fillText(plain(f.label), 0, trackY + 1);
              ctx.font = '12px ' + FONT; ctx.fillStyle = C.fig; ctx.textAlign = 'right';
              ctx.fillText(p, W - numW - 4, trackY + 1); ctx.fillText(r, W, trackY + 1);
            }
          });
          y += rowH;
        }
      };
      group(feats.slice(0, nd), 'decision', 'decision concepts', true);
      y += gap;
      group(feats.slice(nd), 'state', 'state concepts', false);
      const px = sx(st.step);
      ctx.fillStyle = VEIL; ctx.fillRect(px, headH, x1 - px + 2, y - headH);
      ctx.strokeStyle = C.ink; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(px) + 0.5, headH - 4); ctx.lineTo(Math.round(px) + 0.5, y + 4); ctx.stroke();
      if (narrow) { ctx.fillStyle = '#fff'; let ry = headH; feats.forEach((f, k) => { if (k === nd) ry += gap + headH; ctx.fillRect(0, ry, W, 18); ry += rowH; }); }
      texts.forEach(fn => fn());
      ctx.strokeStyle = C.fig; ctx.beginPath(); ctx.moveTo(x0, y + 0.5); ctx.lineTo(x1, y + 0.5); ctx.stroke();
      ctx.fillStyle = C.fig; ctx.font = '11px ' + FONT; ctx.textAlign = 'center';
      const every = N > 700 ? 200 : 100;
      for (let t = narrow ? every : 0; t <= N; t += every) { ctx.fillRect(Math.round(sx(t)), y, 1, 4); ctx.fillText(String(t), sx(t), y + 13); }
      ctx.textAlign = 'left'; ctx.fillText(narrow ? '0, robot step' : 'robot step', 0, y + 13);
      layout = { x0, x1, N };
    }
    cv.addEventListener('click', ev => {
      if (!layout) return;
      const r = cv.getBoundingClientRect(), x = ev.clientX - r.left;
      if (x < layout.x0 - 4 || x > layout.x1 + 4) return;
      player.seekStep(Math.max(0, Math.min(layout.N - 1, Math.round((x - layout.x0) / (layout.x1 - layout.x0) * layout.N))));
    });
    bindSeg(fig, 'task', v => { st.task = v; st.att = 0; buildAtts(); load(); });
    attsEl.addEventListener('click', ev => {
      const b = ev.target.closest('button[data-att]'); if (!b) return;
      st.att = +b.dataset.att; setPressed(attsEl, 'att', st.att); load();
    });
    bindSeg(fig, 'rate', v => { st.rate = +v; player.setRate(st.rate); side(); });
    buildAtts(); load();
    redrawers.push(draw);
  }

  /* ---------------------------------------------------------------- LingBot clips */
  const LB = {
    click_bell: { ar: '1100 / 496', name: 'click the bell (click_bell)', a: ['click_bell_success_ep120.mp4', 'Success', 120], b: ['click_bell_failure_ep130.mp4', 'Failure', 130] },
    lift_pot: { ar: '1100 / 748', name: 'lift the pot (lift_pot)', a: ['lift_pot_success_ep121.mp4', 'Success', 121], b: ['lift_pot_failure_ep120.mp4', 'Failure', 120] }
  };
  function lingbot() {
    const fig = $('#lb'), va = $('#lb-a'), vb = $('#lb-b');
    const set = k => {
      const t = LB[k];
      [[va, t.a, '#lb-a-cap'], [vb, t.b, '#lb-b-cap']].forEach(([v, [file, out, ep], cap]) => {
        v.style.aspectRatio = t.ar;
        v.src = 'assets/video/lingbot/' + file;
        v.setAttribute('aria-label', 'LingBot-VLA, ' + t.name + ', held-out episode ' + ep + ', ' + out.toLowerCase());
        $(cap).innerHTML = '<b>' + out + '.</b> LingBot-VLA, ' + t.name + ', held-out episode ' + ep + '. <a href="assets/video/lingbot/' + file + '">Open the clip at full size</a>.';
        v._userPaused = false;
        if (v._visible && !REDUCED) safePlay(v);
      });
    };
    [va, vb].forEach(v => {
      v.addEventListener('click', () => { if (v.paused) { v._userPaused = false; safePlay(v); } else { v._userPaused = true; v.pause(); } });
      onVisible(v, vis => { v._visible = vis; if (vis && !v._userPaused && !REDUCED) safePlay(v); else if (!vis) v.pause(); });
    });
    bindSeg(fig, 'lb', set);
    set('click_bell');
  }

  /* ---------------------------------------------------------------- BibTeX copy */
  function bibtex() {
    const btn = $('#bib-copy'), pre = $('#bib-text');
    btn.addEventListener('click', async () => {
      const text = pre.textContent;
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {
        const r = document.createRange(); r.selectNodeContents(pre);
        const s = getSelection(); s.removeAllRanges(); s.addRange(r);
        try { ok = document.execCommand('copy'); } catch (e2) { ok = false; }
      }
      btn.textContent = ok ? 'copied' : 'select and copy';
      setTimeout(() => { btn.textContent = 'copy'; }, 1600);
    });
  }

  /* ---------------------------------------------------------------- boot */
  function boot() {
    $$('video[data-autoplay]').forEach(loopClip);
    $$('.scrollx, .table-wrap').forEach(el => el.insertAdjacentHTML('afterend', '<p class="scroll-hint">This figure scrolls sideways.</p>'));
    outline(); overview(); method(); toy(); namesChart(); gallery(); lingbot(); bibtex();
    const j = (p, tries = 3) => fetch(p).then(r => { if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); })
      .catch(err => { if (tries > 1) return new Promise(res => setTimeout(res, 400)).then(() => j(p, tries - 1)); throw err; });
    Promise.all([j('assets/data/steering.json'), j('assets/data/detection_openvla.json'), j('assets/data/robot_pi05.json')])
      .then(([s, d, r]) => {
        steering(s); monitor(d); notes(d); robot(r);
        window.__mindReady = true;
      })
      .catch(err => { console.error('MIND page: data failed to load', err); });
    window.__mindSteppers = steppers;
    let raf = 0;
    const redraw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => redrawers.forEach(f => f())); };
    window.addEventListener('resize', redraw);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(redraw);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
