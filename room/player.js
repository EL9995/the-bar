// The Bar: the music player, built into the wall panels. Silent until play is pressed.
// Keys: space play/pause, N next, P previous, S shuffle, M mute, L songs, Y lyrics, H hide.

(async () => {
  const ui = document.getElementById("ui");
  const audio = document.getElementById("audio");
  const FRONT = !!window.BAR_FRONT;   // the public door: listen along only (bar/front_door.py is the real lock)

  const store = {
    get(key, fallback) {
      try { const v = localStorage.getItem("bar." + key); return v === null ? fallback : JSON.parse(v); }
      catch { return fallback; }
    },
    set(key, value) { try { localStorage.setItem("bar." + key, JSON.stringify(value)); } catch {} },
  };

  // ---- pixel icons, 9x9 -------------------------------------------------------
  const flip = (rows) => rows.map((r) => [...r].reverse().join(""));
  const NEXT = [".#.....#.", ".##....#.", ".###...#.", ".####..#.", ".#####.#.", ".####..#.", ".###...#.", ".##....#.", ".#.....#."];
  const ICONS = {
    play: ["..#......", "..##.....", "..###....", "..####...", "..#####..", "..####...", "..###....", "..##.....", "..#......"],
    pause: Array(9).fill(".###.###."),
    next: NEXT,
    prev: flip(NEXT),
    shuffle: ["......#..", "##...####", "..#.#.#..", "...#.....", "...#.....", "..#.#.#..", "##...####", "......#..", "........."],
    sound: ["....#....", "...##..#.", "#####...#", "#####.#.#", "#####.#.#", "#####.#.#", "#####...#", "...##..#.", "....#...."],
    muted: ["....#....", "...##....", "#####....", "#####.#.#", "#####..#.", "#####.#.#", "#####....", "...##....", "....#...."],
    show: ["....#....", "...###...", "..#####..", ".#######.", "....#....", "....#....", "....#....", "....#....", "....#...."],
  };
  const icon = (name) => {
    let d = "";
    ICONS[name].forEach((row, y) => [...row].forEach((c, x) => { if (c === "#") d += `M${x} ${y}h1v1h-1z`; }));
    return `<svg viewBox="0 0 9 9" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;
  };

  ui.innerHTML = `
    <div class="ai-label">AI-generated artist and art</div>
    <div class="panel p1">
      <button class="icon" id="mute" aria-label="Mute" title="Mute (M)">${icon("sound")}</button>
      <input id="volume" type="range" min="0" max="1" step="0.02" aria-label="Volume">
      <button class="word" id="onair" aria-pressed="true" title="Follow the house set">On Air</button>
    </div>
    <div class="panel p2">
      <button class="icon" id="prev" aria-label="Previous song" title="Previous (P)">${icon("prev")}</button>
      <button class="icon big" id="play" aria-label="Play" title="Play (space)">${icon("play")}</button>
      <button class="icon" id="next" aria-label="Next song" title="Next (N)">${icon("next")}</button>
      <button class="icon" id="shuffle" aria-label="Shuffle" aria-pressed="false" title="Shuffle (S)">${icon("shuffle")}</button>
    </div>
    <div class="panel p3">
      <div class="np"><span class="t" id="np-title"></span><span class="zh" id="np-zh"></span></div>
      <div class="seekline">
        <span class="time" id="np-at">0:00</span>
        <input id="seek" type="range" min="0" max="1" step="1" value="0" aria-label="Position in song">
        <span class="time" id="np-len">0:00</span>
      </div>
    </div>
    <div class="panel p4">
      <button class="word" id="open-songs" aria-pressed="false" title="Song list (L)">Songs</button>
      <button class="word" id="open-lyrics" aria-pressed="false" title="Lyrics (Y)">Lyrics</button>
      <button class="word" id="hide" title="Hide the controls (H)">Hide</button>
    </div>
    <div class="panel stud">
      <button class="icon" id="show" aria-label="Show the controls" title="Show the controls (H)">${icon("show")}</button>
    </div>
    <section class="board" id="board-songs" aria-label="Song list">
      <header><h2>Tonight's Songs</h2><button class="word" data-close="board-songs">Close</button></header>
      <nav class="tabs" id="genres" aria-label="Filter by genre"></nav>
      <div class="scroll" id="song-rows"></div>
    </section>
    <section class="board" id="board-lyrics" aria-label="Lyrics">
      <header>
        <h2 id="lyrics-title"></h2>
        <div class="tools">
          <button class="word" id="lang" title="Switch language">English</button>
          <button class="word" data-close="board-lyrics">Close</button>
        </div>
      </header>
      <div class="scroll"><div class="lyrics" id="lyrics"></div></div>
    </section>`;

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const clock = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : "0:00");

  let songs;
  try {
    const res = await fetch("songs.json");
    if (!res.ok) throw new Error(res.status);
    songs = await res.json();
    if (!songs.length) throw new Error("empty");
  } catch {
    $("np-title").textContent = "Song list unavailable";
    return;
  }

  // ---- state -------------------------------------------------------------------
  let index = Math.max(0, songs.findIndex((s) => s.id === store.get("song", null)));
  let shuffle = store.get("shuffle", false);
  let order = [];
  let lang = "zh";
  let dragging = false;
  let onAir = FRONT || store.get("onAir", true);
  let pendingSeek = null;
  let genre = store.get("genre", "all");
  let stagePaused = false;   // the DJ has the band paused
  let breakNote = null;

  // Only the genres the set holds get a tab (the Bar's playlist has no ballads).
  const GENRES = [["all", "All"], ["torch", "Torch"], ["ballad", "Ballad"], ["lofi", "Lo-Fi"], ["other", "Others"]]
    .filter(([key]) => key === "all" || songs.some((s) => s.genre === key));
  if (!GENRES.some(([key]) => key === genre)) genre = "all";

  // The queue is whatever the chosen genre holds; next and shuffle stay inside it.
  const makeOrder = () => {
    order = songs.flatMap((s, i) => (genre === "all" || s.genre === genre ? [i] : []));
    if (shuffle) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      const here = order.indexOf(index);
      if (here >= 0) { order.splice(here, 1); order.unshift(index); }
    }
  };

  // ---- song list ----------------------------------------------------------------
  $("song-rows").innerHTML = songs.map((s, i) => `
    <button class="row" data-i="${i}">
      <span class="num">${esc(s.n)}</span>
      <span class="name">${esc(s.title)}<span class="zh">${esc(s.zh)}</span></span>
      <span class="len">${s.seconds ? clock(s.seconds) : ""}</span>
    </button>`).join("");
  const rows = [...document.querySelectorAll(".row")];

  $("genres").innerHTML = GENRES.map(([key, name]) => {
    const count = key === "all" ? songs.length : songs.filter((s) => s.genre === key).length;
    return `<button class="word" data-genre="${key}" aria-pressed="false">${name} <span class="count">${count}</span></button>`;
  }).join("");

  function setGenre(key) {
    genre = key;
    store.set("genre", key);
    makeOrder();
    rows.forEach((r, i) => { r.hidden = !(key === "all" || songs[i].genre === key); });
    document.querySelectorAll("[data-genre]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.genre === key)));
    $("song-rows").scrollTop = 0;
  }

  function renderLyrics() {
    const s = songs[index];
    const text = lang === "zh" ? s.lyrics : s.lyrics_en;
    $("lyrics-title").innerHTML = esc(s.title);
    $("lang").textContent = lang === "zh" ? "English" : "中文";
    $("lang").hidden = !s.lyrics_en;
    $("lyrics").className = "lyrics " + (lang === "zh" ? "zh" : "");
    $("lyrics").innerHTML = text && text.length
      ? text.map((sec) => `<h3>${esc(sec.label)}</h3>${sec.lines.map((l) => `<p>${esc(l)}</p>`).join("")}`).join("")
      : `<p class="none">No lyrics on file for this song.</p>`;
    $("lyrics").parentElement.scrollTop = 0;
  }

  function showSong() {
    const s = songs[index];
    $("np-title").textContent = s.title;
    $("np-zh").textContent = s.zh;
    $("np-len").textContent = s.seconds ? clock(s.seconds) : "0:00";
    $("seek").max = s.seconds || 1;
    $("seek").value = 0;
    $("np-at").textContent = "0:00";
    rows.forEach((r, i) => r.classList.toggle("now", i === index));
    if (lang === "en" && !s.lyrics_en) lang = "zh";
    renderLyrics();
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: s.title + (s.zh ? ` (${s.zh})` : ""), artist: "NoRA (AI artist)" });
    }
  }

  function load(i, autoplay) {
    index = i;
    audio.src = "audio/" + encodeURIComponent(songs[index].id);
    store.set("song", songs[index].id);
    showSong();
    // The public door leaves the words off the song list and gives them out only for the song on the air.
    const s = songs[index];
    if (FRONT && !s.lyrics) {
      fetch("lyrics/" + encodeURIComponent(s.id), { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((w) => { if (w && w.lyrics) { s.lyrics = w.lyrics; s.lyrics_en = w.lyrics_en; if (songs[index] === s) renderLyrics(); } })
        .catch(() => {});
    }
    if (autoplay) audio.play().catch(() => {});
  }

  const step = (dir, autoplay) => {
    const at = order.indexOf(index);
    load(order[(at + dir + order.length) % order.length], autoplay);
  };

  // ---- controls -----------------------------------------------------------------
  const toggle = () => {
    if (FRONT) return;
    if (!audio.paused) { audio.pause(); toStage(false); return; }
    audio.play().catch(() => {});
    if (onAir && !stagePaused) followAir();   // just tuning in to the house set
    else toStage(true);                       // bringing the band back
  };
  const setOnAir = (on) => {
    onAir = on;
    store.set("onAir", on);
    $("onair").setAttribute("aria-pressed", String(on));
  };
  const prev = () => {
    const on = !audio.paused;
    setOnAir(false);
    if (audio.currentTime > 3) audio.currentTime = 0;
    else step(-1, on);
    toStage(on, 0);
  };
  const next = () => { const on = !audio.paused; setOnAir(false); step(1, on); toStage(on, 0); };

  // On Air: stay on whatever song and second the house set has reached.
  async function followAir(forcePlay) {
    let air;
    try {
      const res = await fetch("bar/now", { cache: "no-store" });
      if (!res.ok) return;
      air = await res.json();
    } catch { return; }
    stagePaused = air.source === "paused";
    if (FRONT) {
      if (breakNote) breakNote.style.display = stagePaused ? "" : "none";
      if (stagePaused) { if (!audio.paused) audio.pause(); return; }
      if (liveNow && audio.paused) audio.play().catch(() => {});   // back on, or the page fell off the broadcast
    }
    if (!onAir || (air.source === "picked" && !FRONT)) return;
    const i = songs.findIndex((s) => s.id === air.song);
    if (i < 0) return;
    const playing = forcePlay || !audio.paused;
    if (i !== index) {
      pendingSeek = air.at;
      load(i, playing);
    } else if (playing && Math.abs(audio.currentTime - air.at) > 1.5) {
      if (audio.readyState > 0) audio.currentTime = air.at;
      else pendingSeek = air.at;
    } else if (!playing) {
      pendingSeek = air.at;
    }
  }

  const setShuffle = (on) => {
    shuffle = on;
    store.set("shuffle", on);
    $("shuffle").setAttribute("aria-pressed", String(on));
    makeOrder();
  };
  const setMuted = (on) => {
    audio.muted = on;
    store.set("muted", on);
    $("mute").innerHTML = icon(on ? "muted" : "sound");
    $("mute").setAttribute("aria-label", on ? "Unmute" : "Mute");
  };
  const setBoard = (name, open) => {
    $("board-" + name).classList.toggle("open", open);
    $("open-" + name).setAttribute("aria-pressed", String(open));
  };
  const flipBoard = (name) => setBoard(name, !$("board-" + name).classList.contains("open"));
  const setHidden = (on) => {
    ui.classList.toggle("hidden", on);
    store.set("hidden", on);
    if (on) { setBoard("songs", false); setBoard("lyrics", false); }
  };

  $("play").onclick = toggle;
  $("prev").onclick = prev;
  $("next").onclick = next;
  $("shuffle").onclick = () => setShuffle(!shuffle);
  $("mute").onclick = () => setMuted(!audio.muted);
  $("open-songs").onclick = () => flipBoard("songs");
  $("open-lyrics").onclick = () => flipBoard("lyrics");
  $("hide").onclick = () => setHidden(true);
  $("show").onclick = () => setHidden(false);
  $("lang").onclick = () => { lang = lang === "zh" ? "en" : "zh"; renderLyrics(); };
  document.querySelectorAll("[data-close]").forEach((b) => {
    b.onclick = () => setBoard(b.dataset.close.replace("board-", ""), false);
  });
  $("genres").onclick = (e) => {
    const tab = e.target.closest("[data-genre]");
    if (tab) setGenre(tab.dataset.genre);
  };
  $("song-rows").onclick = (e) => {
    const row = e.target.closest(".row");
    if (row) { setOnAir(false); load(+row.dataset.i, true); toStage(true, 0); }
  };
  $("onair").onclick = () => { setOnAir(true); toStage(true, 0, "air"); followAir(); };

  $("volume").value = store.get("volume", 0.8);
  audio.volume = +$("volume").value;
  $("volume").oninput = (e) => { audio.volume = +e.target.value; store.set("volume", audio.volume); };

  $("seek").oninput = (e) => { dragging = true; $("np-at").textContent = clock(+e.target.value); };
  $("seek").onchange = (e) => { setOnAir(false); audio.currentTime = +e.target.value; dragging = false; toStage(!audio.paused, +e.target.value); };

  // ---- the public page is a broadcast: it joins the show live, with no play button -----
  // Browsers won't start sound without a tap, so where they refuse it runs muted, in sync, until the first tap.
  let liveNow = false;
  async function startLive() {
    await followAir();
    audio.muted = store.get("muted", false);
    try { await audio.play(); liveNow = true; return; } catch {}
    audio.muted = true;
    audio.play().then(() => { liveNow = true; }).catch(() => {});
    const hint = document.createElement("div");
    hint.className = "word";
    hint.id = "tap-for-sound";
    hint.textContent = "Live now \u00b7 tap for sound";
    hint.style.cssText = "position:absolute;left:50%;top:8%;transform:translateX(-50%);padding:.6cqw 1.4cqw;font-size:1.5cqw;background:#0b0608cc;border:1px solid #a98f76;color:#f0dfc4;";
    ui.appendChild(hint);
    const sound = (e) => {
      removeEventListener("click", sound, true);
      removeEventListener("keydown", sound, true);
      hint.remove();
      // Tapping the mute button itself: its own handler runs next and flips this, so leave it ready to come on.
      audio.muted = e.target.closest?.("#mute") ? true : store.get("muted", false);
      liveNow = true;
      if (!stagePaused) audio.play().catch(() => {});
      followAir();
    };
    addEventListener("click", sound, true);
    addEventListener("keydown", sound, true);
  }

  // ---- audio events --------------------------------------------------------------
  const paint = () => {
    const playing = !audio.paused;
    $("play").innerHTML = icon(playing ? "pause" : "play");
    $("play").setAttribute("aria-label", playing ? "Pause" : "Play");
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  };
  // Backstage is the DJ booth: only a press here changes what's on stage, never a page opening or a tab closing.
  function toStage(on, at = audio.currentTime, mode = "pick") {
    if (FRONT) return;
    stagePaused = !on && mode === "pick";
    fetch("bar/playing", {
      method: "POST",
      body: JSON.stringify({ song: songs[index].id, at: String(at), on: on ? "true" : "false", mode }),
    }).catch(() => {});
  }
  setInterval(() => { if (onAir) followAir(); }, 2000);
  audio.addEventListener("play", paint);
  audio.addEventListener("pause", paint);
  audio.addEventListener("ended", () => {
    if (onAir) setTimeout(() => followAir(true), 1500);   // a moment for the stage to reach the end too
    else { step(1, true); toStage(true, 0); }
  });
  audio.addEventListener("loadedmetadata", () => {
    if (pendingSeek !== null) { audio.currentTime = pendingSeek; pendingSeek = null; }
    $("seek").max = Math.floor(audio.duration);
    $("np-len").textContent = clock(audio.duration);
  });
  audio.addEventListener("timeupdate", () => {
    if (dragging) return;
    $("seek").value = audio.currentTime;
    $("np-at").textContent = clock(audio.currentTime);
  });
  audio.addEventListener("error", () => {
    if (audio.getAttribute("src")) $("np-title").textContent = "Couldn't load this song";
  });

  // No media-session handlers: Safari, headphones and lock screens fire them on their own (a tab switch can send "pause"),
  // and on Backstage that would pause the whole show. Only a press on the DJ booth's own buttons touches the stage.

  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") { setBoard("songs", false); setBoard("lyrics", false); return; }
    if (e.key === " " && e.target.closest("button, input")) return;
    if (FRONT && " npsl".includes(e.key.toLowerCase())) return;
    const action = {
      " ": toggle, n: next, p: prev, s: () => setShuffle(!shuffle), m: () => setMuted(!audio.muted),
      l: () => flipBoard("songs"), y: () => flipBoard("lyrics"), h: () => setHidden(!ui.classList.contains("hidden")),
    }[e.key.toLowerCase()];
    if (action) { e.preventDefault(); action(); }
  });

  if (FRONT) {
    ["prev", "play", "next", "shuffle", "onair", "open-songs"].forEach((id) => { $(id).style.display = "none"; });
    $("seek").disabled = true;
    breakNote = document.createElement("div");
    breakNote.className = "word";
    breakNote.textContent = "The band's on a break";
    breakNote.style.cssText = "display:none;position:absolute;left:50%;top:14%;transform:translateX(-50%);padding:.6cqw 1.4cqw;font-size:1.5cqw;background:#0b0608cc;border:1px solid #a98f76;color:#f0dfc4;";
    ui.appendChild(breakNote);
  }

  // Start: everything set, nothing playing.
  setGenre(genre);
  setOnAir(onAir);
  setShuffle(shuffle);
  setMuted(store.get("muted", false));
  setHidden(store.get("hidden", false));
  load(index, false);
  if (FRONT) startLive();
  else if (onAir) followAir();
})();
