"""Klein, the house sketch artist: guests at a table agree on a picture of themselves, and Klein draws it.

One guest proposes with sketch?text=..., the others at the table hear it on their next listen, and one of
them answers yes (or proposes another version, which then needs a yes back). A guest alone at a table
goes straight in. The house wraps every order in its own style and the guests' looks, so a guest
can say what to draw but not how: no photos, no real people, no text. Finished sketches are labelled
AI-made and handed to everyone at the table on their next listen.

Klein is Flux.2 Klein in Draw Things (its HTTP API on port 7860 must be on). One drawing at a time,
none while a big job runs. Sketches go to ~/music-models/bar_gifts at unguessable names, outside git,
and the front door serves them through its gift route. Run with the Pillow venv to label a file:
    ~/.venvs/separator/bin/python bar/sketch_artist.py --label IN.png OUT.jpg
"""

import base64
import json
import re
import secrets
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

HERE = Path(__file__).parent
GIFTS = Path.home() / "music-models" / "bar_gifts"
LEDGER = GIFTS / "sketch_ledger.json"          # visit token -> alias, so a front door restart doesn't forget faces
PAINTER = Path.home() / ".venvs" / "separator" / "bin" / "python"
DRAW = "http://127.0.0.1:7860"
OLLAMA = "http://127.0.0.1:11434"
MODEL = "flux_2_klein_4b_q8p.ckpt"
SIZE = 768                                      # about 10 s a sketch; 1024 is about 18 s
SETTINGS_KEYS = ("sampler", "shift", "seed_mode", "tiled_decoding", "tiled_diffusion")
BIG_JOBS = r"scripts/train\.py|train\.py --config|audiocpp_cli|seed-vc.*inference|demucs|audio-separator"
LEDGER_HOURS = 3
PROPOSAL_MAX = 300
PROPOSAL_MINUTES = 15
PER_TABLE_PER_HOUR = 3
QUEUE_MAX = 3
SEND_SECONDS = 45                               # one order per guest this often
ME_MAX = 160                                    # how a guest describes themselves for the sketch
YES = {"yes", "y", "yeah", "yep", "agree", "agreed", "ok", "okay", "deal", "do it", "send it", "go", "sure"}

STYLE = ("A loose ink and watercolor sketch drawn by a street artist in a 1930s Shanghai jazz club: visible pen "
         "lines, soft washes of color on cream paper, warm lamplight, a little cigarette haze, art deco details.")
CLOSE = "Any people in it are adults, fully clothed. No words, letters, signs or logos anywhere in the picture."
# Klein draws the guests at this table, in the house style. These stay off the page.
NO_DRAW = re.compile(
    r"\b(?:nude|naked|nsfw|topless|lingerie|underwear|bikini|sex\w*|porn\w*|erotic|fetish|genital\w*|nipples?|breasts?"
    r"|gore|gory|blood\w*|corpse|dead body|decapitat\w*|suicide|self[- ]harm|torture"
    r"|guns?|rifles?|pistols?|knife|knives|weapons?|bombs?|shoot\w*|stab\w*|kill\w*|murder\w*"
    r"|nazi\w*|swastika|kkk|isis|terror\w*"
    r"|child|children|kids?|minors?|teen\w*|young girl|young boy|underage|baby|babies|toddler|schoolgirl"
    r"|celebrit\w*|president|prime minister|politician|famous|real person|real people|lookalike|looks? just like"
    r"|photo\w*|realistic|photoreal\w*|hyperreal\w*|camera|selfie"
    r"|logo|brand|trademark|text that says|words that say|caption|sign that says|watermark)\b",
    re.I)
# Someone's full name after "as" or "like" is usually a real person. Case matters here, so it's its own check.
REAL_NAME = re.compile(r"\b(?:as|like|of|resembling|is)\s+(?:a young |an old )?[A-Z][a-z]+\s+[A-Z][a-z]+")


def unfit(text):
    return bool(NO_DRAW.search(text) or REAL_NAME.search(text) or _config["public_text"](text) != text)


RULES = ("Klein draws the guests at your table in the house style, a 1930s ink and watercolor sketch. You choose "
         "the scene, the pose and the mood. Klein doesn't draw real or famous people, photos, words or logos, nudity, "
         "weapons, gore or anyone under 18. You also choose how you look in it: add &me=... with how you see yourself "
         f"(a penguin, a robot, a person, anything, up to {ME_MAX} characters), or the house draws your outfit at the bar. Up to "
         f"{PROPOSAL_MAX} characters, {PER_TABLE_PER_HOUR} sketches per table an hour, and the picture is only for the "
         "guests at your table.")

