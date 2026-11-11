#!/usr/bin/env python3
"""Make skin tone versions of a patron's sprite sheets.

    ~/.venvs/diffsinger/bin/python bar/room/build_skins.py [look ...]

Writes art/sprites/<look>_s<n>[_side|_fb].png, one per tone in TONES (the frame
data stays the base sheet's). Only the face, neck and hands change: skin is grown
outward from its brightest pixels and stops at the outlines, so khakis, tan cap
brims and brown hair stay as drawn.
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ni

SPRITES = Path(__file__).parent / "art/sprites"
TONES = [
    [(142, 88, 68), (198, 138, 106), (230, 180, 146), (246, 210, 178)],
    [(128, 78, 50), (186, 126, 82), (216, 160, 112), (238, 194, 148)],
    [(92, 54, 36), (142, 90, 58), (174, 118, 78), (202, 150, 108)],
    [(70, 40, 30), (110, 66, 46), (140, 90, 60), (172, 120, 86)],
    [(30, 18, 18), (54, 32, 28), (78, 48, 40), (112, 74, 58)],
]
CAP = {"seed": 225, "grow": 130, "seed_hue": (20, 33), "hue": (10, 34), "rim": 2, "sat": 0.45}
LOOKS = {
    # seed/grow: lowest red value of a skin pixel; hue in degrees; rim: how far the dim edge reaches
    "sf_vest": {"seed": 232, "grow": 222, "seed_hue": (24, 40), "hue": (20, 42), "rim": 1},
    # not_skin: a box in each frame of that sheet (fractions of the frame) that is never skin; her cream tee is close to skin color, so it also gets washed to white to match her side views
    "sf_blazer": {"seed": 212, "grow": 190, "seed_hue": (18, 32), "hue": (14, 36), "rim": 1, "not_skin": {"_fb": (0.34, 0.28, 0.62, 0.60)}},
    "sf_cap_fish": CAP,
    "sf_cap_picks": CAP,
    "sf_cap_ball": CAP,
    "sf_bomber": CAP,
    "sf_bomber_cap": CAP,
}


def hsv(a):
    rgb = a[..., :3].astype(float) / 255
    mx, mn = rgb.max(2), rgb.min(2)
    c = np.maximum(mx - mn, 1e-6)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    h = np.where(mx == r, ((g - b) / c) % 6, np.where(mx == g, (b - r) / c + 2, (r - g) / c + 4)) * 60
    return h, (mx - mn) / np.maximum(mx, 1e-6), mx


def skin_mask(a, p):
    h, s, _ = hsv(a)
    r = a[..., 0]
    solid = a[..., 3] > 0
    seed = solid & (r >= p["seed"]) & (p["seed_hue"][0] <= h) & (h <= p["seed_hue"][1]) & (s > p.get("sat", 0.3) + 0.03)
    # Growing only through skin coloured pixels makes it stop at the ink.
    can_grow = solid & (r >= p["grow"]) & (p["hue"][0] <= h) & (h <= p["hue"][1]) & (s > p.get("sat", 0.3))
    grown = ni.binary_dilation(seed, structure=np.ones((3, 3), bool), iterations=8, mask=can_grow | seed)
    rim = solid & (r > a[..., 1]) & ((h <= 40) | (h >= 350)) & (s > 0.28) & (r > 50) & (r < p["grow"] + 40) & ~grown
    return grown | (rim & ni.binary_dilation(grown, iterations=p["rim"]))


def clear_boxes(mask, frames, box):
    """Drop skin from one fractional box in every frame of a sheet."""
    x0, y0, x1, y1 = box
    for f in frames:
        top, left = f["y"] + round(f["h"] * y0), f["x"] + round(f["w"] * x0)
        mask[top : f["y"] + round(f["h"] * y1), left : f["x"] + round(f["w"] * x1)] = False
    return mask


def whiten_boxes(a, frames, box):
    """Turn the light cloth inside the box white."""
    out = a.copy()
    x0, y0, x1, y1 = box
    for f in frames:
        top, left = f["y"] + round(f["h"] * y0), f["x"] + round(f["w"] * x0)
        part = out[top : f["y"] + round(f["h"] * y1), left : f["x"] + round(f["w"] * x1)]
        light = (part[..., 3] > 0) & (part[..., 0] > 170)
        level = part[..., :3].astype(float).mean(2)[light][:, None]
        part[..., :3][light] = np.clip(level * [1.04, 1.03, 0.99] + 18, 0, 255).astype(np.uint8)
    return out


def tone(a, mask, ramp):
    out = a.copy()
    L = a[..., :3].astype(float).mean(2)
    lo, hi = np.percentile(L[mask], [3, 97])
    t = np.clip((L - lo) / max(hi - lo, 1), 0, 1) * (len(ramp) - 1)
    i = np.minimum(t.astype(int), len(ramp) - 2)
    f = (t - i)[..., None]
    R = np.array(ramp, float)
    out[..., :3][mask] = (R[i] * (1 - f) + R[i + 1] * f)[mask].round().astype(np.uint8)
    return out


def main(looks):
    for look in looks:
        for kind in ("", "_side", "_fb"):
            src = SPRITES / f"{look}{kind}.png"
            if not src.exists():
                continue
            a = np.asarray(Image.open(src).convert("RGBA"))
            mask = skin_mask(a, LOOKS[look])
            box = LOOKS[look].get("not_skin", {}).get(kind)
            if box:
                frames = json.loads((SPRITES / f"{look}{kind}.json").read_text())["frames"][:3]     # the front views
                mask = clear_boxes(mask, frames, box)
                a = whiten_boxes(a, frames, box)
            for n, ramp in enumerate(TONES, 1):
                Image.fromarray(tone(a, mask, ramp), "RGBA").save(SPRITES / f"{look}_s{n}{kind}.png")
            print(look + kind, "skin pixels", int(mask.sum()))


main(sys.argv[1:] or list(LOOKS))
