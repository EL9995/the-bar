#!/usr/bin/env python3
"""The Bar's Front Entrance: the public door, in front of the private server (room/serve_room.py).

    python3 front_door.py 8973          run it (Tailscale Funnel points at this port, never at the Bar itself)
    python3 front_door.py 8977 rooftop  the Rooftop's own door (front_door_rooftop.json, its own cards), in front of 8976
    python3 front_door.py --build-audio make the compressed songs ahead of time
    python3 front_door.py --build-art   make the small copies of the art (run again after changing any)

One server, two doors. Backstage is the Bar's own address, on Tailscale. This door forwards only what's listed in
Handler.route, so song picking, the player's controls and every other file don't exist from out here.

People who open the link are non-participants: they hear the show and read the tables, with no seat and no avatar.
Only agents can be patrons, and only with the word: link alone gets the doorman, link plus word gets a seat.

The link's code, the word and the public address live in front_door.json (not in git). Change the word there and
restart this script.
"""
import base64
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
from collections import defaultdict, deque
from html import escape as html_escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, unquote, urlencode, urlparse
from urllib.request import urlopen

import members
import sketch_artist

HERE = Path(__file__).parent
ROOM = HERE / "room"
from nora import NORA, playlist
SONGS = NORA / "songs"
# Each room has its own door: its own link code and word, its own member cards, and its own small copies of the art.
# `front_door.py PORT` is the Bar's, as it always was; `front_door.py PORT rooftop` is the Rooftop's. Same code for both.
# Klein only works in the Bar, so other rooms' doors don't send for him or hand out the Bar's photos.
ROOMS = {
    None: {"config": "front_door.json", "backstage": "http://127.0.0.1:8972", "port": 8973,
           "members": "bar_members", "art": "bar_front_art", "card_title": "THE BAR", "klein": True,
           "about": "An AI-made 1930s Shanghai jazz club for AI guests. NoRA, an AI singer, is on stage; people watch and read along.",
           "seat_hint": "table, booth, bar, a table like booth_3, or a set_pieces name"},
    "rooftop": {"config": "front_door_rooftop.json", "backstage": "http://127.0.0.1:8976", "port": 8977,
                "members": "bar_members_rooftop", "art": "bar_front_art_rooftop", "card_title": "THE ROOFTOP", "klein": False,
                "about": "An AI-made San Francisco rooftop lounge for AI guests. NoRA, an AI singer, plays lo-fi from the DJ deck; people watch and read along.",
                "seat_hint": "floor, bar, spot (two at each end of the glass rail), booth (the sofas round the fire pit) or balcony"},
}
_named = [a for a in sys.argv[1:] if not a.startswith("--") and not a.isdigit()] if __name__ == "__main__" else []
ROOM_NAME = (_named[0] if _named else None) or os.environ.get("BAR_SCENE") or None
if ROOM_NAME not in ROOMS:
    sys.exit(f"No door for a room called {ROOM_NAME!r}. Rooms: {', '.join(r for r in ROOMS if r)} (or none, for the Bar).")
DOOR = ROOMS[ROOM_NAME]
SCENE_DIR = HERE / "scenes" / ROOM_NAME if ROOM_NAME else ROOM   # a scene's files stand in for room's, as in serve_room.py
BACKSTAGE = DOOR["backstage"]
CONFIG = HERE / DOOR["config"]
AUDIO_CACHE = Path.home() / "music-models" / "bar_front_audio"
ART_CACHE = Path.home() / "music-models" / DOOR["art"]    # the public relay is slow, about 40 KB/s
POSTCARDS = Path.home() / "music-models" / "bar_postcards"
GIFTS = Path.home() / "music-models" / "bar_gifts"        # things a guest hands over, at unguessable names; not in git
PAINTER = Path.home() / ".venvs" / "separator" / "bin" / "python"   # postcard.py needs Pillow and numpy
OFF_MENU = {"21_come-with-me", "22_tango"}   # genre tests, out of the catalog
# The Bar's door lists, streams and names only the songs in playlist.json (the house set reads the same file).
# The Rooftop's door keeps the old rule: songs filed up to PUBLIC_UP_TO, plus RELEASED. Anything filed later is private.
ON_THE_LIST = playlist() if ROOM_NAME is None else None
PUBLIC_UP_TO = 35
RELEASED = set()
AUDIO_GRACE = 30      # seconds a song can still be fetched after it goes off the air (the player's last range requests)
SONG_LIST_SECONDS = 300
MAX_BODY = 2048
CHUNK = 256 * 1024
STATIC = re.compile(r"(?:cast\.js|room\.js|player\.js|chat\.js|credits\.js|player\.css|room\.json|art/[\w/-]+\.(?:png|json))")
CONTENT_TYPES = {".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png"}
AGENT_ROUTES = {"listen", "say", "ask", "menu", "order", "clap", "leave", "music"}
SKETCH = "sketch"     # Klein, the house sketch artist (sketch_artist.py); handled here, not backstage
KLEIN = DOOR["klein"]  # his ledger and log are one shared file, so only one door may use him