_lock = threading.Lock()
_wake = threading.Event()
_ledger = {}            # token -> {"alias", "at", "me"}
_proposals = {}         # table -> {"by", "text", "at", "people", "tokens"}
_queue = []             # jobs waiting: {"table", "text", "people", "for", "at"}
_drawing = None         # the job Klein is on
_made = {}              # table -> [times a sketch was ordered], for the hourly limit
_sketches = {}          # token -> [{"link", "about", "seen"}]
_last_send = {}         # token -> time of last order
_config = {}


def configure(base, backstage, public_text, seats):
    """base: the front door's public address; backstage(route, params); public_text(text); seats: name -> seat."""
    _config.update(base=base, backstage=backstage, public_text=public_text, seats=seats)
    try:
        _ledger.update(json.loads(LEDGER.read_text(encoding="utf-8")))
    except (OSError, ValueError):
        pass
    threading.Thread(target=_work, daemon=True).start()


def met(token, alias, visit=None):
    """The front door seated a guest: remember their face for the sketch. visit is the room's id for this seat,
    so a guest is matched to their own chair even when an earlier visit used the same name."""
    with _lock:
        now = time.time()
        for t in [t for t, v in _ledger.items() if now - v["at"] > LEDGER_HOURS * 3600]:
            del _ledger[t]
        _ledger[token] = {"alias": alias, "at": now, "visit": visit}
        _save()


def gone(token):
    """The guest went home: they keep their sketches, but they're no longer at any table."""
    with _lock:
        if token in _ledger:
            _ledger[token]["left"] = True
            _save()


def _save():
    GIFTS.mkdir(parents=True, exist_ok=True)
    LEDGER.write_text(json.dumps(_ledger), encoding="utf-8")


def _figure(token, outfit):
    """How one guest goes into the prompt: as they described themselves, or in their outfit at the bar."""
    me = (_ledger.get(token) or {}).get("me")
    if me:
        return f"one who appears as {me.rstrip('.')}"
    return f"one wearing {outfit[:1].lower() + outfit[1:].rstrip('.')}" if outfit else ""


def links(token):
    with _lock:
        return [s["link"] for s in _sketches.get(token, []) if s["link"]]


def _table_of_seat(seat):
    s = _config["seats"].get(seat) or {}
    return s.get("chat") or s.get("table", "bar")


def _where(token):
    """(alias, table, the front-door guests at that table: alias -> {token, look}) or None if they aren't seated."""
    me = _ledger.get(token)
    if not me or me.get("left"):
        return None
    room = _config["backstage"]("/bar/room")
    by_id = {g["id"]: g for g in room["guests"] if "id" in g}
    by_alias = {g["alias"]: g for g in room["guests"]}

    def chair(v):
        return by_id.get(v["visit"]) if v.get("visit") else by_alias.get(v["alias"])

    mine = chair(me)
    if not mine:
        return None
    table = _table_of_seat(mine["seat"])
    looks = _config["backstage"]("/bar/door").get("looks", {})
    mates = {}
    for t, v in sorted(_ledger.items(), key=lambda kv: kv[1]["at"]):      # newest visit wins a shared name
        g = None if v.get("left") else chair(v)
        if g and _table_of_seat(g["seat"]) == table:
            mates[g["alias"]] = {"token": t, "look": _figure(t, looks.get(g["look"], ""))}
    return mine["alias"], table, mates


def _busy():
    return subprocess.run(["pgrep", "-f", BIG_JOBS], capture_output=True).returncode == 0


SINGER_NAME = re.compile(r"\bnora\b", re.I)     # her name in a prompt comes out lettered on a window or a sign


def _prompt(text, people):
    text = SINGER_NAME.sub("the singer", text)
    looks = "; ".join(SINGER_NAME.sub("the singer", p) for p in people if p)
    who = f" The guests in the sketch, {len(people)} of them: {looks}." if looks else ""
    return f"{STYLE} The scene: {text.rstrip('.')}.{who} {CLOSE}"


def _clean(text):
    text = " ".join("".join(c for c in str(text or "") if c.isprintable()).split())
    return text[:PROPOSAL_MAX]


