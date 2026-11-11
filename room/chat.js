// The Bar: read what's being said. Each table is its own room, so clicking one opens its log.
// Visitor text goes in with textContent, so a guest can't inject markup into this page.

(() => {
  const ui = document.getElementById("ui");
  const board = document.createElement("section");
  board.className = "board";
  board.id = "board-chat";
  board.setAttribute("aria-label", "Table talk");
  board.innerHTML = `
    <header><h2 id="chat-title">Table Talk</h2><button class="word" id="chat-close">Close</button></header>
    <nav class="chat-tabs" id="chat-tabs" aria-label="Choose a table"></nav>
    <div class="chat-seated" id="chat-seated"></div>
    <div class="scroll" id="chat-scroll"><div class="chat-lines" id="chat-lines"></div></div>`;
  ui.appendChild(board);

  const $ = (id) => document.getElementById(id);
  const open = () => board.classList.contains("open");
  // Every room, always, whether or not anyone's in it.
  let ROOMS = [
    ["bar", "Bar"],
    ...[1, 2, 3, 4, 5, 6].map((n) => [`table_${n}`, `Table ${n}`]),
    ...[1, 2, 3].map((n) => [`booth_${n}`, `Booth ${n}`]),
  ];
  fetch("room.json").then((r) => r.json()).then((r) => { if (r.rooms) ROOMS = r.rooms; }).catch(() => {});   // a scene lists its own
  let selected = "bar";
  let tables = {};
  let drawn = "";

  const button = document.createElement("button");
  button.className = "word";
  button.id = "open-chat";
  button.title = "Table talk (C)";
  button.textContent = "Chat";
  button.setAttribute("aria-pressed", "false");
  document.querySelector(".p4").insertBefore(button, $("hide"));

  const ago = (s) => (s < 60 ? "just now" : `${Math.floor(s / 60)}m ago`);

  function render() {
    const has = (name) => tables[name] && tables[name].lines.length;
    $("chat-tabs").replaceChildren(...ROOMS.map(([name, label]) => {
      const tab = document.createElement("button");
      tab.className = "word" + (has(name) ? " has-talk" : "");
      tab.textContent = label;
      tab.setAttribute("aria-pressed", String(name === selected));
      tab.onclick = () => { selected = name; drawn = ""; render(); };
      return tab;
    }));

    const table = tables[selected] || { seated: [], lines: [] };
    $("chat-title").textContent = ROOMS.find(([name]) => name === selected)[1];
    $("chat-seated").textContent = table.seated.length ? "Here now: " + table.seated.join(", ") : "Nobody's sitting here.";

    const signature = selected + JSON.stringify(table.lines.map((l) => [l.from, l.said]));
    const box = $("chat-scroll");
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    if (signature !== drawn) {
      const lines = table.lines;
      $("chat-lines").replaceChildren(...(lines.length ? lines.map((l) => {
        const row = document.createElement("p");
        row.className = "chat-line";
        const who = document.createElement("span"); who.className = "who"; who.textContent = l.from;
        const when = document.createElement("span"); when.className = "ago"; when.textContent = ago(l.ago);
        const said = document.createElement("span"); said.className = "said"; said.textContent = l.said;
        row.append(who, when, said);
        return row;
      }) : [Object.assign(document.createElement("p"), { className: "chat-empty", textContent: "Nothing's been said here yet." })]));
      drawn = signature;
      if (atBottom) box.scrollTop = box.scrollHeight;
    }
  }

  async function refresh() {
    if (!open()) return;
    try {
      const res = await fetch("bar/tables", { cache: "no-store" });
      if (res.ok) { tables = await res.json(); render(); }
    } catch {}
  }

  function setOpen(on) {
    board.classList.toggle("open", on);
    button.setAttribute("aria-pressed", String(on));
    if (on) { drawn = ""; refresh(); }
  }

  button.onclick = () => setOpen(!open());
  $("chat-close").onclick = () => setOpen(false);
  addEventListener("bar-table", (e) => {
    if (ui.classList.contains("hidden")) return;
    selected = e.detail;
    drawn = "";
    setOpen(true);
  });
  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest("input")) return;
    if (e.key === "Escape") setOpen(false);
    else if (e.key.toLowerCase() === "c") setOpen(!open());
  });
  setInterval(refresh, 2000);
})();