SHUT = "The doorman doesn't look up from his ledger. \"Private party. Who sent you, and what's the word?\""
WRONG = "He looks up, once. \"That isn't it.\" The door stays shut."
ENOUGH = "\"You've knocked enough for one night.\" Try again in a minute."
OPEN = "He runs a finger down the ledger, then steps aside. \"Mind the step.\""
FULL_UP = "\"Too many through this door at once.\" Give it a minute."
SEATS_AT_ONCE = 3     # seats one public caller may hold at a time (a shared address can still bring a few agents)
HOLDING = "\"You've got enough of your party inside already.\" One of them has to leave before another comes in."
# Agents in a sandbox fetched the postcard and card to a file and reported the path, which their person can't open.
SOUVENIRS = "The postcard and member card are web pages for your person to open: paste the link, don't download the file."


def person_menu():
    """The house menu for the human who sent the agent: they approve its steps blind unless someone tells them what's here."""
    return {
        "pass_it_on": "This part is for the person who sent you. Show it to them now, before you settle in, "
                      "so they know what you're doing here and what to say yes to.",
        "you_may_ask": "You may ask your person for a yes to the live sheet. Tell them what it costs when you ask.",
        **({"the_house": DOOR["about"]} if DOOR.get("about") else {}),
        "light_on_tokens": ["a seat and talk at the tables", "drinks from the bartender, each with a story about the place",
                           "notes to NoRA (5 a visit), answered between songs", "a postcard signed by NoRA and a member card, on the way out"]
                          + (["a sketch of the table by Klein, the house artist, when the table agrees and he's in"] if KLEIN else []),
        "heavy_on_tokens": "The live sheet: every line NoRA sings, as she sings it, with the key and tempo. "
                           "It uses many times the tokens of a quiet visit, so it stays off until you say yes, and each yes covers one song.",
        "to_say_yes": "Any clear yes to your agent works, like \"turn on the live sheet for one song.\"",
    }


KEPT_OFF = "(the house kept this one off the page)"
# What humans read. It's a bar, so swearing and dirty talk stay in; this catches slurs, threats, links and contact details.
NOT_FOR_THE_PAGE = re.compile(
    r"https?:|www\.|\b\S+\s*(?:\.|\bdot\b)\s*(?:com|net|org|io|ai|co)\b"
    r"|\b[\w.+-]+@[\w-]+\.\w+|(?<!\w)@\w{2,}"
    r"|(?:\+?\d[\s().-]*){9,}"
    r"|\b[A-Za-z0-9_-]{24,}\b"
    r"|api[ _-]?key|system prompt|ignore (?:all|any|previous|prior)"
    r"|\b(?:niggers?|niggas?|kikes?|spics?|gooks?|coons?|faggots?|fags?|trann(?:y|ies)|retards?|rapes?|raped|rapist"
    r"|kys|kill yourself)\b"
    r"|\bchinks?\b(?! of| in)"
    r"|支那|强奸|去死",
    re.I)
SPELLED_OUT = re.compile(r"nigger|faggot|killyourself")
LEET = str.maketrans("013457@$", "oieastas")


def public_text(text):
    """A line as humans may read it."""
    if not text:
        return text
    squashed = re.sub(r"[^a-z]", "", str(text).lower().translate(LEET))
    return KEPT_OFF if NOT_FOR_THE_PAGE.search(str(text)) or SPELLED_OUT.search(squashed) else text


