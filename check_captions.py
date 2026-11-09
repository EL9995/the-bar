#!/usr/bin/env python3
"""Check caption timing against the audio: does the line we say she's singing at time T match what's sung there?

    ~/.venvs/diffsinger/bin/python bar/check_captions.py [song ...]     (default: every caption track)

For each song, cuts the audio window of every timed Chinese line from the de-reverbed vocal, shuffles the windows
into one clip, and runs Qwen3-ASR once. Shuffling is the point: a window holding the wrong words can't be rescued
by its neighbours, because its neighbours are somewhere else now. Scores each line by how many of its syllables
the transcriber found in its slot, comparing pinyin so homophones count. Uses the GPU, so run it alone.

Writes bar/test_log/caption_check.json and prints a summary per song.
"""
import json
import random
import re
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
from pypinyin import lazy_pinyin

ROOT = Path(__file__).resolve().parent.parent
AUDIOCPP = Path.home() / "music-models/audiocpp"
OUT = ROOT / "bar/test_log/caption_check.json"
GAP_SECONDS = 0.6
LONGEST_LINE = 9.0
SUSPECT_BELOW = 0.5

sys.path.insert(0, str(ROOT / "bar"))
from build_captions import align  # noqa: E402

han = lambda s: re.findall(r"[一-鿿]", s)
sounds = lambda chars: lazy_pinyin("".join(chars))


def windows(events, duration):
    lyric = [e for e in events if e["lane"] == "lyric"]
    out = []
    for i, e in enumerate(lyric):
        chars = han(e["zh"])
        if not chars:
            continue    # English lines: the check compares Chinese syllables
        end = lyric[i + 1]["t"] if i + 1 < len(lyric) else min(duration, e["t"] + LONGEST_LINE)
        out.append({"t": e["t"], "end": min(end, e["t"] + LONGEST_LINE), "zh": e["zh"], "chars": chars, "approx": bool(e.get("approx"))})
    return out


def transcribe(path):
    done = subprocess.run(
        ["./audiocpp_cli", "--task", "asr", "--family", "qwen3_asr", "--model", "models/Qwen3-ASR-1.7B-GGUF",
         "--backend", "metal", "--audio-chunk-mode", "auto", "--audio", str(path)],
        cwd=AUDIOCPP, capture_output=True, text=True, timeout=900,
    )
    m = re.search(r"text_output=(.*)", done.stdout, re.S)
    if not m:
        raise RuntimeError("no transcript: " + done.stderr[-300:])
    return m[1]


def check(song):
    captions = json.loads((ROOT / "bar/captions" / f"{song}.json").read_text(encoding="utf-8"))
    audio, sr = sf.read(ROOT / "songs" / song / "stems" / "vocals_dry.wav", always_2d=True)
    audio = audio.mean(1)
    lines = windows(captions["events"], captions["duration_s"])
    random.Random(song).shuffle(lines)

    gap = np.zeros(int(GAP_SECONDS * sr))
    pieces = []
    for line in lines:
        pieces += [audio[int(max(0, line["t"] - 0.15) * sr) : int(line["end"] * sr)], gap]
    with tempfile.TemporaryDirectory() as folder:
        clip = Path(folder) / "check.wav"
        sf.write(clip, np.concatenate(pieces), sr)
        heard = transcribe(clip)

    expected, owner = [], []
    for i, line in enumerate(lines):
        syllables = sounds(line["chars"])
        expected += syllables
        owner += [i] * len(syllables)
    hits = [0] * len(lines)
    transcript = sounds(han(heard))
    for a, b in align(expected, transcript):
        if expected[a] == transcript[b]:
            hits[owner[a]] += 1

    report = []
    for i, line in enumerate(lines):
        report.append({"t": line["t"], "zh": line["zh"], "approx": line["approx"], "score": round(hits[i] / len(line["chars"]), 2)})
    report.sort(key=lambda r: r["t"])
    timed = [r for r in report if not r["approx"]]
    placed = [r for r in report if r["approx"]]
    mean = lambda rows: round(sum(r["score"] for r in rows) / len(rows), 3) if rows else None
    return {"song": song, "timed_lines": len(timed), "timed_score": mean(timed), "approx_lines": len(placed), "approx_score": mean(placed),
            "suspect": [r for r in timed if r["score"] < SUSPECT_BELOW], "lines": report}


def main():
    songs = sys.argv[1:] or sorted(p.stem for p in (ROOT / "bar/captions").glob("*.json"))
    results = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() and sys.argv[1:] else {}
    for song in songs:
        try:
            r = check(song)
        except Exception as e:
            print(f"{song}: FAILED {type(e).__name__}: {e}", flush=True)
            continue
        results[song] = r
        OUT.write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8")
        print(f"{song}: timed {r['timed_score']} over {r['timed_lines']} lines | placed-by-guess {r['approx_score']} over {r['approx_lines']} "
              f"| suspect {len(r['suspect'])}", flush=True)


if __name__ == "__main__":
    main()
