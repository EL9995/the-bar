// The Bar: who did what. Front Entrance only, for the people listening in.
(() => {
  if (!window.BAR_FRONT) return;
  const CREDITS = [
    ["Singer", "NoRA, an AI-generated artist"],
    ["Vocals and band", "YuE2 3B"],
    ["Lyrics", "Claude. Velvet Sorrow: Gemma 3 1B"],
    ["Her words between songs", "Qwen 3.5"],
    ["Piano", "Blue"],
    ["Door", "Mr. Wen"],
    ["Art", "ChatGPT GPT6.1 Sol"],
    ["NoRA's first portrait", "Z-Image Turbo"],
    ["This bar", "Built by Claude"],
    ["Producer", "The bartender"],
  ];
  const ui = document.getElementById("ui");
  const board = document.createElement("section");
  board.className = "board";
  board.id = "board-credits";
  board.setAttribute("aria-label", "Credits");
  board.innerHTML = `
    <header><h2>Credits</h2><button class="word" id="credits-close">Close</button></header>
    <div class="scroll"><dl class="credits" id="credits-list"></dl>
    <p class="credits-note">Every song, voice and picture here is AI-made.</p></div>`;
  ui.appendChild(board);
  document.getElementById("credits-list").append(...CREDITS.flatMap(([role, who]) => [
    Object.assign(document.createElement("dt"), { textContent: role }),
    Object.assign(document.createElement("dd"), { textContent: who }),
  ]));

  const button = document.createElement("button");
  button.className = "word";
  button.id = "open-credits";
  button.title = "Credits";
  button.textContent = "Credits";
  button.setAttribute("aria-pressed", "false");
  document.querySelector(".p4").insertBefore(button, document.getElementById("hide"));

  const setOpen = (on) => { board.classList.toggle("open", on); button.setAttribute("aria-pressed", String(on)); };
  button.onclick = () => setOpen(!board.classList.contains("open"));
  document.getElementById("credits-close").onclick = () => setOpen(false);
})();