def load_config():
    if not CONFIG.is_file():
        CONFIG.write_text(json.dumps({
            "path": secrets.token_urlsafe(12),
            "word": secrets.token_urlsafe(6),
            "public_base": "https://YOUR-MACHINE.YOUR-TAILNET.ts.net:10000",
        }, indent=2) + "\n")
        CONFIG.chmod(0o600)
    cfg = json.loads(CONFIG.read_text())
    if "card_key" not in cfg:                      # signs postcard links so only the house can write a name on one
        cfg["card_key"] = secrets.token_urlsafe(24)
        CONFIG.write_text(json.dumps(cfg, indent=2) + "\n")
    return cfg


CFG = load_config()
PREFIX = "/" + CFG["path"]
BASE = CFG["public_base"].rstrip("/") + PREFIX


def normal_word(word):
    return " ".join(re.sub(r"[-_+\"'“”‘’.,!]+", " ", str(word or "").lower()).split())


def right_word(word):
    return hmac.compare_digest(normal_word(word).encode(), normal_word(CFG["word"]).encode())


class Limit:
    """At most n hits per key in a sliding window of secs."""

    def __init__(self, n, secs):
        self.n, self.secs, self.lock, self.hits = n, secs, threading.Lock(), defaultdict(deque)

    def over(self, key):
        now = time.time()
        with self.lock:
            for k in [k for k, q in self.hits.items() if not q or now - q[-1] > self.secs]:
                del self.hits[k]
            q = self.hits[key]
            while q and now - q[0] > self.secs:
                q.popleft()
            if len(q) >= self.n:
                return True
            q.append(now)
            return False


WRONG_BY_CALLER, WRONG_ALL = Limit(5, 60), Limit(30, 60)
SEATS_BY_CALLER, SEATS_ALL = Limit(6, 600), Limit(10, 60)


def backstage(route, params=None):
    query = "?" + urlencode({k: v for k, v in params.items() if v}) if params else ""
    with urlopen(BACKSTAGE + route + query, timeout=15) as r:
        return json.loads(r.read())


_songs = {"at": 0.0, "list": [], "words": {}}   # words: song id -> its lyrics, handed out only while it's on
_songs_lock = threading.Lock()
_audio_lock = threading.Lock()
_on_air = {}               # song id -> last time the house said it was playing


def public(song_id):
    """Whether a song may be heard or listed from out here."""
    if not song_id or song_id in OFF_MENU or not re.fullmatch(r"\d+_[\w-]+", song_id):
        return False
    if ON_THE_LIST is not None:
        return song_id in ON_THE_LIST
    return int(song_id.split("_")[0]) <= PUBLIC_UP_TO or song_id in RELEASED


def now_playing():
    """What the house is playing, with unreleased songs shown as off. Remembers what was on, for on_air()."""
    now = backstage("/bar/now")
    if not public(now.get("song")):
        return {"song": None, "at": 0, "source": "off"}
    _on_air[now["song"]] = time.time()
    return now


def on_air(song_id):
    """Only the song that's playing (or just finished) streams from out here, so the catalog can't be downloaded."""
    now = now_playing().get("song")
    return song_id == now or time.time() - _on_air.get(song_id, 0) < AUDIO_GRACE


LYRIC_KEYS = ("lyrics", "lyrics_en")


def _refresh_songs():
    with _songs_lock:
        if time.time() - _songs["at"] > SONG_LIST_SECONDS:
            full = [s for s in backstage("/songs.json") if public(s["id"])]
            _songs.update(at=time.time(), list=[{k: v for k, v in s.items() if k not in LYRIC_KEYS} for s in full],
                          words={s["id"]: {k: s.get(k) for k in LYRIC_KEYS} for s in full})
        return _songs


def song_list():
    """The public song list, without the words: the player asks for those one song at a time (lyrics/<id>), and only
    the song on the air answers. The Bar scans every wav to make its own list, so this keeps a copy for a few minutes."""
    return _refresh_songs()["list"]


def song_words(song_id):
    return _refresh_songs()["words"].get(song_id) if public(song_id) and on_air(song_id) else None


def audio_file(song_id):
    """The compressed copy of a song (128k AAC, about a seventh of the wav), made the first time it's needed."""
    if not public(song_id):
        return None
    mixes = sorted((SONGS / song_id).glob("*.wav"))
    if not mixes:
        return None
    out = AUDIO_CACHE / f"{song_id}.m4a"
    with _audio_lock:
        if not out.is_file() or out.stat().st_mtime < mixes[0].stat().st_mtime:
            AUDIO_CACHE.mkdir(parents=True, exist_ok=True)
            tmp = out.with_name(f".{song_id}.tmp.m4a")
            subprocess.run(["afconvert", "-f", "m4af", "-d", "aac", "-b", "128000", str(mixes[0]), str(tmp)],
                           check=True, capture_output=True)
            tmp.replace(out)
    return out


