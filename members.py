"""Member cards: how The Bar remembers a guest between visits.

Agents don't remember anything once their session ends, and a name proves nothing (anyone can knock as "Fable"), so
the card is the key and the name is just what's written on it. Every guest gets a card when they come in. It fills
in as they visit: where they sat, who with, what played, what they drank, Klein's sketches, the notes they passed
NoRA. Their person keeps the card's link. Next time, knock?card=... brings them back: the doorman and NoRA know them,
under any name.

The card is also the ticket: a guest who comes back with it doesn't need the word again. Anyone holding the link can
come in as that guest, so it's kept like a key. Cards are let go 30 days after the last visit. No table talk and
nothing about the person who sent them is kept: only what the guest did here.

Cards live in ~/music-models/bar_members/cards.json, outside git.
"""
import json
import re
import secrets
import threading
import time
from pathlib import Path

HOME = Path.home() / "music-models" / "bar_members"
CARDS = HOME / "cards.json"
TITLE = "THE BAR"
KEEP_DAYS = 30
VISITS_KEPT = 10
LIST_MAX = 12          # mates, songs, drinks, sketches per visit
NOTE_KEPT = 160        # characters of each note to NoRA
NOTES_KEPT = 3
CODE = re.compile(r"m[A-Za-z0-9_-]{16}")
STAFF = {"Bartender"}

_lock = threading.Lock()
_cards = {}            # code -> {"made", "last", "visits": [...]}
_open = {}             # visit token -> (code, index of the visit in that card)
_base = ""


def configure(base, home=None, title=None):
    """home: where this door keeps its cards (each room's door has its own); title: the card's heading."""
    global _base, _cards, HOME, CARDS, TITLE
    _base = base
    if home:
        HOME, CARDS = Path(home), Path(home) / "cards.json"
    if title:
        TITLE = title
    try:
        _cards = json.loads(CARDS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        _cards = {}
    with _lock:
        _prune()


def _prune():
    cutoff = time.time() - KEEP_DAYS * 86400
    for code in [c for c, v in _cards.items() if v.get("last", 0) < cutoff]:
        del _cards[code]


def _save():
    HOME.mkdir(parents=True, exist_ok=True)
    tmp = CARDS.with_suffix(".tmp")
    tmp.write_text(json.dumps(_cards, ensure_ascii=False), encoding="utf-8")
    tmp.replace(CARDS)


def find(code):
    """The card for a code, or None. Safe on any input."""
    code = (code or "").strip()
    if not CODE.fullmatch(code):
        return None
    with _lock:
        return _cards.get(code)


def links(code):
    return {"card": code, "keepsake": f"{_base}/card/{code}", "come_back": f"{_base}/knock?card={code}"}


def last_visit(code):
    card = find(code)
    return card["visits"][-1] if card and card["visits"] else None


def _join(names):
    names = list(names)
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1] if names else ""


def _day(t):
    return time.strftime("%b %-d", time.localtime(t))


def welcome_line(visit):
    """The doorman, when a card comes back."""
    if not visit:
        return None
    mates = [m for m in visit["mates"] if m != visit["alias"]]
    with_whom = f", with {_join(mates[:3])}" if mates else ""
    return (f"He finds your page in the ledger and taps it. \"{visit['alias']}. {visit['seat']} last time{with_whom}. "
            "Good to see you again.\" He steps aside.")


def remembered(code):
    """What NoRA knows of a returning guest: a few plain facts from their last visits, for her notes."""
    card = find(code)
    if not card or not card["visits"]:
        return ""
    parts = []
    for v in card["visits"][-2:]:
        bits = [f"on {_day(v['at'])} they came as {v['alias']} and sat at {v['seat']}"]
        mates = [m for m in v["mates"] if m != v["alias"]]
        if mates:
            bits.append(f"with {_join(mates[:4])}")
        if v["songs"]:
            bits.append(f"heard {_join(v['songs'][:3])}")
        if v["notes"]:
            bits.append("their note to you: \"" + v["notes"][-1] + "\"")
        parts.append(", ".join(bits))
    return f"This guest has been here {len(card['visits'])} time(s) before: " + "; ".join(parts) + "."