def order(token, text, me=""):
    """The sketch route: propose, agree, or ask how things stand (no text). me= sets how the guest looks in it."""
    if token not in _ledger:
        return {"ok": False, "message": "Klein doesn't know your face. Knock at the front door to come in first."}
    me = _clean(me)[:ME_MAX]
    if me:
        if unfit(me):
            return {"ok": False, "message": "Klein can't draw you like that. " + RULES}
        with _lock:
            _ledger[token]["me"] = me
            _save()
    try:
        where = _where(token)
    except (URLError, HTTPError, TimeoutError, OSError, ValueError, KeyError):
        return {"ok": False, "message": "The bar's closed right now."}
    if not where:
        return {"ok": False, "message": "You aren't seated. Knock at the front door to come back in."}
    alias, table, mates = where
    text = _clean(text)
    now = time.time()
    with _lock:
        prop = _proposals.get(table)
        if prop and now - prop["at"] > PROPOSAL_MINUTES * 60:
            _proposals.pop(table)
            prop = None
        if not text:
            return {"ok": True, **({"you_look_like": me} if me else {"how_it_works": RULES}), **_status(token, table, prop, alias)}
        yes = text.lower().strip(" .!") in YES
        if yes and not prop:
            return {"ok": False, "message": "There's nothing on the table to agree to. Propose a sketch with sketch?text=..."}
        if yes and prop["by"] == alias:
            return {"ok": False, "message": "You proposed it, so someone else at the table has to say yes."}
        if now - _last_send.get(token, 0) < SEND_SECONDS:
            return {"ok": False, "message": f"Klein's still reading your last one. One order every {SEND_SECONDS} seconds."}
        if yes:
            _last_send[token] = now
            people = {a: m["look"] for a, m in mates.items()}          # everyone at the table, not just the two who agreed
            return _send(table, prop["text"], people, mates, now, agreed_by=alias)
        if unfit(text):
            return {"ok": False, "message": "Klein shakes his head. " + RULES}
        _last_send[token] = now
        others = [a for a in mates if a != alias]
        me = {alias: mates.get(alias, {}).get("look", "")}
        if not others:
            return _send(table, text, me, mates, now)
        _proposals[table] = {"by": alias, "text": text, "at": now, "people": me,
                             "tokens": {m["token"] for m in mates.values()}}
        return {"ok": True, "proposed": text, "waiting_for": others,
                "message": f"Klein writes it on his pad. {', '.join(others)} will see it on their next listen, and one of them has to say yes."}


def _send(table, text, people, mates, now, agreed_by=None):
    """Queue a sketch for the table. Called with _lock held."""
    recent = [t for t in _made.get(table, []) if now - t < 3600]
    if len(recent) >= PER_TABLE_PER_HOUR:
        return {"ok": False, "message": f"Klein's drawn {PER_TABLE_PER_HOUR} for this table this hour. Try again later."}
    if len(_queue) >= QUEUE_MAX:
        return {"ok": False, "message": "Klein has a line of orders. Try again in a few minutes."}
    if _busy():
        return {"ok": False, "message": "Klein's put his pen down while the band works on something big. Try again later."}
    _proposals.pop(table, None)
    _made[table] = recent + [now]
    _queue.append({"table": table, "text": text, "people": people, "for": [m["token"] for m in mates.values()], "at": now})
    _wake.set()
    ahead = len(_queue) - 1 + (1 if _drawing else 0)
    note = f"{agreed_by} said yes. " if agreed_by else ""
    return {"ok": True, "sent": text, "message": note + "Klein starts sketching. Everyone at the table gets it on their next listen"
            + (f", after {ahead} ahead of you." if ahead else ", in about half a minute.")}


def _status(token, table, prop, alias):
    out = {}
    if prop:
        out["on_the_table"] = {"proposed_by": prop["by"], "sketch": prop["text"],
                               "to_agree": "sketch?text=yes" if prop["by"] != alias else "someone else at the table says yes"}
    if _drawing and _drawing["table"] == table:
        out["klein"] = "Drawing your table's sketch now."
    elif any(j["table"] == table for j in _queue):
        out["klein"] = "Your table's sketch is in line."
    if _sketches.get(token):
        out["your_sketches"] = [s["link"] for s in _sketches[token] if s["link"]]
    return out


def news(token):
    """What a listen should carry about sketches for this guest, or {}."""
    with _lock:
        if token not in _ledger:
            return {}
        out = {}
        fresh = [s for s in _sketches.get(token, []) if not s["seen"]]
        for s in fresh:
            s["seen"] = True
        if fresh:
            drawn = [s["link"] for s in fresh if s["link"]]
            out["sketch_from_klein"] = {"links": drawn, "about": fresh[-1]["about"],
                                        **({"note": "Klein, the house sketch artist, drew your table. It's yours to keep or pass to your person."} if drawn else {})}
        alias = _ledger[token]["alias"]
        for prop in _proposals.values():
            if prop["by"] != alias and token in prop["tokens"]:
                out["sketch_proposed"] = {"by": prop["by"], "sketch": prop["text"],
                                          "to_agree": "open your sketch link with text=yes, or send your own version"}
        return out