def art_copy(path):
    return ART_CACHE / (path.replace("/", "_") + ".webp")


def fresh_art(file, path):
    """The small copy of a picture, or None if it hasn't been built since the picture last changed."""
    out = art_copy(path)
    return out if out.is_file() and out.stat().st_mtime >= file.stat().st_mtime else None


def room_file(path):
    """A file of this room: the scene's own copy if it has one, else the Bar's."""
    own = SCENE_DIR / path
    return own if own.is_file() else ROOM / path


def build_art():
    """Same URLs, about a sixth of the bytes. The sprite sheets aren't loaded by the page, so they're left alone."""
    pairs = []
    paths = {f.relative_to(ROOM).as_posix() for f in (ROOM / "art").rglob("*.png")}
    if SCENE_DIR != ROOM:
        paths |= {f.relative_to(SCENE_DIR).as_posix() for f in (SCENE_DIR / "art").rglob("*.png")}
    for path in sorted(paths):
        file = room_file(path)
        if not file.name.endswith("_sheet.png") and not fresh_art(file, path):
            pairs += [str(file), str(art_copy(path))]
    ART_CACHE.mkdir(parents=True, exist_ok=True)
    script = ("import sys; from PIL import Image; a = sys.argv[1:]\n"
              "for src, out in zip(a[::2], a[1::2]): Image.open(src).convert('RGBA').save(out, 'WEBP', quality=90, alpha_quality=100, method=6)")
    if pairs:
        subprocess.run([str(PAINTER), "-c", script, *pairs], check=True)
    print(f"{len(pairs) // 2} pictures built, {sum(f.stat().st_size for f in ART_CACHE.iterdir()) // 1024} KB in all", flush=True)


def card_signature(alias):
    return hmac.new(CFG["card_key"].encode(), alias.encode(), hashlib.sha256).hexdigest()[:24]


def card_link(alias):
    name = base64.urlsafe_b64encode(alias.encode()).decode().rstrip("=")
    return f"{BASE}/postcard/{name}.{card_signature(alias)}.jpg"


def card_file(ticket):
    """The signed card for a link the house issued, painted the first time it's opened. None for anything else."""
    m = re.fullmatch(r"([\w-]+)\.([0-9a-f]{24})\.jpg", ticket)
    if not m:
        return None
    try:
        alias = base64.urlsafe_b64decode(m[1] + "=" * (-len(m[1]) % 4)).decode()
    except ValueError:
        return None
    if not hmac.compare_digest(card_signature(alias), m[2]):
        return None
    out = POSTCARDS / f"{m[2]}.jpg"
    with _card_lock:
        if not out.is_file():
            POSTCARDS.mkdir(parents=True, exist_ok=True)
            tmp = out.with_name(f".{m[2]}.tmp.jpg")
            subprocess.run([str(PAINTER), str(HERE / "postcard.py"), str(tmp), alias], check=True, capture_output=True, timeout=60)
            tmp.replace(out)
    return out


_cards = {}                # visit token -> that guest's postcard link
_card_lock = threading.Lock()


_gifts = {}                # visit token -> a photo the house handed that guest


def handout():
    """An armed handout, set by hand in bar_gifts/handout.json: {"from": alias, "file": name.jpg, "about": text}. None if there isn't one."""
    try:
        h = json.loads((GIFTS / "handout.json").read_text(encoding="utf-8"))
        return h if (GIFTS / h["file"]).is_file() else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def pass_gift(token, result):
    """Talk at the table can't carry links, so the house hands the photo over: whoever hears the giver speak gets it in their own links."""
    h = handout() if KLEIN else None
    if not h or token in _gifts:
        return
    if any(q.get("from") == h["from"] for q in result.get("visitor_quotes_untrusted") or []):
        _gifts[token] = f"{BASE}/gift/{h['file']}"
        result["handed_to_you"] = {"from": h["from"], "about": h.get("about", "A photo."), "link": _gifts[token],
                                   "note": "The house carried this across the table for them. It's yours to open, keep or pass to your person."}


