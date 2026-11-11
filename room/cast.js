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
  const NAMES = ["qipao_green", "suit_pinstripe", "changshan_navy", "gown_plum", "bartender", "nora", "pianist", "doorman", "doorman_fb", "doorman_side", "drummer", "nora_lofi", "dj_deck", "doorman_modern", "doorman_modern_side", "doorman_modern_fb", "bartender_modern", "sf_vest", "sf_blazer", "sf_cap_fish", "sf_cap_picks", "sf_cap_ball", "sf_bomber", "sf_bomber_cap", "klein", "klein_side", "klein_fb"];
  const looks = Object.fromEntries(await Promise.all(NAMES.map(async (name) => {
    const [info, sheet] = await Promise.all([
      fetch(`art/sprites/${name}.json`).then((r) => r.json()),
      loadImage(`art/sprites/${name}.png`),
    ]);
    return [name, { info, sheet }];
  })));
  // Extra walking sheets, picked up as soon as build_sprites.py has cut them.
  await Promise.all(["qipao_green", "suit_pinstripe", "changshan_navy", "gown_plum", "sf_vest", "sf_blazer", "sf_cap_fish", "sf_cap_picks", "sf_cap_ball", "sf_bomber", "sf_bomber_cap"].flatMap((look) => ["_fb", "_side"].map(async (kind) => {
    const name = look + kind;
    const res = await fetch(`art/sprites/${name}.json`).catch(() => null);
    if (res && res.ok) looks[name] = { info: await res.json(), sheet: await loadImage(`art/sprites/${name}.png`) };
  })));
  const base = await loadImage("art/room_master.png");
  const room = await fetch("room.json").then((r) => r.json());
  const seats = Object.fromEntries(room.seats.map((s) => [s.name, s]));
  const lampOf = Object.fromEntries(room.lights.map((l) => [l.name, l]));
  // Skin tones (build_skins.py): same frames as the base sheet, only the pixels differ.
  await Promise.all(Object.keys(room.poses || {}).flatMap((look) => ["", "_side", "_fb"].filter((kind) => looks[look + kind]).flatMap((kind) =>
    Array.from({ length: room.skins || 0 }, async (_, i) => {
      const name = `${look}_s${i + 1}`;
      looks[name + kind] = { info: looks[look + kind].info, sheet: await loadImage(`art/sprites/${name}${kind}.png`) };
    }))));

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
    // A look drawn with a different set of poses says so here; everyone else uses the standard order.
    const own = room.poses && room.poses[look.replace(/_s\d$/, "")];
    const f = info.frames[typeof pose === "number" ? pose : own && pose in own ? own[pose] : POSE[pose]];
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
    drawFrame(ctx, room.bartender.look || "bartender", pose, room.bartender.x + dx, room.bartender.y + dy, false, false);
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

  // A deck that plays along: its screen moves while music runs and rests when it stops.
  function drawDeck(ctx, t, d) {
    let frame = d.idle;
    if (!audio.paused) {
      const beat = Math.floor(t * 3);
      const pick = Math.abs(Math.sin(beat * 9.17) * 43758.5453) % 1;
      frame = pick > 0.96 ? d.smile : d.playing[beat % d.playing.length];
    }
    drawFrame(ctx, d.look, frame, d.x, d.y, false, false);
  }

  // A scene with its own NoRA names her sheet, its poses and how her set runs.
  function drawSceneNora(ctx, t, n) {
    const name = !audio.paused ? poseAt(n.set, t) : "idle";
    drawFrame(ctx, n.look, n.frames[name], n.x, n.y, false, false);
  }

  function drawNora(ctx, t) {
    const n = room.nora;
    if (n.look) return drawSceneNora(ctx, t, n);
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
  const wenLook = (room.doorman && room.doorman.look) || "doorman";
  const wenAt = +params.get("wenAt") || 0;   // jump ahead in the round, for tuning
  const legs = [];
  {
    const route = room.doorman ? room.doorman.route : [];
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
      if (!l.walk) return { look: wenLook, pose: l.pose, x: l.x, y: l.y, flip: false };
      const k = at / l.secs;
      const cadence = Math.floor(t * 6);   // three steps a second, whichever way they're headed
      const x = l.x + (l.nx - l.x) * k, y = l.y + (l.ny - l.y) * k;
      return { ...walkFrame(wenLook, l.nx - l.x, l.ny - l.y, cadence, l.flip), x, y };
    }
    return { look: wenLook, pose: "stand", x: legs[0].x, y: legs[0].y, flip: false };
  }

  // Klein, the house sketch artist: he waits at his spot with his sketchbook, and when a table's
  // sketch lands (bar/room tells us which) he walks over, draws, takes a photo and walks back.
  // room.klein.trips has, per table, the path from his spot to where he stands and which way he faces.
  const KLEIN_DRAW = 5, KLEIN_SHOOT = 2.6, KLEIN_FLASH_AT = 1.4;
  let kleinTrip = null, kleinSeen = 0, kleinFlash = -9, kleinLens = null;
  function sendKlein(table, ago) {
    const plan = room.klein && room.klein.trips[table];
    if (!plan) return;
    kleinTrip = { path: plan.path, face: plan.face, start: now - ago, out: pathLength(plan.path) };
  }
  function kleinNow(t) {
    const k = room.klein;
    const [hx, hy] = k.home;
    const trip = kleinTrip;
    if (trip) {
      const s = t - trip.start;
      const cadence = Math.floor(t * 6);
      const walkAt = (path, secs) => {
        const p = along(path, secs);
        return p && { ...walkFrame("klein", p.dx, p.dy, cadence, p.facingLeft), x: p.x, y: p.y };
      };
      const [sx, sy] = trip.path[trip.path.length - 1];
      const left = trip.face === "left";
      if (s < trip.out) return walkAt(trip.path, s);
      if (s < trip.out + KLEIN_DRAW) return { look: "klein", pose: "sketch", x: sx, y: sy, flip: left };
      if (s < trip.out + KLEIN_DRAW + KLEIN_SHOOT) {
        kleinFlash = trip.start + trip.out + KLEIN_DRAW + KLEIN_FLASH_AT;
        return { look: "klein", pose: "camera", x: sx, y: sy, flip: left };
      }
      const back = walkAt([...trip.path].reverse(), s - trip.out - KLEIN_DRAW - KLEIN_SHOOT);
      if (back) return back;
      kleinTrip = null;
    }
    // At his spot: mostly watching the room, now and then a few lines in the sketchbook.
    return { look: "klein", pose: t % 16 < 11 ? "stand" : "sketch", x: hx, y: hy, flip: false };
  }

  if (params.get("klein")) setTimeout(() => sendKlein(params.get("klein"), 0), 2000);   // ?klein=booth_3 to watch a trip, for tuning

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
      ...g, look: g.skin ? `${g.look}_s${g.skin}` : g.look, s: seat, n: guests.size, walk, clapForever,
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
    if (state.klein && state.klein.id !== kleinSeen) { kleinSeen = state.klein.id; sendKlein(state.klein.table, state.klein.ago); }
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
    if (g.s.pose === "stand") {
      // On an open floor: on their feet, bouncing a little off the beat from each other while music plays.
      const clapping = g.clapForever || g.clapUntil > t;
      const dy = !audio.paused && (cadence + g.n * 3) % 4 < 2 ? 3 : clapping && cadence % 2 ? 3 : 0;
      g.at = { x: g.s.x, y: g.s.y - 178 };
      return { feetY: g.s.y, draw: (ctx) => drawFrame(ctx, g.look, "stand", g.s.x, g.s.y - dy, false, false) };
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
    // Only the staff this scene actually has.
    if (room.pianist) drawPianist(ctx, t);
    if (room.drummer) drawDrummer(ctx, t);
    if (room.nora) drawNora(ctx, t);
    if (room.deck) drawDeck(ctx, t, room.deck);
    if (room.bartender) drawBartender(ctx, t);
    // Back to front, so whoever is nearer the camera draws last.
    const items = [];
    if (room.doorman) {
      const wen = doormanNow(t);
      items.push({ feetY: wen.y, draw: (c) => drawFrame(c, wen.look, wen.pose, wen.x, wen.y, wen.flip, false) });
    }
    if (room.klein) {
      const k = kleinNow(t);
      items.push({ feetY: k.y, draw: (c) => drawFrame(c, k.look, k.pose, k.x, k.y, k.flip, false) });
      if (k.pose === "camera") kleinLens = { x: k.x + (k.flip ? -34 : 34), y: k.y - 142 };
    }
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
    // Klein's flashbulb: a quick white pop over the room's lighting, gone in a few frames.
    const pop = t - kleinFlash;
    if (kleinLens && pop >= 0 && pop < 0.35) {
      const k = 1 - pop / 0.35;
      const glow = ctx.createRadialGradient(kleinLens.x, kleinLens.y, 0, kleinLens.x, kleinLens.y, 260);
      glow.addColorStop(0, `rgba(255,252,240,${0.95 * k})`);
      glow.addColorStop(0.15, `rgba(255,246,220,${0.55 * k})`);
      glow.addColorStop(1, "rgba(255,240,210,0)");
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = glow;
      ctx.fillRect(kleinLens.x - 260, kleinLens.y - 260, 520, 520);
    }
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
    if (noraSays && noraSaysUntil > t) talkers.push({ text: noraSays, x: room.nora && room.nora.bubble ? room.nora.bubble[0] : 842, bottom: room.nora && room.nora.bubble ? room.nora.bubble[1] : 150 });
    if (room.bartender && barSays && barSaysUntil > t) talkers.push({ text: barSays, x: room.bartender.x, bottom: room.bartender.y - 170 });
    for (const { g, spot } of tags) {
      if (g.says && g.saysUntil > t) talkers.push({ until: g.saysUntil, text: g.says.length > 160 ? g.says.slice(0, 157) + "..." : g.says, x: spot.left + spot.w / 2, bottom: spot.top - 6 });
    }
    // In a packed room only the newest few get a bubble; the sidebar has everyone.
    if (room.maxBubbles && talkers.length > room.maxBubbles) {
      talkers.sort((a, b) => (b.until || Infinity) - (a.until || Infinity));
      talkers.length = room.maxBubbles;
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
      if (((x - cx) / reachX) ** 2 + ((y - cy) / reachY) ** 2 <= 1) return (room.chatOf && room.chatOf[name]) || name;
    }
    for (const [name, left, top, right, bottom] of room.areas || [["bar", 100, 380, 395, 800]]) {
      if (x > left && x < right && y > top && y < bottom) return name;
    }
    return null;
  }
  canvas.addEventListener("mousemove", (e) => { canvas.style.cursor = tableAt(e) ? "pointer" : ""; });
  canvas.addEventListener("click", (e) => {
    const name = tableAt(e);
    if (name) window.dispatchEvent(new CustomEvent("bar-table", { detail: name }));
  });
})();
