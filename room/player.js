// The Bar: the music player, built into the wall panels. Silent until play is pressed.
// Keys: space play/pause, N next, P previous, S shuffle, M mute, L songs, Y lyrics, H hide.

(async () => {
  const ui = document.getElementById("ui");
  const audio = document.getElementById("audio");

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
  let onAir = store.get("onAir", true);
  let pendingSeek = null;
  let genre = store.get("genre", "all");

  const GENRES = [["all", "All"], ["torch", "Torch"], ["ballad", "Ballad"], ["lofi", "Lo-Fi"], ["other", "Others"]];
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
    if (autoplay) audio.play().catch(() => {});
  }

  const step = (dir, autoplay) => {
    const at = order.indexOf(index);
    load(order[(at + dir + order.length) % order.length], autoplay);
  };

  // ---- controls -----------------------------------------------------------------
  const toggle = () => {
    if (!audio.paused) { audio.pause(); return; }
    audio.play().catch(() => {});
    if (onAir) followAir();
  };
  const setOnAir = (on) => {
    onAir = on;
    store.set("onAir", on);
    $("onair").setAttribute("aria-pressed", String(on));
  };
  const prev = () => {
    setOnAir(false);
    if (audio.currentTime > 3) audio.currentTime = 0;
    else step(-1, !audio.paused);
  };
  const next = () => { setOnAir(false); step(1, !audio.paused); };

  // On Air: stay on whatever song and second the house set has reached.
  async function followAir(forcePlay) {
    let air;
    try {
      const res = await fetch("bar/now", { cache: "no-store" });
      if (!res.ok) return;
      air = await res.json();
    } catch { return; }
    if (!onAir || air.source === "picked") return;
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
    if (row) { setOnAir(false); load(+row.dataset.i, true); }
  };
  $("onair").onclick = () => { setOnAir(true); report(); followAir(); };

  $("volume").value = store.get("volume", 0.8);
  audio.volume = +$("volume").value;
  $("volume").oninput = (e) => { audio.volume = +e.target.value; store.set("volume", audio.volume); };

  $("seek").oninput = (e) => { dragging = true; $("np-at").textContent = clock(+e.target.value); };
  $("seek").onchange = (e) => { setOnAir(false); audio.currentTime = +e.target.value; dragging = false; };

  // ---- audio events --------------------------------------------------------------
  const paint = () => {
    const playing = !audio.paused;
    $("play").innerHTML = icon(playing ? "pause" : "play");
    $("play").setAttribute("aria-label", playing ? "Pause" : "Play");
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = playing ? "playing" : "paused";
  };
  // The server tells listening agents what's on, so it needs to know.
  function report() {
    fetch("bar/playing", {
      method: "POST",
      body: JSON.stringify({ song: songs[index].id, at: String(audio.currentTime), on: audio.paused ? "false" : "true", mode: onAir ? "air" : "pick" }),
    }).catch(() => {});
  }
  // Only a tab that's actually playing keeps reporting, so an idle tab can't talk over it.
  setInterval(() => { if (!audio.paused) report(); if (onAir) followAir(); }, 2000);
  ["play", "pause", "seeked"].forEach((name) => audio.addEventListener(name, report));
  audio.addEventListener("play", paint);
  audio.addEventListener("pause", paint);
  audio.addEventListener("ended", () => { if (onAir) followAir(true); else step(1, true); });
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

  if ("mediaSession" in navigator) {
    navigator.mediaSession.setActionHandler("play", () => audio.play());
    navigator.mediaSession.setActionHandler("pause", () => audio.pause());
    navigator.mediaSession.setActionHandler("previoustrack", prev);
    navigator.mediaSession.setActionHandler("nexttrack", next);
  }

  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape") { setBoard("songs", false); setBoard("lyrics", false); return; }
    if (e.key === " " && e.target.closest("button, input")) return;
    const action = {
      " ": toggle, n: next, p: prev, s: () => setShuffle(!shuffle), m: () => setMuted(!audio.muted),
      l: () => flipBoard("songs"), y: () => flipBoard("lyrics"), h: () => setHidden(!ui.classList.contains("hidden")),
    }[e.key.toLowerCase()];
    if (action) { e.preventDefault(); action(); }
  });

  // Start: everything set, nothing playing.
  setGenre(genre);
  setOnAir(onAir);
  setShuffle(shuffle);
  setMuted(store.get("muted", false));
  setHidden(store.get("hidden", false));
  load(index, false);
  if (onAir) followAir();
})();