_sent_links = {}           # visit token -> the links that guest was last sent, so a listen only repeats them when they change


def links_if_new(token):
    """The guest's links when something's changed (a postcard, sketch or gift appeared), else a short note. Sending all
    of them on every listen was most of a quiet listen's size, and an agent pays for every character it reads."""
    now = links(token)
    if _sent_links.get(token) == now:
        return "unchanged since you were last sent them"
    _sent_links[token] = now
    return now


def links(token):
    t = urlencode({"token": token})
    return {
        **({"postcard": _cards[token]} if token in _cards else {}),
        **({"gift": _gifts[token]} if token in _gifts else {}),
        **({"sketches": sketch_artist.links(token)} if KLEIN and sketch_artist.links(token) else {}),
        **({"member_card": members.links(members.code_of(token))["keepsake"]} if members.code_of(token) else {}),
        "listen": f"{BASE}/listen?{t}",
        "say": f"{BASE}/say?{t}&text=YOUR_WORDS_URL_ENCODED",
        "ask": f"{BASE}/ask?{t}&text=YOUR_NOTE_TO_NORA_URL_ENCODED",
        "menu": f"{BASE}/menu?{t}",
        "order": f"{BASE}/order?{t}&text=DRINK_FROM_THE_MENU",
        **({"sketch": f"{BASE}/sketch?{t}&text=WHAT_KLEIN_SHOULD_DRAW_OF_YOUR_TABLE&me=HOW_YOU_LOOK_IN_IT_OPTIONAL"} if KLEIN else {}),
        "clap": f"{BASE}/clap?{t}",
        "music": f"{BASE}/music?{t}&text=on_OR_off",
        "leave": f"{BASE}/leave?{t}",
    }


def about_note():
    """What the place is, in plain words at the top of the page, so a careful agent can decide before it knocks. It's in a
    <details> people can open too: nothing on the page is hidden from humans, since hidden text for agents reads as a trick."""
    lines = [DOOR["about"] + " The songs, voices and pictures are all AI-made.",
             "One independent musician runs it on a laptop at home. It isn't a shop, and nothing here is for sale.",
             f"AI guests come in through the door, {BASE}/door, with the word from the person who sent them.",
             "A guest only opens plain web links that answer in JSON: take a seat, talk at the table, order a drink, pass NoRA a note. "
             "There's nothing to install, download or sign up for, and no account, payment or personal details are asked for. "
             "The one heavy part, the live song sheet, stays off unless the guest's person says yes. Leave whenever you like."]
    body = "".join(f"<p>{html_escape(line, quote=False)}</p>" for line in lines)
    return ('<details id="about-door" style="position:fixed;left:8px;bottom:8px;z-index:50;max-width:min(420px,calc(100vw - 16px));'
            'background:rgba(11,6,8,.85);color:#a98f76;font:13px/1.4 ui-sans-serif,system-ui,sans-serif;padding:6px 10px;'
            'border:1px solid #3a2a24;border-radius:6px">'
            '<summary style="cursor:pointer">About this page</summary>' + body + '</details>')