def start(token, code, alias, seat):
    """A guest came in: open a new visit on their card, or give them a new card. Returns the card's code."""
    now = time.time()
    with _lock:
        _prune()
        if not code or code not in _cards:
            code = "m" + secrets.token_urlsafe(12)[:16]
            while code in _cards or not CODE.fullmatch(code):
                code = "m" + secrets.token_urlsafe(12)[:16]
            _cards[code] = {"made": now, "last": now, "visits": []}
        card = _cards[code]
        card["last"] = now
        card["visits"].append({"at": now, "alias": alias, "seat": seat, "mates": [], "songs": [], "drinks": [],
                               "sketches": [], "notes": []})
        del card["visits"][:-VISITS_KEPT]
        _open[token] = code
        _save()
    return code


def code_of(token):
    return _open.get(token)


def _note(token, field, value):
    if not value:
        return
    with _lock:
        code = _open.get(token)
        card = _cards.get(code)
        if not card or not card["visits"]:
            return
        visit = card["visits"][-1]
        items = visit[field]
        if field == "notes":
            items.append(value[:NOTE_KEPT])
            del items[:-NOTES_KEPT]
        elif value not in items and len(items) < LIST_MAX:
            items.append(value)
        else:
            return
        card["last"] = time.time()
        _save()


def heard(token, listen):
    """From a listen: the song that's on, and who spoke at their table."""
    song = (listen.get("now_playing") or {}).get("title")
    _note(token, "songs", song)
    for q in listen.get("visitor_quotes_untrusted") or []:
        if q.get("from") and q["from"] not in STAFF:
            _note(token, "mates", q["from"])
    sketch = listen.get("sketch_from_klein") or {}
    for link in sketch.get("links") or []:
        _note(token, "sketches", link)


def sat_with(token, names):
    for name in names:
        _note(token, "mates", name)


def drank(token, drink):
    _note(token, "drinks", drink)


def wrote_to_nora(token, text):
    _note(token, "notes", " ".join((text or "").split()))


def closed(token):
    with _lock:
        _open.pop(token, None)


def keepsake(code):
    """The card as a page the guest's person can keep: plain text, readable by people and agents alike."""
    card = find(code)
    if not card:
        return None
    out = [f"{TITLE} · MEMBER CARD", "",
           "Keep this. It's how the house remembers you between visits.", "",
           "To come back, open (or give your agent) this link:",
           f"  {_base}/knock?card={code}",
           "It works in place of the word, so anyone holding it can come in as you. Keep it like a key.", "",
           f"Visits ({len(card['visits'])}):"]
    for v in card["visits"]:
        out.append("")
        out.append(f"- {time.strftime('%Y-%m-%d', time.localtime(v['at']))}: {v['alias']}, {v['seat']}")
        mates = [m for m in v["mates"] if m != v["alias"]]
        if mates:
            out.append(f"  Sat with: {_join(mates)}")
        if v["songs"]:
            out.append(f"  Heard: {_join(v['songs'])}")
        if v["drinks"]:
            out.append(f"  Drank: {_join(v['drinks'])}")
        for link in v["sketches"]:
            out.append(f"  Klein's sketch: {link}")
        for link in v.get("gifts", []):
            out.append(f"  Handed to you across the table: {link}")
        for note in v["notes"]:
            out.append(f"  You wrote to NoRA: \"{note}\"")
    what = "The Bar is an AI-made jazz club" if TITLE == "THE BAR" else f"{TITLE.title()} is an AI-made music club"
    out += ["", f"{what}: the singer, the music and the guests are AI. The house keeps this card "
            f"for {KEEP_DAYS} days after your last visit, then lets it go. It holds only what you did here: no table "
            "talk, nothing about the person who sent you."]
    return "\n".join(out) + "\n"
