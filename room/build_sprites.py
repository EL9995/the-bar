#!/usr/bin/env python3
"""Turn a GPT sprite sheet on magenta into clean frames sized for the room.

    ~/.venvs/diffsinger/bin/python bar/room/build_sprites.py art/sprites/qipao_green_sheet.png qipao_green

Writes art/sprites/<name>.png (frames side by side, bottoms aligned) and <name>.json.
The first frame must be the standing pose. It sets the size: STAND sprite pixels
tall, drawn at SCALE room pixels each, puts a person at the height the furniture implies.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ni

HERE = Path(__file__).parent
STAND = int(sys.argv[3]) if len(sys.argv) > 3 else 54
SCALE = round(162 / STAND)
KEEP_OUTLINES = len(sys.argv) > 4 and sys.argv[4] == "outlines"   # crisper faces and folds; pass it for new sheets


def is_key(a):
    r, g, b = (a[..., i].astype(float) for i in range(3))
    key = (r > 150) & (b > 150) & (g < 0.55 * np.minimum(r, b))
    # GPT's edges blend into the magenta. Those tinted pixels sit right beside it and leave a purple fringe.
    tinted = (r > 1.5 * g) & (b > 1.5 * g) & (np.abs(r - b) < 0.45 * np.maximum(r, b))
    return key | (tinted & ni.binary_dilation(key, iterations=4))


def shrink(a, key, block, ink_level=None):
    """One output pixel per block: the middle color of what's actually character."""
    h, w = a.shape[:2]
    ys = np.round(np.arange(0, h + block, block)).astype(int)
    xs = np.round(np.arange(0, w + block, block)).astype(int)
    out = np.zeros((len(ys) - 1, len(xs) - 1, 4), np.uint8)
    inked = np.zeros(out.shape[:2], bool)
    plain = np.zeros(out.shape[:2] + (3,), np.uint8)
    for j in range(len(ys) - 1):
        for i in range(len(xs) - 1):
            k = key[ys[j] : ys[j + 1], xs[i] : xs[i + 1]]
            if k.size == 0 or k.mean() > 0.5:
                continue
            px = a[ys[j] : ys[j + 1], xs[i] : xs[i + 1]][~k]
            out[j, i, :3] = np.median(px, axis=0)
            out[j, i, 3] = 255
            if ink_level is not None:
                # A block with real linework in it takes the line. Otherwise averaging washes outlines away.
                dark = px.astype(float).mean(1) < ink_level
                inked[j, i] = dark.mean() > 0.3
                if inked[j, i]:
                    plain[j, i] = out[j, i, :3]
                    out[j, i, :3] = np.median(px[dark], axis=0)
                elif dark.any() and not dark.all():
                    out[j, i, :3] = np.median(px[~dark], axis=0)
    if ink_level is not None:
        # A lone speck isn't a line, so it goes back to the color around it.
        neighbours = ni.convolve(inked.astype(int), np.ones((3, 3), int), mode="constant") - 1
        out[..., :3][inked & (neighbours < 2)] = plain[inked & (neighbours < 2)]
    return out


def main(src, name):
    a = np.asarray(Image.open(HERE / src).convert("RGB"))
    key = is_key(a)
    labels, _ = ni.label(ni.binary_closing(~key, iterations=8))
    found = sorted((s for s in ni.find_objects(labels) if s[0].stop - s[0].start > 150), key=lambda s: s[0].start)
    # Read left to right, one row at a time.
    rows = []
    for box in found:
        if rows and box[0].start < rows[-1][0][0].stop:
            rows[-1].append(box)
        else:
            rows.append([box])
    boxes = [box for row in rows for box in sorted(row, key=lambda s: s[1].start)]
    block = (boxes[0][0].stop - boxes[0][0].start) / STAND
    ink = float(np.percentile(a[~key].astype(float).mean(1), 14)) if KEEP_OUTLINES else None
    frames = []
    for y, x in boxes:
        cut = shrink(a[y, x], key[y, x], block, ink)
        ys, xs = np.nonzero(cut[..., 3])
        frames.append(cut[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1])
    H = max(f.shape[0] for f in frames)
    sheet = np.zeros((H, sum(f.shape[1] + 2 for f in frames), 4), np.uint8)
    meta, cx = [], 0
    for f in frames:
        h, w = f.shape[:2]
        sheet[H - h : H, cx : cx + w] = f
        # Center of the shoes, so a pose with an arm out doesn't shift the whole body.
        shoes = np.nonzero(f[-4:, :, 3].any(0))[0]
        head = np.nonzero(f[:8, :, 3].any(0))[0]
        meta.append({"x": cx, "y": H - h, "w": w, "h": h, "feet": round((shoes.min() + shoes.max() + 1) / 2 / w, 3), "head": round((head.min() + head.max() + 1) / 2 / w, 3)})
        cx += w + 2
    Image.fromarray(sheet, "RGBA").save(HERE / "art/sprites" / f"{name}.png")
    (HERE / "art/sprites" / f"{name}.json").write_text(json.dumps({"scale": SCALE, "frames": meta}))
    print(name, "frames", len(frames), "block", round(block, 2), "scale", SCALE, [(m["w"], m["h"]) for m in meta])


main(sys.argv[1], sys.argv[2])