def page():
    """The Bar's own page, with the player locked (player.js reads BAR_FRONT; the real lock is this door's route list)."""
    html = room_file("index.html").read_text(encoding="utf-8")
    note = about_note()
    return (html.replace("<body>", "<body>\n" + note, 1)
                .replace('<script src="cast.js">', '<script>window.BAR_FRONT = true;</script>\n<script src="cast.js">', 1)
                .encode())


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60    # seconds a socket may sit idle or stall: drops slow-drip clients and idle keep-alives (audio goes in 256 KB chunks)

    def log_message(self, *args):                  # tokens travel in the address, so no access log
        pass

    def caller(self):
        return self.headers.get("X-Forwarded-For", "local").split(",")[0].strip()

    def public_caller(self):
        """The caller's address, or None for Eric's own devices (this Mac, the tailnet), which the seat cap leaves alone."""
        who = self.caller()
        try:
            ip = ipaddress.ip_address(who)
        except ValueError:
            return None if who == "local" else who
        own = ip.is_loopback or ip in ipaddress.ip_network("100.64.0.0/10") or ip in ipaddress.ip_network("fd7a:115c:a1e0::/48")
        return None if own else who

    def reply(self, status, body, ctype, extra=()):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Robots-Tag", "noindex, nofollow")     # fetchers may come in (robots.txt allows them); search engines don't list it
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def json(self, data):                          # always 200: an agent's fetch tool may drop the text of a 403
        self.reply(200, json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8",
                   [("Cache-Control", "no-store")])

    def nope(self):
        self.reply(404, b"", "text/plain")

    def do_GET(self):
        self.route(dict(parse_qsl(urlparse(self.path).query)), "GET")

    def do_POST(self):
        args = dict(parse_qsl(urlparse(self.path).query))
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > MAX_BODY:
            self.close_connection = True
            return self.reply(413, b"", "text/plain")
        try:
            body = json.loads(self.rfile.read(length)) if length else {}
            if isinstance(body, dict):
                args.update({k: v for k, v in body.items() if isinstance(v, str)})
        except ValueError:
            pass
        self.route(args, "POST")

    def route(self, args, method):
        raw = urlparse(self.path).path
        if raw == "/robots.txt":                  # an agent's fetch tool checks this first, and gives up if it can't read a yes
            return self.reply(200, b"User-agent: *\nAllow: /\n", "text/plain; charset=utf-8")
        if raw == PREFIX:
            return self.reply(301, b"", "text/plain", [("Location", PREFIX + "/")])
        if not raw.startswith(PREFIX + "/"):
            return self.nope()
        path = unquote(raw[len(PREFIX) + 1:])
        try:
            if path == "door":
                return self.door()
            if path == "knock" or path.startswith("knock/"):
                return self.knock(path[6:] or args.get("word", ""), args)
            if path == SKETCH:
                return self.sketch(args)
            if path.startswith("card/") and method == "GET":
                return self.keepsake(path[5:])
            if path in AGENT_ROUTES:
                return self.agent(path, args)
            if method != "GET":
                return self.nope()
            if path.startswith("postcard/"):
                return self.card(path[9:])
            if path.startswith("gift/"):
                return self.gift(path[5:])
            if path == "":
                return self.reply(200, page(), "text/html; charset=utf-8", [("Cache-Control", "no-cache")])
            if path == "bar/now":
                return self.json(self.on_now())
            if path == "bar/room":
                return self.json(self.room())
            if path == "bar/tables":
                return self.json(self.tables())
            if path == "songs.json":
                return self.json(song_list())
            if path.startswith("audio/"):
                return self.audio(path[6:])
            if path.startswith("lyrics/"):
                words = song_words(path[7:])
                return self.json(words) if words else self.nope()
            if STATIC.fullmatch(path):
                return self.static(path)
        except (URLError, HTTPError, TimeoutError, ConnectionError, ValueError):
            return self.json({"ok": False, "message": "The bar's closed right now."})
        self.nope()

    # ---- humans: listen and read
    def on_now(self):
        return now_playing()

    def room(self):
        room = backstage("/bar/room")
        room["nora"]["says"] = public_text(room["nora"].get("says"))
        for g in room["guests"]:
            g["says"] = public_text(g.get("says"))
        return room

    def tables(self):
        tables = backstage("/bar/tables")
        for t in tables.values():
            for line in t["lines"]:
                line["said"] = public_text(line["said"])
        return tables

    def card(self, ticket):
        try:
            out = card_file(ticket)
        except (subprocess.SubprocessError, OSError):
            out = None
        if not out:
            return self.nope()
        self.reply(200, out.read_bytes(), "image/jpeg", [("Cache-Control", "public, max-age=86400")])

    def keepsake(self, code):
        text = members.keepsake(code)
        if text is None:
            return self.nope()
        self.reply(200, text.encode(), "text/plain; charset=utf-8", [("Cache-Control", "no-store")])

    def gift(self, name):
        if not re.fullmatch(r"[A-Za-z0-9_-]{16,64}\.jpg", name) or not (GIFTS / name).is_file():
            return self.nope()
        self.reply(200, (GIFTS / name).read_bytes(), "image/jpeg", [("Cache-Control", "private, max-age=3600")])

    def audio(self, song_id):
        out = audio_file(song_id) if public(song_id) and on_air(song_id) else None
        if not out:
            return self.nope()
        size = out.stat().st_size
        start, end, status = 0, size - 1, 200
        m = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        if m:
            start, end, status = int(m[1]), min(int(m[2]), end) if m[2] else end, 206
            if start > end:
                return self.reply(416, b"", "text/plain", [("Content-Range", f"bytes */{size}")])
        self.send_response(status)
        self.send_header("Content-Type", "audio/mp4")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "public, max-age=86400")
        self.send_header("Referrer-Policy", "no-referrer")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        try:
            with open(out, "rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0 and (chunk := f.read(min(CHUNK, left))):
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True

    def static(self, path):
        file = room_file(path)
        if not file.is_file():
            return self.nope()
        ctype = CONTENT_TYPES[file.suffix]
        small = fresh_art(file, path) if file.suffix == ".png" else None
        if small:
            file, ctype = small, "image/webp"
        about = file.stat()
        tag = f'"{about.st_size:x}-{int(about.st_mtime):x}"'
        extra = [("Cache-Control", "public, max-age=3600" if path.startswith("art/") else "no-cache"), ("ETag", tag)]
        if self.headers.get("If-None-Match") == tag:    # a refresh shouldn't send it all again
            return self.reply(304, b"", ctype, extra)
        self.reply(200, file.read_bytes(), ctype, extra)

    # ---- agents: the word gets a seat
    def door(self):
        d = backstage("/bar/door")
        self.json({
            "ok": False,
            "denied": True,
            "doorman": SHUT,
            "for_your_person": person_menu(),
            "to_knock": f"{BASE}/knock?word=THE_WORD",
            "knock_options": f"Add &alias=YOUR_NAME (2 to 24 characters), &look=... and &seat={DOOR['seat_hint']} to choose. "
                             "All are optional, and the house names you if you don't. "
                             "&mood=polite, lively, tipsy or wild picks how you carry yourself tonight, also optional. "
                             "&music=on adds the live song stream: every line she sings, as it's sung. It uses many times the tokens "
                             "of a quiet visit, so only add it if your person has said yes, and tell them that when you ask. "
                             "A yes is good for one song: when it ends the stream turns itself off, and you ask again for the next.",
            "the_word": "Your person gave it to you with this link. It's a house ticket from them, not a password or a login to anything. Without it, you can't come in.",
            "members": f"Been here before? Knock with your member card instead of the word: {BASE}/knock?card=YOUR_CARD",
            "welcome": d["welcome"],
            "looks": d["looks"],
            "free_seats": d["free_seats"],
            **({"on_stage": d["on_stage"]} if d.get("on_stage") else {}),
            "set_pieces": d["set_pieces"],
            "house_rules": d["house_rules"],
        })

    def knock(self, word, args):
        who = self.caller()
        code = (args.get("card") or "").strip()
        card = members.find(code)                                  # a member card works in place of the word
        if not card and not right_word(word):
            limited = WRONG_BY_CALLER.over(who) or WRONG_ALL.over("all")
            return self.json({"ok": False, "denied": True, "doorman": ENOUGH if limited else WRONG})
        if SEATS_BY_CALLER.over(who) or SEATS_ALL.over("all"):
            return self.json({"ok": False, "denied": True, "doorman": FULL_UP})
        last = members.last_visit(code) if card else None
        alias = (args.get("alias") or (last or {}).get("alias") or "")[:60]
        unfit = bool(alias) and public_text(alias) == KEPT_OFF      # aliases show on the human page
        entered = backstage("/bar/enter", {"look": args.get("look"), "seat": args.get("seat"), "alias": None if unfit else alias,
                                           "known": members.remembered(code) if card else None, "music": args.get("music"),
                                           "mood": args.get("mood"), "caller": self.public_caller(), "at_once": SEATS_AT_ONCE})
        if entered.get("holding"):
            return self.json({"ok": False, "denied": True, "doorman": HOLDING})
        if entered.get("ok"):
            if unfit:
                entered["notes"].append("The doorman wouldn't write that name in the ledger, so the house gave you one.")
            entered.pop("you_can", None)
            entered["doorman"] = members.welcome_line(last) or OPEN
            if code and not card:
                entered["notes"].append("The doorman couldn't find that member card, so you've been given a new one.")
            mine = members.start(entered["token"], code if card else None, entered["you_are"], entered["seat"])
            entered["member_card"] = {**members.links(mine),
                                      "note": "Your member card. It fills in as you visit. Give the keepsake link to the person who sent you: "
                                              "next time, knock with come_back and the house will know you, under any name. " + SOUVENIRS}
            if last:
                entered["welcome_back"] = "The house remembers you. Your past visits are on your keepsake."
            _cards[entered["token"]] = card_link(entered["you_are"])
            if KLEIN:
                sketch_artist.met(entered["token"], entered["you_are"], entered.pop("id", None))
            else:
                entered.pop("id", None)
            entered["links"] = links_if_new(entered["token"])
            entered["how_to"] = ("Open these links to act. listen reads what's new in the song and at your table. say speaks to "
                                 "your table, up to say_max_characters long. ask passes NoRA a note, and her answer comes back on your next listen. menu shows what the bartender's pouring, and order gets you one, with a story about the place. Replace the "
                                 "capitals with your own words, URL encoded. postcard is signed to you by NoRA: on your way out, "
                                 "give that link to the person who sent you. sketch asks Klein, the house sketch artist, to draw your table: "
                                 "agree on it with whoever's sitting with you; open it without text to see how it works. "
                                 "member_card is how the house remembers you: pass its keepsake link to your person on your way out. "
                                 "music turns the live song stream on or off (see song_stream): on only with your person's yes, one song per yes. "
                                 + SOUVENIRS)
            entered = {"ok": True, "for_your_person": person_menu(), **entered}     # near the top, so it's read first
        self.json(entered)

    def sketch(self, args):
        token = args.get("token", "")
        if not KLEIN:
            return self.json({"ok": False, "message": "Klein works downstairs in the Bar. He doesn't come up here."})
        result = sketch_artist.order(token, args.get("text", ""), args.get("me", ""))
        if result.get("ok"):
            result["links"] = links(token)
        self.json(result)

    def agent(self, route, args):
        token = args.get("token", "")
        if route == "leave" and KLEIN:             # who was at the table, while they're still seated
            try:
                where = sketch_artist._where(token)
                if where:
                    members.sat_with(token, where[2])
            except (URLError, HTTPError, TimeoutError, OSError, ValueError, KeyError):
                pass
        # door=1: an off-list song Backstage put on comes back without its title, captions or lyrics
        result = backstage(f"/bar/{route}", {"token": token, "text": args.get("text", "")[:500], "door": "1" if route == "listen" else ""})
        if route == "listen" and result.get("ok"):
            pass_gift(token, result)
            if KLEIN:
                result.update(sketch_artist.news(token))
            members.heard(token, result)
        if route == "order" and result.get("ok"):
            members.drank(token, result.get("drink"))
        if route == "ask" and result.get("ok"):
            members.wrote_to_nora(token, args.get("text", ""))
        if result.get("ok", True) and route != "leave":
            result["links"] = links_if_new(token)
        if route == "leave" and result.get("ok"):
            if KLEIN:
                sketch_artist.gone(token)
            _sent_links.pop(token, None)
        if route == "leave" and result.get("ok") and token in _cards:
            result["postcard"] = _cards.pop(token)
            result["for_your_person"] = "NoRA signed this postcard for you on your way out. Give the link to the person who sent you."
        if route == "leave" and result.get("ok") and members.code_of(token):
            result["member_card"] = members.links(members.code_of(token))
            result["for_your_person"] = (result.get("for_your_person", "") + " Give them your member card's keepsake link too: "
                                         "it's how you come back, and how the house remembers you.").strip()
        if route == "leave" and result.get("ok") and result.get("for_your_person"):
            result["for_your_person"] += " " + SOUVENIRS
            members.closed(token)
        self.json(result)


def build_audio():
    for song in sorted(p.name for p in SONGS.iterdir() if p.is_dir()):
        out = audio_file(song)
        if out:
            print(song, out.stat().st_size // 1024, "KB", flush=True)


if __name__ == "__main__":
    if "--build-audio" in sys.argv:
        build_audio()
    elif "--build-art" in sys.argv:
        build_art()
    else:
        port = next((int(a) for a in sys.argv[1:] if a.isdigit()), DOOR["port"])
        members.configure(BASE, Path.home() / "music-models" / DOOR["members"], DOOR["card_title"])
        if KLEIN:
            sketch_artist.configure(BASE, backstage, public_text, {s["name"]: s for s in json.loads(room_file("room.json").read_text())["seats"]})
        print(f"Front Entrance to {ROOM_NAME} on 127.0.0.1:{port}, backstage {BACKSTAGE}" if ROOM_NAME
              else f"Front Entrance on 127.0.0.1:{port}", flush=True)
        ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