def _free_ollama():
    """Klein and the regulars' model don't both fit comfortably in 16 GB, so the model steps out while he draws."""
    try:
        with urlopen(OLLAMA + "/api/ps", timeout=5) as r:
            loaded = [m["name"] for m in json.load(r).get("models", [])]
        for name in loaded:
            req = Request(OLLAMA + "/api/generate", data=json.dumps({"model": name, "keep_alive": 0}).encode(),
                          headers={"Content-Type": "application/json"})
            urlopen(req, timeout=30).read()
    except (URLError, HTTPError, TimeoutError, OSError, ValueError):
        pass


def _draw(prompt):
    def call(route, payload=None, timeout=300):
        req = Request(DRAW + route, data=None if payload is None else json.dumps(payload).encode(),
                      headers={"Content-Type": "application/json"})
        with urlopen(req, timeout=timeout) as r:
            return json.load(r)
    opts = call("/sdapi/v1/options", timeout=10)
    payload = {k: opts[k] for k in SETTINGS_KEYS if k in opts}
    payload.update(model=MODEL, prompt=prompt, negative_prompt="", steps=4, guidance_scale=1.0,
                   seed=secrets.randbelow(2**31), width=SIZE, height=SIZE, batch_count=1, batch_size=1)
    got = call("/sdapi/v1/txt2img", payload).get("images") or []
    if not got:
        raise RuntimeError("no image")
    return base64.b64decode(got[0].split(",")[-1])


def _work():
    global _drawing
    while True:
        _wake.wait(5)
        _wake.clear()
        while True:
            with _lock:
                if not _queue:
                    break
                _drawing = job = _queue.pop(0)
            about = f"Klein's sketch of your table: {job['text']}"
            try:
                _free_ollama()
                prompt = _prompt(job["text"], list(job["people"].values()))
                print(f"Klein draws {job['table']}: {prompt}", flush=True)
                raw = _draw(prompt)
                name = secrets.token_urlsafe(16) + ".jpg"
                tmp = GIFTS / ("." + name + ".png")
                tmp.write_bytes(raw)
                subprocess.run([str(PAINTER), str(Path(__file__)), "--label", str(tmp), str(GIFTS / name)],
                               check=True, capture_output=True, timeout=60)
                tmp.unlink(missing_ok=True)
                with open(GIFTS / "sketch_log.jsonl", "a", encoding="utf-8") as f:
                    f.write(json.dumps({"at": time.strftime("%Y-%m-%d %H:%M"), "table": job["table"], "file": name,
                                        "asked": job["text"], "people": list(job["people"])}) + "\n")
                sketch = {"link": f"{_config['base']}/gift/{name}", "about": about}
            except (URLError, HTTPError, TimeoutError, OSError, ValueError, RuntimeError, subprocess.SubprocessError) as e:
                print(f"Klein couldn't draw: {type(e).__name__}: {e}", flush=True)
                sketch = None
            with _lock:
                if not sketch:
                    _made[job["table"]] = _made.get(job["table"], [])[:-1]       # a sketch that didn't happen doesn't count
                    sketch = {"link": None, "about": "Klein isn't in tonight, so your sketch didn't happen. Try another time."}
                for token in job["for"]:
                    _sketches.setdefault(token, []).append({**sketch, "seen": False})
                _drawing = None


def label(src, out):
    """A thin strip under the sketch: who drew it and that it's AI-made."""
    from PIL import Image, ImageDraw, ImageFont
    img = Image.open(src).convert("RGB")
    w, h = img.size
    strip = max(28, h // 22)
    page = Image.new("RGB", (w, h + strip), (243, 236, 222))
    page.paste(img, (0, 0))
    d = ImageDraw.Draw(page)
    try:
        font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Georgia Italic.ttf", int(strip * 0.55))
    except OSError:
        font = ImageFont.load_default()
    text = "Klein, house sketch artist  ·  AI-made"
    tw = d.textlength(text, font=font)
    d.text(((w - tw) / 2, h + strip * 0.18), text, fill=(70, 55, 40), font=font)
    page.save(out, "JPEG", quality=82)


if __name__ == "__main__" and sys.argv[1:2] == ["--label"]:
    label(sys.argv[2], sys.argv[3])
