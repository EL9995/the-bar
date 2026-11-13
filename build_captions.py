#!/usr/bin/env python3
"""Turn a song folder into a two-lane caption track for The Bar: what the band does and what she sings.

    ~/.venvs/diffsinger/bin/python bar/build_captions.py 03_the-last-boat [08_empty-chair ...]

Music lane: measured from the Demucs stems. Facts only, no adjectives. Lyric lane: lyrics.txt lines timed
by aligning them to the DiffSinger clip labels (SOFA TextGrids) placed back at song time. A line with no
alignment (English, usually) is placed on the next free vocal phrase and marked approx. Writes
bar/captions/<song>.json.
"""
import json, re, sys
from pathlib import Path
import numpy as np, librosa, soundfile as sf, textgrid
import scipy.signal
from scipy.signal import fftconvolve
scipy.signal.hann = scipy.signal.windows.hann   # this librosa predates its removal from scipy.signal
from pypinyin import lazy_pinyin

ROOT = Path(__file__).resolve().parent.parent
WORK = Path.home() / "music-models/diffsinger/work"
SR, FR = 22050, 0.05
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MAJ = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MIN = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
THR = -60.0        # Demucs floors a silent stem near -80 dB; quiet playing sits above this
EAR_CLEARED = {"03_the-last-boat": [79.29]}   # no-lyric vocal notes Eric confirmed are her voice
note = lambda m: NAMES[m % 12] + str(m // 12 - 1)
han = lambda s: re.findall(r"[一-鿿]", s)


def load(p):
    return librosa.load(str(p), sr=SR, mono=True)[0]


def db_frames(y):
    h = int(SR * FR)
    n = len(y) // h
    return 20 * np.log10(np.sqrt((y[:n * h].reshape(n, h) ** 2).mean(1)) + 1e-10)


def align(a, b):
    """Global alignment of two token lists. Returns index pairs (i, j)."""
    n, m = len(a), len(b)
    s = np.zeros((n + 1, m + 1), int)
    s[:, 0] = -np.arange(n + 1); s[0, :] = -np.arange(m + 1)
    for i in range(1, n + 1):
        d = s[i - 1, :-1] + np.array([2 if a[i - 1] == x else -1 for x in b])
        up = s[i - 1, 1:] - 1
        row = np.maximum(d, up)
        for j in range(1, m + 1):
            s[i, j] = max(row[j - 1], s[i, j - 1] - 1)
    out, i, j = [], n, m
    while i and j:
        if s[i, j] == s[i - 1, j - 1] + (2 if a[i - 1] == b[j - 1] else -1):
            out.append((i - 1, j - 1)); i -= 1; j -= 1
        elif s[i, j] == s[i - 1, j] - 1:
            i -= 1
        else:
            j -= 1
    return out[::-1]


def sung_syllables(song, dry):
    """Every aligned syllable in the song, at song time: [(t, end, pinyin)]. Clips are located by correlation."""
    d8 = librosa.resample(dry, orig_sr=SR, target_sr=8000)
    out, confs = [], []
    # The same clips can sit in several training runs, so read only the fullest run that has this song.
    def grids(run):
        d = WORK / run / "clips/TextGrid"
        return sorted(d.glob(f"{song}_*.TextGrid")) + sorted(d.glob(f"c?_??_{song[3:]}_*.TextGrid"))
    for run in [max(("nora_v1", "nora_v0", "cov1", "cov2", "cov3", "bar_captions"), key=lambda r: len(grids(r)))]:   # bar_captions: labels for songs kept out of training
        for tg_path in grids(run):
            wav = WORK / run / "clips" / (tg_path.stem + ".wav")
            c8 = librosa.load(str(wav), sr=8000, mono=True)[0]
            cc = fftconvolve(d8, c8[::-1], "valid")
            k = int(np.argmax(np.abs(cc)))
            conf = float(np.abs(cc[k]) / (np.linalg.norm(c8) * np.linalg.norm(d8[k:k + len(c8)]) + 1e-9))
            confs.append(conf)
            if conf < 0.7:
                continue
            off = k / 8000
            for iv in textgrid.TextGrid.fromFile(str(tg_path))[0]:
                if iv.mark not in ("AP", "SP", ""):
                    out.append((off + iv.minTime, off + iv.maxTime, iv.mark))
    return sorted(out), confs


def read_lyrics(d):
    lines, sec, sid = [], None, 0
    for l in (d / "lyrics.txt").read_text().splitlines():
        l = l.strip()
        if not l: continue
        if l.startswith("["): sec = l.strip("[]"); sid += 1; continue
        # Velvet Sorrow's older format marks sections and stage directions in brackets. Those aren't sung.
        if re.fullmatch(r"（.*）", l): continue
        m = re.fullmatch(r"\((.+)\)", l)
        if m: sec = m[1].split(" - ")[0].lower(); sid += 1; continue
        lines.append({"section": sec, "sid": sid, "zh": l})
    return lines


def read_english(d, n):
    p = d / "lyrics_en.md"
    if not p.exists(): return None
    t = p.read_text().split("## Natural English")[-1].split("\n## ")[0]
    en = [x.strip() for x in t.splitlines() if x.strip() and not x.startswith("*") and not x.startswith("Written to")]
    return en if len(en) == n else None


def time_lines(lines, syl, phrases):
    toks, owner = [], []
    for i, l in enumerate(lines):
        for p in lazy_pinyin(han(l["zh"])):
            toks.append(p); owner.append(i)
    pairs = align(toks, [s[2] for s in syl])
    for i, l in enumerate(lines):
        idx = [j for j, o in enumerate(owner) if o == i]
        hit = [q for p, q in pairs if owner[p] == i and toks[p] == syl[q][2]]
        l["n"] = len(idx); l["match"] = round(len(hit) / len(idx), 2) if idx else 0.0
        if idx and l["match"] >= 0.6:
            l["t"], l["end"] = round(syl[hit[0]][0], 2), round(syl[hit[-1]][1], 2)
    # lines with no alignment: first vocal phrase in the gap, marked approx
    for i, l in enumerate(lines):
        if "t" in l: continue
        lo = max([x["end"] for x in lines[:i] if "end" in x] or [0])
        hi = min([x["t"] for x in lines[i + 1:] if "t" in x] or [1e9])
        free = [p for p in phrases if p["t"] >= lo - 0.2 and p["end"] <= hi + 0.2]
        if free:
            l["t"], l["end"], l["approx"] = round(free[0]["t"], 2), round(free[0]["end"], 2), True
    return lines


def heard_for(lines, d):
    raw = han((d / "heard.txt").read_text())
    toks, owner = [], []
    for i, l in enumerate(lines):
        for c in han(l["zh"]): toks.append(c); owner.append(i)
    pairs = align(toks, raw)
    for i, l in enumerate(lines):
        got = [raw[q] for p, q in pairs if owner[p] == i]
        want = han(l["zh"])
        if want and len(got) == len(want) and got != want and sum(a == b for a, b in zip(got, want)) >= 0.5 * len(want):
            l["heard"] = "".join(got)


def estimate_key(y):
    C = librosa.feature.chroma_cqt(y=y, sr=SR, hop_length=2048).mean(1)
    r = []
    for i in range(12):
        r.append((float(np.corrcoef(C, np.roll(MAJ, i))[0, 1]), NAMES[i] + " major"))
        r.append((float(np.corrcoef(C, np.roll(MIN, i))[0, 1]), NAMES[i] + " minor"))
    r.sort(reverse=True)
    return r[0][1], round(r[0][0], 3), r[1][1], round(r[1][0], 3)


def estimate_bpm(drums):
    """Beat-grid fit per stretch of drumming. Returns (median bpm, [per-stretch bpm])."""
    on = db_frames(drums) > THR
    idx = np.where(on)[0]
    if len(idx) < 20: return None, []
    runs, st = [], idx[0]
    for a, b in zip(idx, idx[1:]):
        if (b - a) * FR > 2: runs.append((st, a)); st = b
    runs.append((st, idx[-1]))
    out = []
    for a, b in runs:
        if (b - a) * FR < 15: continue
        env = librosa.onset.onset_strength(y=drums[int(a * FR * SR):int(b * FR * SR)], sr=SR, hop_length=128)
        for guess in (70, 100):
            _, bt = librosa.beat.beat_track(onset_envelope=env, sr=SR, hop_length=128, start_bpm=guess, tightness=400, units="time")
            if len(bt) > 8:
                p = np.polyfit(np.arange(len(bt)), bt, 1)
                out.append(round(float(60 / p[0]), 2)); break
    if not out: return None, []
    m = float(np.median(out))
    return round(m, 1), out


def gaps(db, min_gap=2.0):
    """(off_start, on_again) for silences of at least min_gap inside a stem; None end means it never returns."""
    idx = np.where(db > THR)[0]
    if not len(idx): return [], None
    g = [((a + 1) * FR, b * FR) for a, b in zip(idx, idx[1:]) if (b - a) * FR >= min_gap]
    return g, idx[0] * FR


def music_events(st, lines, notes, dur):
    ev = []
    add = lambda t, text, **k: ev.append({"t": round(float(t), 2), "lane": "music", "text": text, **k})
    D = {k: db_frames(v) for k, v in st.items()}
    label = {"drums": "drums", "bass": "bass", "other": "the other instruments"}
    edges = []
    for k in label:
        g, first = gaps(D[k])
        if first is not None and first > 1.0: edges.append((first, "enter", k))
        for a, b in g:
            edges.append((a, "stop", k)); edges.append((b, "return", k))
    edges.sort()
    i = 0
    while i < len(edges):            # stems changing together become one caption
        t, what, k = edges[i]; grp = [k]; j = i + 1
        while j < len(edges) and edges[j][1] == what and edges[j][0] - t < 0.6:
            grp.append(edges[j][2]); j += 1
        grp = [x for x in ("drums", "bass", "other") if x in grp]
        whole = len(grp) == 3
        names = "the whole band" if whole else " and ".join(label[x] for x in grp)
        single = whole or grp == ["bass"]
        verb = {"enter": "enters" if single else "enter", "stop": "stops" if single else "stop",
                "return": "comes back" if single else "come back"}[what]
        extra = ""
        if what == "stop" and "other" not in grp:
            a = int(t / FR) + 4
            if np.median(D["other"][a:a + 60]) > THR: extra = ", the other instruments carry on"
        add(t, f"{names} {verb}{extra}")
        i = j
    # sections, with level change against the previous one
    timed = [l for l in lines if "t" in l]
    secs, prev = [], None
    for n, l in enumerate(timed):
        if n == 0 or l["sid"] != timed[n - 1]["sid"]:
            secs.append((l["t"], l["section"]))
    mix = sum(st.values())
    lv = []
    for n, (t, name) in enumerate(secs):
        e = secs[n + 1][0] if n + 1 < len(secs) else dur
        lv.append(float(20 * np.log10(np.sqrt((mix[int(t * SR):int(e * SR)] ** 2).mean()) + 1e-10)))
        delta = lv[n] - lv[n - 1] if n else 0
        add(t - 0.05, f"[{name}]" + (f" {abs(delta):.0f} dB {'louder' if delta > 0 else 'softer'} than the last section" if abs(delta) >= 3 else ""))
    # her voice leaving for a long stretch
    gv, _ = gaps(D["vocals"], 6.0)
    for a, b in gv: add(a, "her voice stops, the band plays on")
    # the top note and the longest holds, from the measured notes
    ns = [n for p in notes["phrases"] for n in p["notes"] if n["dur"] > 0.12]
    def in_lyric(t): return any(l.get("t", 1e9) - 0.3 <= t <= l.get("end", -1) + 0.3 for l in lines)
    cleared = EAR_CLEARED.get(notes["song"], [])
    ok = lambda n: in_lyric(n["t"]) or any(abs(n["t"] - c) < 0.3 for c in cleared)
    withheld = [round(n["t"], 2) for n in ns if not ok(n)]   # wordless vocal notes nobody has confirmed are her
    ns = [n for n in ns if ok(n)]
    top = max(n["midi"] for n in ns); t0 = min(n["t"] for n in ns if n["midi"] == top)
    ev.append({"t": round(t0, 2), "lane": "vocal", "text": f"{note(top)}, her highest note of the song" + ("" if in_lyric(t0) else ", no written lyric here")})
    notes["_range"] = (min(n["midi"] for n in ns), top); notes["_withheld"] = withheld
    for n in sorted(ns, key=lambda x: -x["dur"])[:3]:
        if n["dur"] >= 1.8 and abs(n["t"] - t0) > 1:
            ev.append({"t": round(n["t"], 2), "lane": "vocal", "text": f"holds {note(n['midi'])} for {n['dur']:.1f} s"})
    add(dur - 0.05, "the song ends")
    return ev


def build(song):
    d = ROOT / "songs" / song
    st = {k: load(d / "stems" / f"{k}.wav") for k in ("vocals", "drums", "bass", "other")}
    dry = load(d / "stems" / "vocals_dry.wav")
    dur = round(len(st["vocals"]) / SR, 2)
    # Songs kept out of the melody model (city pop, tango) have their notes in bar/notes instead.
    notes_path = ROOT / "melody/notes" / f"{song}.json"
    notes = json.loads((notes_path if notes_path.exists() else ROOT / "bar/notes" / f"{song}.json").read_text())
    recipe = json.loads((d / "recipe.json").read_text())
    syl, confs = sung_syllables(song, dry)
    lines = read_lyrics(d)
    en = read_english(d, len(lines))
    time_lines(lines, syl, notes["phrases"])
    heard_for(lines, d)
    key, kc, alt, ac = estimate_key(st["bass"] + st["other"])
    bpm, per = estimate_bpm(st["drums"])
    # The drum grid and the melody can lock on a beat apart by a factor of two. Under 50 BPM, or on a song
    # not tagged slow, double time is the real pulse. On a slow-tagged song either reading can be right, so say both.
    felt_double = None
    if bpm and notes.get("bpm") and 1.85 <= notes["bpm"] / bpm <= 2.15:
        if bpm < 50 or "slow tempo" not in recipe["style"]:
            bpm = round(bpm * 2, 1)
        else:
            felt_double = round(bpm * 2, 1)
    ev = music_events(st, lines, notes, dur)
    for i, l in enumerate(lines):
        if "t" not in l: continue
        e = {"t": l["t"], "lane": "lyric", "zh": l["zh"]}
        if en: e["en"] = en[i]
        if "heard" in l: e["heard"] = l["heard"]
        if l.get("approx"): e["approx"] = True
        ev.append(e)
    ev.sort(key=lambda x: x["t"])
    title = next(d.glob("*.wav")).stem
    # Only the plain genre tags. A free-form prompt stays private.
    style = recipe["style"].split("Mandarin,")[-1].strip() if "Mandarin," in recipe["style"] else ""
    out = {"song": song, "title": title, "artist": "NoRA (AI-generated singer and music)", "duration_s": dur,
           "key": key if kc >= 0.7 and kc - ac >= 0.05 else "unclear", "key_match": kc, "key_runner_up": alt, "tempo_bpm": bpm, "tempo_could_be_felt_at": felt_double, "tempo_by_stretch": per,
           "vocal_range": f"{note(notes['_range'][0])} to {note(notes['_range'][1])}", "withheld_notes_needing_ear": notes["_withheld"],
           "style_tags_given_to_the_music_model": style, "events": ev}
    (ROOT / "bar/captions" / f"{song}.json").write_text(json.dumps(out, ensure_ascii=False, indent=1))
    t = sum(1 for l in lines if "t" in l and not l.get("approx")); ap = sum(1 for l in lines if l.get("approx")); no = sum(1 for l in lines if "t" not in l)
    print(f"{song}: {dur}s key {key} ({kc}; next {alt} {ac}) notes-key {notes['key']} bpm {bpm} {per} | clips located {sum(c>=.7 for c in confs)}/{len(confs)} min conf {min(confs):.2f} "
          f"| lines timed {t}, approx {ap}, untimed {no} of {len(lines)} | english {'yes' if en else 'NO'} | events {len(ev)}")
    bad = [i for i in range(1, len(lines)) if "t" in lines[i] and "t" in lines[i - 1] and lines[i]["t"] <= lines[i - 1]["t"]]
    if bad: print("  OUT OF ORDER at lines", bad)
    for l in lines:
        if l.get("approx") or "t" not in l or l.get("match", 1) < 0.8: print("  weak:", l.get("t"), l["section"], l["zh"], l.get("match"), "approx" if l.get("approx") else "")


if __name__ == "__main__":
    for s in sys.argv[1:]:
        try:
            build(s)
        except Exception as e:      # one bad song shouldn't stop the batch
            print(f"{s}: FAILED {type(e).__name__}: {e}", flush=True)
