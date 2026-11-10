// The Bar: people in the room. Drawn before the lighting, so lamps and shadow fall on them.
// Seats are in room pixels. x, y is where the sitter's hips land.
// Guests come from /bar/room. Add ?test to the address for a fixed practice crowd instead.

(async () => {
  const params = new URLSearchParams(location.search);
  if (params.has("nocast")) return;

  const POSE = { stand: 0, walkA: 1, walkB: 2, sit: 3, clap: 4, front: 5, polish: 3, shake: 4, serve: 5, idle: 0, sing: 1, high: 2, r0: 0, r1: 1, r2: 2, r3: 3, l0: 4, l1: 5, l2: 6, l3: 7, downA: 1, downB: 2, upA: 4, upB: 5, sticksUp: 1, leftHit: 2, rightHit: 3, sticksDown: 4, keysBoth: 1, keysLeft: 2, keysRight: 3, keysHome: 4, flourish: 5, read: 5, ledger: 3, tip: 4 };
  const loadImage = (src, tries = 4) => new Promise((ok, no) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => (tries > 1 ? setTimeout(() => loadImage(src, tries - 1).then(ok, no), 1500) : no(new Error("couldn't load " + src)));
    i.src = src;
  });

  // Add a new outfit here once build_sprites.py has cut its sheet.
  const NAMES = ["qipao_green", "suit_pinstripe", "changshan_navy", "gown_plum", "bartender", "nora", "pianist", "doorman", "doorman_fb", "doorman_side", "drummer"];
  const looks = Object.fromEntries(await Promise.all(NAMES.map(async (name) => {
    const [info, sheet] = await Promise.all([
      fetch(`art/sprites/${name}.json`).then((r) => r.json()),
      loadImage(`art/sprites/${name}.png`),
    ]);
    return [name, { info, sheet }];
  })));
  // Extra walking sheets, picked up as soon as build_sprites.py has cut them.
  await Promise.all(["qipao_green", "suit_pinstripe", "changshan_navy", "gown_plum"].flatMap((look) => ["_fb", "_side"].map(async (kind) => {
    const name = look + kind;
    const res = await fetch(`art/sprites/${name}.json`).catch(() => null);
    if (res && res.ok) looks[name] = { info: await res.json(), sheet: await loadImage(`art/sprites/${name}.png`) };
  })));
  const base = await loadImage("art/room_master.png");
  const room = await fetch("room.json").then((r) => r.json());
  const seats = Object.fromEntries(room.seats.map((s) => [s.name, s]));
  const lampOf = Object.fromEntries(room.lights.map((l) => [l.name, l]));

  // Where the hips are inside each pose, as a share of the frame.
  const HIP = { sit: [0.3, 0.68], clap: [0.3, 0.68], front: [0.5, 0.66] };

  const TEST_CAST = [
    { look: "qipao_green", seat: "table_1_left" },
    { look: "suit_pinstripe", seat: "table_1_right", claps: true },
    { look: "changshan_navy", seat: "table_4_left", claps: true },
    { look: "suit_pinstripe", seat: "stool_2" },
    { look: "changshan_navy", seat: "booth_1_left" },
    { look: "qipao_green", seat: "booth_2_back" },
    { look: "gown_plum", seat: "table_4_right" },
  ];

  function drawFrame(ctx, look, pose, footX, footY, flip, hipAnchor, clipY) {
    const { info, sheet } = looks[look];
    const S = info.scale;
    const f = info.frames[POSE[pose]];
    const w = f.w * S, h = f.h * S;
    let x, y;
    if (hipAnchor) {
      const [hx, hy] = HIP[pose];
      x = footX - (flip ? 1 - hx : hx) * w;
      y = footY - hy * h;
    } else {
      // *_fb sheets walk straight at or away from the camera: the lower foot swaps sides
      // each step, so anchoring on it would make the whole body twitch.
      // *_side sheets hold a real stride, so they line up on the head instead.
      const feet = look.endsWith("_side") ? f.head : f.feet === undefined || look.endsWith("_fb") ? 0.5 : f.feet;
      x = footX - (flip ? 1 - feet : feet) * w;
      y = footY - h;
    }
    x = Math.round(x / S) * S; y = Math.round(y / S) * S;
    ctx.save();
    // Low seats: legs tuck out of sight behind the cushion or table.
    if (clipY) { ctx.beginPath(); ctx.rect(x, y, w, clipY - y); ctx.clip(); }
    if (flip) { ctx.translate(x + w, y); ctx.scale(-1, 1); ctx.drawImage(sheet, f.x, f.y, f.w, f.h, 0, 0, w, h); }
    else ctx.drawImage(sheet, f.x, f.y, f.w, f.h, x, y, w, h);
    ctx.restore();
  }

  function clapPose(t, i) {
    const cycle = (t + i * 1.7) % 7;
    if (cycle > 2.4) return "sit";
    return Math.floor(cycle * 6) % 2 ? "clap" : "sit";
  }

  // Behind the counter: a loop of bar work. Each step is [pose, seconds].
  const WORK = [["stand", 4], ["polish", 6], ["stand", 1.5], ["shake", 2.5], ["serve", 2.5]];
  const WORK_LENGTH = WORK.reduce((sum, [, secs]) => sum + secs, 0);

  function drawBartender(ctx, t) {
    let at = t % WORK_LENGTH, pose = "stand";
    for (const [name, secs] of WORK) {
      if (at < secs) { pose = name; break; }
      at -= secs;
    }
    const step = Math.floor(t * 6);
    const dx = pose === "polish" ? (Math.floor(t * 3) % 2) * 3 : 0;
    const dy = pose === "shake" ? (step % 2) * 3 : 0;
    drawFrame(ctx, "bartender", pose, room.bartender.x + dx, room.bartender.y + dy, false, false);
    drawInFront(ctx, room.bartender.front);
  }

  // Puts pieces of the painting back over someone standing behind them.
  function drawInFront(ctx, shapes) {
    for (const shape of shapes) {
      ctx.save();
      ctx.beginPath();
      shape.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(base, 0, 0);
      ctx.restore();
    }
  }

  // Behind the kit, keeping time while music plays and resting the sticks when it stops.
  function drawDrummer(ctx, t) {
    let pose = "sticksDown";
    if (!audio.paused) {
      const beat = Math.floor(t * 4);
      const pick = Math.abs(Math.sin(beat * 7.31) * 43758.5453) % 1;
      pose = pick > 0.95 ? "flourish" : beat % 8 === 7 ? "sticksDown" : beat % 8 === 3 ? "sticksUp" : beat % 2 ? "rightHit" : "leftHit";
    }
    drawFrame(ctx, "drummer", pose, room.drummer.x, room.drummer.y, false, false);
    drawInFront(ctx, room.drummer.front);
  }

  // On stage. Her mic is part of her sprite, so the painted mic is covered with
  // curtain and floor from just beside it. She sings only while music is playing.
  const audio = document.getElementById("audio");
  const SET = [["sing", 6], ["idle", 0.7], ["sing", 2.5], ["high", 1.8]];
  const SET_LENGTH = SET.reduce((sum, [, secs]) => sum + secs, 0);

  function drawNora(ctx, t) {
    const n = room.nora;
    const [px, py, pw, ph, shift] = n.plate;
    ctx.drawImage(base, px + shift, py, pw, ph, px, py, pw, ph);
    let pose = "idle";
    if (!audio.paused) {
      let at = t % SET_LENGTH;
      for (const [name, secs] of SET) {
        if (at < secs) { pose = name; break; }
        at -= secs;
      }
    }
    // Every frame starts at the mic's edge, so the mic stays put as her pose changes.
    const { info } = looks.nora;
    const center = n.micX - n.micOffset + (info.frames[POSE[pose]].w * info.scale) / 2;
    drawFrame(ctx, "nora", pose, center, n.y, false, false);
  }

  const poseAt = (list, t) => {
    let at = t % list.reduce((sum, [, secs]) => sum + secs, 0);
    for (const [name, secs] of list) {
      if (at < secs) return name;
      at -= secs;
    }
    return list[0][0];
  };

  // At the upright, back to the room. The art has no bench, so it's drawn here.
  function drawPianist(ctx, t) {
    const p = room.pianist;
    let pose = "keysHome";
    if (!audio.paused) {
      const beat = Math.floor(t * 2.5);
      const pick = Math.abs(Math.sin(beat * 12.9898) * 43758.5453) % 1;
      pose = pick > 0.93 ? "flourish" : pick > 0.62 ? "keysLeft" : pick > 0.31 ? "keysRight" : "keysBoth";
    }
    drawFrame(ctx, "pianist", pose, p.x, p.y, false, false);
    const [bx, by, bw] = p.bench;
    ctx.fillStyle = "#1c0d0b"; ctx.fillRect(bx - 3, by - 3, bw + 6, 21);
    ctx.fillStyle = "#6b1e24"; ctx.fillRect(bx, by, bw, 9);
    ctx.fillStyle = "#8c3a33"; ctx.fillRect(bx + 3, by, bw - 6, 3);
    ctx.fillStyle = "#3a1c12"; ctx.fillRect(bx, by + 9, bw, 6);
    ctx.fillStyle = "#1c0d0b"; ctx.fillRect(bx + 6, by + 15, 12, p.y - by - 15); ctx.fillRect(bx + bw - 18, by + 15, 12, p.y - by - 15);
    ctx.fillStyle = "#3a1c12"; ctx.fillRect(bx + 9, by + 15, 6, p.y - by - 15); ctx.fillRect(bx + bw - 15, by + 15, 6, p.y - by - 15);
  }

  // Mr. Wen's rounds: wait at the door, then walk the aisles, stopping along the way.
  // Each stop in room.json is [x, y, optional list of [pose, seconds]].
  const SPEED = 85;
  const wenAt = +params.get("wenAt") || 0;   // jump ahead in the round, for tuning
  const legs = [];
  {
    const route = room.doorman.route;
    let facingLeft = false;
    route.forEach(([x, y, pauses], i) => {
      for (const [pose, secs] of pauses || []) legs.push({ pose, secs, x, y });
      const [nx, ny] = route[(i + 1) % route.length];
      if (nx !== x) facingLeft = nx < x;
      legs.push({ walk: true, x, y, nx, ny, flip: facingLeft, secs: Math.hypot(nx - x, ny - y) / SPEED });
    });
  }
  const ROUND = legs.reduce((sum, l) => sum + l.secs, 0);

  // Uses a look's extra walking sheets when it has them, otherwise its two side frames.
  function walkFrame(look, dx, dy, cadence, wasFacingLeft) {
    if (dx) {
      if (looks[look + "_side"]) return { look: look + "_side", pose: (dx > 0 ? "r" : "l") + (cadence % 4), flip: false };
      return { look, pose: Math.floor(cadence / 2) % 2 ? "walkA" : "walkB", flip: dx < 0 };
    }
    if (looks[look + "_fb"]) return { look: look + "_fb", pose: (dy > 0 ? "down" : "up") + (Math.floor(cadence / 2) % 2 ? "A" : "B"), flip: false };
    return { look, pose: Math.floor(cadence / 2) % 2 ? "walkA" : "walkB", flip: wasFacingLeft };
  }

  function doormanNow(t) {
    let at = (t + wenAt) % ROUND;
    for (const l of legs) {
      if (at >= l.secs) { at -= l.secs; continue; }
      if (!l.walk) return { look: "doorman", pose: l.pose, x: l.x, y: l.y, flip: false };
      const k = at / l.secs;
      const cadence = Math.floor(t * 6);   // three steps a second, whichever way they're headed
      const x = l.x + (l.nx - l.x) * k, y = l.y + (l.ny - l.y) * k;
      return { ...walkFrame("doorman", l.nx - l.x, l.ny - l.y, cadence, l.flip), x, y };
    }
    return { look: "doorman", pose: "stand", x: legs[0].x, y: legs[0].y, flip: false };
  }

  // ---- guests -----------------------------------------------------------------
  const guests = new Map();
  let now = 0;
  let noraSays = null, noraSaysUntil = 0;
  let barSays = null, barSaysUntil = 0;

  function pathLength(path) {
    let total = 0;
    for (let i = 1; i < path.length; i++) total += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    return total / SPEED;
  }

  // Where someone is along a path after so many seconds.
  function along(path, secs) {
    let left = secs * SPEED, facingLeft = false;
    for (let i = 1; i < path.length; i++) {
      const [ax, ay] = path[i - 1], [bx, by] = path[i];
      const len = Math.hypot(bx - ax, by - ay);
      if (bx !== ax) facingLeft = bx < ax;
      if (left < len) {
        const k = left / len;
        return { x: ax + (bx - ax) * k, y: ay + (by - ay) * k, dx: bx - ax, dy: by - ay, facingLeft };
      }
      left -= len;
    }
    return null;
  }

  function addGuest(g, clapForever) {
    const seat = seats[g.seat];
    if (!seat) return;
    const walk = pathLength(seat.path);
    const arrived = g.age >= walk;
    guests.set(g.id, {
      ...g, s: seat, n: guests.size, walk, clapForever,
      leaving: null,
      started: now - g.age,
      tagUntil: arrived ? now : now + (walk - g.age) + 8,
      clapUntil: 0,
    });
  }

  async function poll() {
    let state;
    try {
      const res = await fetch("bar/room", { cache: "no-store" });
      if (!res.ok) return;
      state = await res.json();
    } catch { return; }
    if (state.nora) { noraSays = state.nora.says; noraSaysUntil = now + state.nora.says_left; }
    if (state.bartender) { barSays = state.bartender.says; barSaysUntil = now + state.bartender.says_left; }
    const present = new Set();
    for (const g of state.guests) {
      present.add(g.id);
      if (!guests.has(g.id)) addGuest(g, false);
      const known = guests.get(g.id);
      if (known && g.clap > 0) { known.clapUntil = now + g.clap; known.tagUntil = Math.max(known.tagUntil, now + 3); }
      if (known) {
        known.says = g.says;
        known.saysUntil = now + g.says_left;
        if (g.says) known.tagUntil = Math.max(known.tagUntil, known.saysUntil);
      }
    }
    for (const [id, g] of guests) {
      if (!present.has(id) && g.leaving === null) { g.leaving = now; g.tagUntil = now + pathLength(g.s.path); }
    }
  }

  if (params.has("test")) {
    TEST_CAST.forEach((c, i) => addGuest({ id: "t" + i, alias: "", look: c.look, seat: c.seat, age: 999 }, !!c.claps));
  } else {
    poll();
    setInterval(poll, 1000);
  }

  function coverTable(ctx, name) {
    const [x, y, rx, ry] = room.tabletops[name];
    const lamp = lampOf[name];
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, 7);
    ctx.moveTo(lamp.x + 20, lamp.y);
    ctx.arc(lamp.x, lamp.y, 20, 0, 7);
    ctx.rect(lamp.x - 8, lamp.y + 16, 16, 34);
    ctx.clip();
    ctx.drawImage(base, 0, 0);
    ctx.restore();
  }

  // What a guest is doing right now: a drawing step and how near the camera they are.
  function guestItem(g, t) {
    const cadence = Math.floor(t * 6);
    const walking = (path, secs) => {
      const p = along(path, secs);
      if (!p) return null;
      const f = walkFrame(g.look, p.dx, p.dy, cadence, p.facingLeft);
      g.at = { x: p.x, y: p.y - 178 };
      return { feetY: p.y, draw: (ctx) => drawFrame(ctx, f.look, f.pose, p.x, p.y, f.flip, false) };
    };
    if (g.leaving !== null) {
      const out = walking([...g.s.path].reverse(), t - g.leaving);
      if (!out) guests.delete(g.id);
      return out;
    }
    if (t - g.started < g.walk) {
      const inbound = walking(g.s.path, t - g.started);
      if (inbound) return inbound;
    }
    const front = g.s.pose === "front";
    const clapping = g.clapForever || g.clapUntil > t;
    const pose = front ? "front" : clapping ? clapPose(t, g.n) : "sit";
    // The forward-facing seats have no clap frame, so a clap there is a small bounce.
    const bounce = front && clapping && cadence % 2 ? 3 : 0;
    g.at = { x: g.s.x, y: g.s.y - 112 };
    return {
      feetY: g.s.y + 46,
      draw: (ctx) => {
        drawFrame(ctx, g.look, pose, g.s.x, g.s.y - bounce, !!g.s.flip, true, g.s.clip);
        if (g.s.table) coverTable(ctx, g.s.table);
      },
    };
  }

  window.barCast = (ctx, t) => {
    now = t;
    ctx.globalCompositeOperation = "source-over";
    drawPianist(ctx, t);
    drawDrummer(ctx, t);
    drawNora(ctx, t);
    drawBartender(ctx, t);
    // Back to front, so whoever is nearer the camera draws last.
    const wen = doormanNow(t);
    const items = [{ feetY: wen.y, draw: (c) => drawFrame(c, wen.look, wen.pose, wen.x, wen.y, wen.flip, false) }];
    for (const g of [...guests.values()]) {
      const item = guestItem(g, t);
      if (item) items.push(item);
    }
    items.sort((a, b) => a.feetY - b.feetY);
    for (const item of items) item.draw(ctx);
  };

  // ---- what people say, placed so nothing covers anything else ------------------
  const LINE = 22, WIDE = 270, PAD = 9, GAP = 6, FLOOR_LIMIT = 850;
  const wrapped = new Map();

  function bubbleFor(ctx, text) {
    let b = wrapped.get(text);
    if (b) return b;
    // Chinese wraps at any character, English at spaces.
    const lines = [];
    let line = "";
    for (const piece of text.match(/[\u2E80-\u9FFF\uFF00-\uFFEF]|[^\s\u2E80-\u9FFF\uFF00-\uFFEF]{1,24}\s*/g) || []) {
      if (line && ctx.measureText(line + piece.trimEnd()).width > WIDE) { lines.push(line.trimEnd()); line = piece; } else line += piece;
    }
    lines.push(line.trimEnd());
    b = { lines, w: Math.ceil(Math.max(...lines.map((l) => ctx.measureText(l).width))) + PAD * 2, h: lines.length * LINE + PAD * 2 - 4 };
    wrapped.set(text, b);
    if (wrapped.size > 300) wrapped.delete(wrapped.keys().next().value);
    return b;
  }

  const hits = (a, b) => a.left < b.left + b.w + GAP && b.left < a.left + a.w + GAP && a.top < b.top + b.h + GAP && b.top < a.top + a.h + GAP;

  // Nearest open spot to where it wants to be. Prefers up, then sideways.
  function findRoom(w, h, wantLeft, wantTop, taken, sideways) {
    let best = null;
    for (let dy = 0; dy <= 420; dy += 16) {
      for (const up of dy ? [-dy, dy] : [0]) {
        for (const dx of sideways ? [0, -60, 60, -130, 130, -220, 220, -320, 320] : [0]) {
          const left = Math.min(1672 - w - 6, Math.max(6, wantLeft + dx));
          const top = wantTop + up;
          if (top < 6 || top + h > FLOOR_LIMIT) continue;
          const spot = { left, top, w, h };
          if (taken.some((t) => hits(spot, t))) continue;
          const cost = Math.abs(dx) + Math.abs(up) * (up > 0 ? 1.6 : 1);
          if (!best || cost < best.cost) best = { ...spot, cost };
        }
      }
      if (best && best.cost <= dy) break;
    }
    return best || { left: Math.min(1672 - w - 6, Math.max(6, wantLeft)), top: Math.max(6, wantTop), w, h };
  }

  // Name tags go on after the lighting so they stay readable.
  window.barOverlay = (ctx, t) => {
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.font = '600 19px "Pixelify Sans", ui-monospace, monospace';
    ctx.textAlign = "center";
    const shown = [...guests.values()].filter((g) => g.alias && g.tagUntil > t && g.at);
    const taken = [];

    // Tags first: small, and they should stay right over their person.
    const tags = shown.map((g) => {
      const w = Math.ceil(ctx.measureText(g.alias).width) + 6;
      const spot = findRoom(w, 22, Math.round(g.at.x - w / 2), Math.round(g.at.y) - 18, taken, false);
      taken.push(spot);
      return { g, spot, w };
    });

    const talkers = [];
    if (noraSays && noraSaysUntil > t) talkers.push({ text: noraSays, x: 842, bottom: 150 });
    if (barSays && barSaysUntil > t) talkers.push({ text: barSays, x: room.bartender.x, bottom: room.bartender.y - 170 });
    for (const { g, spot } of tags) {
      if (g.says && g.saysUntil > t) talkers.push({ text: g.says.length > 160 ? g.says.slice(0, 157) + "..." : g.says, x: spot.left + spot.w / 2, bottom: spot.top - 6 });
    }
    const placed = talkers.map((talker) => {
      const b = bubbleFor(ctx, talker.text);
      const spot = findRoom(b.w, b.h, Math.round(talker.x - b.w / 2), talker.bottom - b.h, taken, true);
      taken.push(spot);
      return { ...talker, b, spot };
    });

    for (const { x, bottom, b, spot } of placed) {
      // A bubble that had to move keeps a thread back to whoever's talking.
      const cx = spot.left + b.w / 2, under = spot.top + b.h;
      if (Math.hypot(cx - x, under - bottom) > 12) {
        ctx.strokeStyle = "#b98a44"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(Math.max(spot.left + 6, Math.min(spot.left + b.w - 6, x)), under + 3); ctx.lineTo(x, bottom + 4); ctx.stroke();
      }
      ctx.fillStyle = "#b98a44"; ctx.fillRect(spot.left - 3, spot.top - 3, b.w + 6, b.h + 6);
      ctx.fillStyle = "#170a0b"; ctx.fillRect(spot.left, spot.top, b.w, b.h);
      ctx.fillStyle = "#e6d2ae";
      b.lines.forEach((l, i) => ctx.fillText(l, spot.left + b.w / 2, spot.top + PAD + 14 + i * LINE));
    }
    for (const { g, spot } of tags) {
      const x = spot.left + spot.w / 2, y = spot.top + 18;
      ctx.fillStyle = "#0b0608"; ctx.fillText(g.alias, x + 2, y + 2);
      ctx.fillStyle = "#f3cf8a"; ctx.fillText(g.alias, x, y);
    }
    window.bar.speech = placed.map((p) => p.spot);
    ctx.restore();
  };

  // ---- click a table to read its talk -------------------------------------------
  const canvas = document.getElementById("room");
  function tableAt(event) {
    const box = canvas.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * 1672, y = ((event.clientY - box.top) / box.height) * 941;
    for (const [name, [cx, cy, rx, ry]] of Object.entries(room.tabletops)) {
      // Wide enough to take in the chairs or the booth around the table.
      const reachX = name.startsWith("booth") ? rx + 75 : rx + 62, reachY = ry + 60;
      if (((x - cx) / reachX) ** 2 + ((y - cy) / reachY) ** 2 <= 1) return name;
    }
    if (x > 100 && x < 395 && y > 380 && y < 800) return "bar";
    return null;
  }
  canvas.addEventListener("mousemove", (e) => { canvas.style.cursor = tableAt(e) ? "pointer" : ""; });
  canvas.addEventListener("click", (e) => {
    const name = tableAt(e);
    if (name) window.dispatchEvent(new CustomEvent("bar-table", { detail: name }));
  });
})();
