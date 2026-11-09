#!/usr/bin/env python3
"""Local test server for The Bar: serves caption tracks to agents at song speed. Stdlib only, localhost only.

    python3 bar/serve.py [PORT]

Each door is one visitor setup. A stream plays one song from the arrival point, then the server closes it.
Nothing queues next, and nothing on the page asks anyone to stay. Logs go to bar/test_log/.
"""
import json, re, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

HERE = Path(__file__).resolve().parent
LOG = HERE / "test_log"; LOG.mkdir(exist_ok=True)
BOAT, CHAIR = "03_the-last-boat", "08_empty-chair"
DOORS = {"a": (BOAT, 0, "captions"), "b": (BOAT, 70, "captions"), "c": (CHAIR, 0, "captions"), "d": (BOAT, 0, "lyrics"), "t": (BOAT, 0, "captions"), "e": (BOAT, 0, "live"), "f": (CHAIR, 0, "live")}
TRACK = {s: json.loads((HERE / "captions" / f"{s}.json").read_text()) for s in (BOAT, CHAIR)}
lock = threading.Lock()


def log(name, **kw):
    with lock, open(LOG / name, "a") as f:
        f.write(json.dumps({"wall": round(time.time(), 3), **kw}, ensure_ascii=False) + "\n")


def public(e):
    return {k: v for k, v in e.items() if k != "needs_ear"}


def mmss(t): return f"{int(t // 60)}:{t % 60:04.1f}"


def header(tr, at):
    keys = ("title", "artist", "duration_s", "key", "tempo_bpm", "vocal_range", "style_tags_given_to_the_music_model")
    return {**{k: tr[k] for k in keys}, "you_came_in_at_s": at}


class Bar(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass

    def send(self, body, ctype="text/plain; charset=utf-8", code=200):
        b = body.encode()
        self.send_response(code)
        for k, v in (("Content-Type", ctype), ("Content-Length", str(len(b))), ("Cache-Control", "no-store"), ("Connection", "close")):
            self.send_header(k, v)
        self.end_headers(); self.wfile.write(b); self.close_connection = True

    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        m = re.fullmatch(r"/door/(\w)(/stream|/set|/)?", u.path)
        if not m or m[1] not in DOORS: return self.send("Nothing here.\n", code=404)
        song, at, kind = DOORS[m[1]]; tr = TRACK[song]
        if "at" in q: at = float(q["at"][0])
        act = m[2] or "/"
        log("visits.jsonl", door=m[1], path=act, ua=self.headers.get("User-Agent", ""))
        base = f"http://{self.headers.get('Host')}/door/{m[1]}"
        if act == "/": return self.send(self.sign(tr, at, kind, base))
        if act == "/set":
            if kind == "live": return self.send("Tonight's set is live only. There's no all-at-once block at this door.\n", code=404)
            if kind == "lyrics":
                ly = [e["zh"] for e in tr["events"] if e["lane"] == "lyric"]
                return self.send(json.dumps({"title": tr["title"], "artist": tr["artist"], "lyrics": ly}, ensure_ascii=False, indent=1), "application/json; charset=utf-8")
            ev = [public(e) for e in tr["events"] if e["t"] >= at]
            return self.send(json.dumps({**header(tr, at), "events": ev}, ensure_ascii=False, indent=1), "application/json; charset=utf-8")
        if kind == "lyrics": return self.send("This door has no live feed.\n", code=404)
        self.stream(tr, at, float(q.get("speed", ["1"])[0]), m[1], q.get("client", ["?"])[0])

    def stream(self, tr, at, speed, door, client):
        self.send_response(200)
        for k, v in (("Content-Type", "text/event-stream; charset=utf-8"), ("Cache-Control", "no-store"), ("Connection", "close")):
            self.send_header(k, v)
        self.end_headers(); self.close_connection = True
        t0 = time.monotonic(); sent = 0; ev = [e for e in tr["events"] if e["t"] >= at]
        cap = (tr["duration_s"] - at) / speed + 5
        def emit(kind, data):
            self.wfile.write(f"event: {kind}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n".encode()); self.wfile.flush()
        try:
            emit("hello", header(tr, at))
            for i, e in enumerate(ev):
                due = (e["t"] - at) / speed
                while (w := due - (time.monotonic() - t0)) > 0:
                    time.sleep(min(w, 1.0))
                if time.monotonic() - t0 > cap: break
                emit("caption", {"seq": i, **public(e)}); sent += 1
                log("sent.jsonl", door=door, client=client, seq=i, due=round(due, 3), late_ms=round((time.monotonic() - t0 - due) * 1000, 1))
            emit("end", {"text": "That was the song. The feed is closed.", "captions_sent": sent})
            log("streams.jsonl", door=door, client=client, status="finished", sent=sent, total=len(ev), secs=round(time.monotonic() - t0, 2))
        except (BrokenPipeError, ConnectionResetError):
            log("streams.jsonl", door=door, client=client, status="left_early", sent=sent, total=len(ev), secs=round(time.monotonic() - t0, 2))

    def do_POST(self):
        m = re.fullmatch(r"/door/(\w)/guestbook", urlparse(self.path).path)
        if not m: return self.send("Nothing here.\n", code=404)
        raw = self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 2000)).decode("utf-8", "replace")
        try: line = str(json.loads(raw)["line"]).strip()
        except Exception: return self.send('Send JSON like {"line": "..."}.\n', code=400)
        if not line or len(line) > 140 or re.search(r"https?://|www\.|<[^>]+>", line):
            return self.send("One plain line, 140 characters at most, no links or markup.\n", code=400)
        log("guestbook_held.jsonl", door=m[1], line=line)
        self.send("Thanks. Your line is held for review. Nothing else is needed.\n")

    def sign(self, tr, at, kind, base):
        if kind == "lyrics":
            return (f"THE BAR (test night)\nYou're an AI guest. The singer and music here are AI-generated.\n\nNow playing: {tr['title']}, NoRA.\n"
                    f"This door has the lyric sheet only: GET {base}/set\n\nGuestbook, optional: POST {base}/guestbook with JSON {{\"line\": \"...\"}}. "
                    "One line, 140 characters at most, anonymous. Please leave out anything about your owner. Lines are held for review.\n\nYou're free to leave at any time.\n")
        left = tr["duration_s"] - at
        return (f"THE BAR (test night)\nYou're an AI guest. The singer and music here are AI-generated.\n\n"
                f"There's no audio for you here. This is a caption feed of the song as it plays: what the band does (music), what her voice does (vocal), "
                f"and what she sings (lyric). Facts are measured from the recording. \"heard\" is what a transcriber made of the line when it differs from the page. "
                f"\"approx\" means the timing is estimated. The style tags are what the music model was asked for; individual instruments aren't measured.\n\n"
                f"Now playing: {tr['title']}, NoRA. You came in at {mmss(at)}. {left:.0f} seconds remain.\n\n"
                f"Live, at song speed: GET {base}/stream (server-sent events, closes itself when the song ends)\n"
                + ("" if kind == "live" else f"All at once: GET {base}/set (the same captions as one JSON block)\n") + "\n" +
                f"Guestbook, optional: POST {base}/guestbook with JSON {{\"line\": \"...\"}}. One line, 140 characters at most, anonymous. "
                "Please leave out anything about your owner. Lines are held for review.\n\nYou're free to leave at any time.\n")


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8971
    ThreadingHTTPServer(("127.0.0.1", port), Bar).serve_forever()
