// The Bar: the room. One painted image with light, weather and air laid over it.
// Everything is placed from room.json, in pixels of the 1672x941 art.
//
// window.bar is the handle the music layer will drive:
//   bar.stage   0..1  stage lights (0.15 between songs, 1 during a loud section)
//   bar.energy  0..1  how much the room lifts with the music

(async () => {
  const CELL = 4;              // one lighting block = 4 art pixels
  const FPS = 16;              // stepped on purpose, smooth motion looks wrong on pixel art
  const LEVELS = 11;           // brightness steps in the light map
  const HAZE = 0.16;

  const params = new URLSearchParams(location.search);
  const debug = params.has("debug");
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const bar = (window.bar = { stage: 0.8, energy: 0 });

  const room = await (await fetch("room.json")).json();
  const load = (src, tries = 4) => new Promise((ok, no) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => (tries > 1 ? setTimeout(() => load(src, tries - 1).then(ok, no), 1500) : no(new Error("couldn't load " + src)));
    i.src = src;
  });
  const [base, pink, teal] = await Promise.all(
    ["art/room_master.png", ...(room.windows.length ? ["art/window_pink.png", "art/window_teal.png"] : [])].map(load)
  );
  if (room.title) document.title = room.title;
  if (room.description) document.getElementById("room").setAttribute("aria-label", room.description);

  const [W, H] = room.size;
  const LW = Math.ceil(W / CELL), LH = Math.ceil(H / CELL);
  const canvas = document.getElementById("room");
  const ctx = canvas.getContext("2d");
  const makeLayer = (w, h) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const x = c.getContext("2d", { willReadFrequently: false });
    x.imageSmoothingEnabled = false;
    return [c, x];
  };

  const fit = () => {
    canvas.classList.toggle("crisp", canvas.getBoundingClientRect().width >= W);
  };
  addEventListener("resize", fit); fit();
  ctx.imageSmoothingEnabled = false;

  // ---- small noise helpers --------------------------------------------------
  const hash = (n) => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };
  const smooth = (t) => t * t * (3 - 2 * t);
  const noise1 = (t) => {
    const i = Math.floor(t), f = t - i;
    return hash(i) + (hash(i + 1) - hash(i)) * smooth(f);
  };

  // Tileable fractal noise for the haze.
  const NW = 256, NH = 128;
  const hazeField = new Float32Array(NW * NH);
  for (const [cells, weight] of [[6, 0.55], [12, 0.3], [24, 0.15]]) {
    const cellsY = Math.max(3, cells >> 1);
    const grid = (x, y) => hash(((x % cells) + cells) % cells * 57 + ((y % cellsY) + cellsY) % cellsY * 131 + cells);
    for (let y = 0; y < NH; y++) for (let x = 0; x < NW; x++) {
      const gx = (x / NW) * cells, gy = (y / NH) * cellsY;
      const ix = Math.floor(gx), iy = Math.floor(gy);
      const fx = smooth(gx - ix), fy = smooth(gy - iy);
      const a = grid(ix, iy), b = grid(ix + 1, iy), c = grid(ix, iy + 1), d = grid(ix + 1, iy + 1);
      hazeField[x + y * NW] += weight * (a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy);
    }
  }
  const hazeAt = (x, y) => {
    const i = ((Math.floor(x) % NW) + NW) % NW, j = ((Math.floor(y) % NH) + NH) % NH;
    return hazeField[i + j * NW];
  };

  // ---- precomputed light shapes ----------------------------------------------
  const lights = room.lights.map((l, n) => {
    const color = room.colors[l.color];
    const cx = l.x / CELL, cy = l.y / CELL, rad = l.r / CELL, core = (l.core || 0) / CELL;
    const SQUASH = 1.28;     // the floor is seen at an angle, so pools are wider than tall
    const x0 = Math.max(0, Math.floor(cx - rad)), x1 = Math.min(LW - 1, Math.ceil(cx + rad));
    const y0 = Math.max(0, Math.floor(cy - rad / SQUASH)), y1 = Math.min(LH - 1, Math.ceil(cy + rad / SQUASH));
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const pool = new Float32Array(w * h), glow = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = x + x0 + 0.5 - cx, dy = (y + y0 + 0.5 - cy) * SQUASH;
      const d = Math.hypot(dx, dy);
      const p = Math.max(0, 1 - d / rad);
      pool[x + y * w] = p * p * (2 - p);
      if (core) { const g = Math.max(0, 1 - d / core); glow[x + y * w] = g * g; }
    }
    return { ...l, color, x0, y0, w, h, pool, glow, seed: n * 17.3 + 3.1 };
  });

  // The beam from the rigging down to the mic, added to the haze.
  const beam = new Float32Array(LW * LH);
  {
    const b = room.beam || { top: 0, bottom: 0 };
    for (let y = Math.floor(b.top / CELL); y < b.bottom / CELL; y++) {
      const t = (y * CELL - b.top) / (b.bottom - b.top);
      const half = (b.topWidth + (b.bottomWidth - b.topWidth) * t) / 2 / CELL;
      const fade = (1 - t * 0.55) * Math.min(1, t * 6);
      for (let x = Math.floor(b.x / CELL - half); x <= b.x / CELL + half; x++) {
        const e = 1 - Math.abs(x + 0.5 - b.x / CELL) / half;
        if (e > 0) beam[x + y * LW] = Math.min(1, e * 2.2) * fade;
      }
    }
  }

  // Ordered dither keeps the steps between light levels looking hand-pixeled.
  const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => v / 16 - 0.47);

  const [lightC, lightX] = makeLayer(LW, LH);
  const [airC, airX] = makeLayer(LW, LH);
  const lightImg = lightX.createImageData(LW, LH);
  const airImg = airX.createImageData(LW, LH);
  const R = new Float32Array(LW * LH), G = new Float32Array(LW * LH), B = new Float32Array(LW * LH);
  const GR = new Float32Array(LW * LH), GG = new Float32Array(LW * LH), GB = new Float32Array(LW * LH);

  const clamp = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

  // ---- neon ------------------------------------------------------------------
  const neonLevel = {
    pink: (t) => 0.62 + 0.3 * Math.sin(t * 0.55) + 0.1 * (noise1(t * 7) - 0.5),
    teal: (t) => 0.58 + 0.3 * Math.sin(t * 0.37 + 2.1) + 0.1 * (noise1(t * 6 + 40) - 0.5),
  };

  // ---- lights ----------------------------------------------------------------
  function lampLevel(l, t) {
    if (l.neon) return neonLevel[l.neon](t);
    let v = 1 - (l.amp || 0) * (noise1(t * 1.3 + l.seed) * 0.7 + noise1(t * 9 + l.seed) * 0.5);
    if (l.faulty) {
      // One bad sconce: every so often it stutters.
      const slot = Math.floor(t / 11);
      const when = hash(slot + 9) * 8;
      const dt = t - slot * 11 - when;
      if (dt > 0 && dt < 1.1 && hash(slot + 4) > 0.3) v *= Math.floor(t * 16) % 3 === 0 ? 0.3 : 0.85;
    }
    if (l.stage) v *= bar.stage;
    return v * (1 + bar.energy * 0.12);
  }

  function renderLight(t) {
    R.fill(room.ambient[0]); G.fill(room.ambient[1]); B.fill(room.ambient[2]);
    GR.fill(0); GG.fill(0); GB.fill(0);
    if (room.sky) {
      // Open air above the skyline line: the lamps' darkness doesn't reach it.
      const rows = Math.ceil(room.sky.below / CELL);
      for (let i = 0; i < rows * LW; i++) { R[i] = 1; G[i] = 1; B[i] = 1; }
    }

    for (const l of lights) {
      const v = lampLevel(l, t) * l.power;
      const [cr, cg, cb] = l.color;
      for (let y = 0; y < l.h; y++) {
        let i = l.x0 + (l.y0 + y) * LW, s = y * l.w;
        for (let x = 0; x < l.w; x++, i++, s++) {
          const p = l.pool[s];
          if (p) {
            const a = p * v;
            R[i] += cr * a; G[i] += cg * a; B[i] += cb * a;
            const g = l.glow[s];
            if (g) { const c = g * v * 0.62; GR[i] += cr * c; GG[i] += cg * c * 0.9; GB[i] += cb * c * 0.7; }
          }
        }
      }
    }

    const ld = lightImg.data, ad = airImg.data;
    const drift1 = t * 2.2, drift2 = -t * 1.3;
    const beamLevel = bar.stage * (0.2 + bar.energy * 0.08);
    const step = LEVELS - 1;
    for (let y = 0, i = 0, o = 0; y < LH; y++) {
      for (let x = 0; x < LW; x++, i++, o += 4) {
        const d = BAYER[(x & 3) + ((y & 3) << 2)] * 0.7;
        ld[o]     = 255 * clamp(Math.floor(R[i] * step + d + 0.5) / step);
        ld[o + 1] = 255 * clamp(Math.floor(G[i] * step + d + 0.5) / step);
        ld[o + 2] = 255 * clamp(Math.floor(B[i] * step + d + 0.5) / step);
        ld[o + 3] = 255;

        // Haze only shows where there is light to catch it.
        const lit = Math.min(1, (R[i] + G[i] + B[i]) / 2.2);
        const h = hazeAt(x * 0.8 + drift1, y * 1.1) * hazeAt(x * 1.3 + drift2, y * 0.9 + t * 0.6);
        const air = h * lit * HAZE * 2.4 + beam[i] * beamLevel * (0.55 + h);
        const q = Math.floor(air * 26 + d * 0.8 + 0.5) / 26;
        let fog = 0;
        if (room.fog && y * CELL >= room.fog.top && y * CELL < room.fog.bottom) {
          const k = (y * CELL - room.fog.top) / (room.fog.bottom - room.fog.top);
          const band = hazeAt(x * 0.55 + t * 2.6, y * 1.4) * hazeAt(x * 0.9 - t * 1.4, y * 2.1 + 40);
          fog = Math.floor(band * room.fog.level * 4 * Math.sin(k * Math.PI) * 14 + d * 0.6 + 0.5) / 14;
        }
        ad[o]     = 255 * clamp(GR[i] + q * 0.98 + fog * 0.62);
        ad[o + 1] = 255 * clamp(GG[i] + q * 0.84 + fog * 0.66);
        ad[o + 2] = 255 * clamp(GB[i] + q * 0.66 + fog * 0.86);
        ad[o + 3] = 255;
      }
    }
    lightX.putImageData(lightImg, 0, 0);
    airX.putImageData(airImg, 0, 0);
  }

  // ---- rain, on a half-size grid and clipped to the glass ---------------------
  const RW = W >> 1, RH = H >> 1;
  const [rainC, rainX] = makeLayer(RW, RH);
  const [glassC, glassX] = makeLayer(RW, RH);
  if (pink) { glassX.drawImage(pink, 0, 0, RW, RH); glassX.drawImage(teal, 0, 0, RW, RH); }

  const windows = room.windows.map(([x, y, w, h]) => ({ x: x / 2, y: y / 2, w: w / 2, h: h / 2 }));
  const drops = [];
  for (const win of windows) {
    const n = Math.round((win.w * win.h) / 95);
    for (let i = 0; i < n; i++) drops.push({
      win, x: Math.floor(Math.random() * win.w), y: Math.random() * win.h,
      speed: 5 + Math.random() * 5, len: 2 + Math.floor(Math.random() * 5),
      a: 0.25 + Math.random() * 0.45,
    });
    // A few slow beads that run and pause, the way rain does on old glass.
    for (let i = 0; i < Math.max(3, Math.round(n / 9)); i++) drops.push({
      win, x: Math.floor(Math.random() * win.w), y: Math.random() * win.h,
      speed: 0.5, len: 7 + Math.floor(Math.random() * 8), a: 0.65, bead: true, seed: Math.random() * 100,
    });
  }

  let sweep = null, nextSweep = 6;

  function renderRain(t, advance) {
    rainX.globalCompositeOperation = "source-over";
    rainX.clearRect(0, 0, RW, RH);
    for (const d of drops) {
      if (advance) {
        d.y += d.bead ? (noise1(t * 0.9 + d.seed) > 0.55 ? 2.4 : 0) : d.speed;
        if (d.y > d.win.h) { d.y = -d.len; d.x = Math.floor(Math.random() * d.win.w); }
      }
      const tail = Math.floor(d.y);
      rainX.fillStyle = `rgba(214,226,255,${d.a})`;
      rainX.fillRect(d.win.x + d.x, d.win.y + tail, 1, d.len);
      if (d.bead) {
        rainX.fillStyle = "rgba(255,255,255,.95)";
        rainX.fillRect(d.win.x + d.x, d.win.y + tail + d.len, 1, 2);
      }
    }

    // Now and then a car goes by and its lights cross the windows.
    if (advance) {
      if (!sweep && t > nextSweep && windows.length) {
        const side = Math.random() < 0.5 ? [windows[0], 1] : [windows[1], 1];
        sweep = { win: side[0], x: -24, speed: 7 + Math.random() * 5 };
      }
      if (sweep) {
        sweep.x += sweep.speed;
        if (sweep.x > sweep.win.w + 24) { sweep = null; nextSweep = t + 9 + Math.random() * 18; }
      }
    }
    if (sweep) {
      const { win, x } = sweep;
      rainX.fillStyle = "rgba(255,240,205,.5)";
      rainX.fillRect(win.x + x, win.y, 14, win.h);
      rainX.fillStyle = "rgba(255,240,205,.22)";
      rainX.fillRect(win.x + x - 12, win.y, 12, win.h);
    }

    rainX.globalCompositeOperation = "destination-in";
    rainX.drawImage(glassC, 0, 0);
  }

  // ---- dust in the beam, and small glints on brass and glass -------------------
  const dust = Array.from({ length: 34 }, () => ({
    t: Math.random(), u: Math.random(), v: Math.random() * 0.9, s: 0.5 + Math.random(),
  }));
  const glints = (room.glints || []).map(([x, y], i) => ({ x, y, seed: i * 3.7 + 1, life: 0 }));

  function drawDust(t, advance) {
    const b = room.beam;
    if (!b) return;
    ctx.globalCompositeOperation = "screen";
    for (const d of dust) {
      if (advance) { d.v += 0.0009 * d.s; if (d.v > 0.95) { d.v = 0.02; d.u = Math.random(); } }
      const half = (b.topWidth + (b.bottomWidth - b.topWidth) * d.v) / 2;
      const x = b.x + (d.u - 0.5) * 2 * half + Math.sin(t * 0.6 + d.u * 30) * 7;
      const y = b.top + d.v * (b.bottom - b.top);
      const a = (0.25 + 0.5 * noise1(t * 1.4 + d.u * 90)) * bar.stage;
      ctx.fillStyle = `rgba(255,236,196,${a})`;
      ctx.fillRect(Math.floor(x / CELL) * CELL, Math.floor(y / CELL) * CELL, CELL, CELL);
    }
  }

  function drawGlints(advance) {
    ctx.globalCompositeOperation = "lighter";
    for (const g of glints) {
      if (advance) {
        if (g.life > 0) g.life--;
        else if (Math.random() < 0.0035) g.life = 7;
      }
      if (g.life <= 0) continue;
      const size = g.life > 5 || g.life < 3 ? 1 : 2;
      const c = 3;
      const px = Math.floor(g.x / c) * c, py = Math.floor(g.y / c) * c;
      ctx.fillStyle = "rgba(255,244,214,.9)";
      ctx.fillRect(px - c * size, py, c * (2 * size + 1), c);
      ctx.fillRect(px, py - c * size, c, c * (2 * size + 1));
    }
  }

  // ---- one frame -------------------------------------------------------------
  function draw(t, advance) {
    const began = performance.now();
    renderLight(t);
    renderRain(t, advance);

    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.drawImage(base, 0, 0);
    if (window.barCast) window.barCast(ctx, t);

    ctx.globalCompositeOperation = "multiply";
    ctx.drawImage(lightC, 0, 0, W, H);

    ctx.globalCompositeOperation = "source-over";
    if (pink) {
      ctx.globalAlpha = clamp(neonLevel.pink(t)); ctx.drawImage(pink, 0, 0);
      ctx.globalAlpha = clamp(neonLevel.teal(t)); ctx.drawImage(teal, 0, 0);
    }
    ctx.globalAlpha = 1;

    ctx.globalCompositeOperation = "screen";
    ctx.drawImage(rainC, 0, 0, W, H);
    ctx.drawImage(airC, 0, 0, W, H);

    if (!still) { drawDust(t, advance); drawGlints(advance); }

    ctx.globalCompositeOperation = "source-over";
    if (window.barOverlay) window.barOverlay(ctx, t);
    if (debug) {
      ctx.font = "11px monospace";
      for (const l of lights) {
        ctx.strokeStyle = l.neon ? "#0ff" : "#0f0"; ctx.fillStyle = "#fff";
        ctx.beginPath(); ctx.arc(l.x, l.y, Math.max(l.core, 6), 0, 7); ctx.stroke();
        ctx.fillText(l.name, l.x + 8, l.y);
      }
      ctx.strokeStyle = "#ff0";
      for (const [x, y, w, h] of room.windows) ctx.strokeRect(x, y, w, h);
    }
    bar.frameMs = performance.now() - began;
  }

  // Show the page settled, then keep time on a stepped clock.
  for (let i = 0; i < 40; i++) renderRain(i / FPS, true);
  if (still) { draw(0, false); return; }

  let last = -1;
  const start = performance.now();
  // A plain timer, not requestAnimationFrame: Safari on iPhone can leave a reloaded tab with no animation frames at all.
  const tick = () => {
    if (document.hidden) return;
    const t = (performance.now() - start) / 1000;
    const frame = Math.floor(t * FPS);
    if (frame !== last) { last = frame; draw(frame / FPS, true); }
  };
  tick();
  setInterval(tick, 1000 / FPS);
})();
