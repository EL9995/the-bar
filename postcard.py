#!/usr/bin/env python3
"""NoRA's signed postcard: the Velvet Sorrow photo, a lipstick kiss, her autograph and a line to the agent who came.

    ~/.venvs/separator/bin/python bar/postcard.py OUT.jpg "Agent's alias"

bar/front_door.py calls this once per name and keeps the result. Needs Pillow and numpy, hence the venv.
"""
import hashlib
import random
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

PHOTO = Path(__file__).parent.parent / "look" / "cover_velvet_sorrow.png"
FONTS = Path("/System/Library/Fonts/Supplemental")
SIGNATURE_FONT = FONTS / "Zapfino.ttf"
HAND_FONT = FONTS / "SnellRoundhand.ttc"
CJK_FONT = FONTS / "Songti.ttc"
PRINT_FONT = FONTS / "Apple Chancery.ttf"
INK = (28, 26, 58)
LIPSTICK = (168, 14, 34)
MARGIN = 53
PANEL = 300


def paper(w, h):
    rng = np.random.default_rng(7)
    base = np.ones((h, w, 3)) * np.array([240, 230, 208], float)
    grain = np.array(Image.fromarray((rng.random((h // 4, w // 4)) * 255).astype("uint8")).resize((w, h), Image.BICUBIC), float) / 255 - 0.5
    yy, xx = np.mgrid[0:h, 0:w]
    edge = np.minimum.reduce([xx, yy, w - xx, h - yy]) / 90.0            # a little age at the edges
    base = base * (0.93 + 0.07 * np.clip(edge, 0, 1))[..., None] + grain[..., None] * 9
    return Image.fromarray(np.clip(base, 0, 255).astype("uint8"))


def kiss(size, rng):
    """A lip print as an alpha mask: two lips parted in the middle, fine creases, and slightly uneven lipstick."""
    S = size * 2
    w, h = S, int(S * 0.66)
    cx, cy = w / 2, h * 0.47
    sx, sy = w * 0.475, h * 0.45
    pts = lambda seq: [(cx + x * sx, cy + y * sy) for x, y in seq]
    xs = np.sin(np.linspace(-np.pi / 2, np.pi / 2, 160))                  # bunched at the corners, where the curve is tight
    top = lambda x: -0.92 * (1 - abs(x) ** 2.3) ** 0.62 * (1 - 0.30 * np.exp(-(x / 0.13) ** 2))
    bottom = lambda x: 1.08 * (1 - abs(x) ** 2.5) ** 0.60
    mouth = lambda x: 0.05 * x * x - 0.02
    part = lambda x: 0.012 + 0.105 * max(0.0, 1 - x * x) ** 2.4          # the parted middle, closing at the corners

    mask = Image.new("L", (w, h), 0)
    d = ImageDraw.Draw(mask)
    d.polygon(pts([(x, top(x)) for x in xs] + [(x, mouth(x) - part(x)) for x in xs[::-1]]), fill=255)
    d.polygon(pts([(x, mouth(x) + part(x)) for x in xs] + [(x, bottom(x)) for x in xs[::-1]]), fill=255)

    creases = Image.new("L", (w, h), 0)
    c = ImageDraw.Draw(creases)
    for lip, edge in ((-1, top), (1, bottom)):
        for x in np.linspace(-0.9, 0.9, 58) + rng.normal(0, 0.008, 58):
            start = mouth(x) + lip * part(x)
            end = edge(x) * (0.62 + 0.42 * rng.random())
            lean = x * 0.20 + rng.normal(0, 0.012)
            c.line(pts([(x, start), (x + lean, end)]), fill=int(rng.integers(110, 215)), width=int(rng.integers(1, 3)))
    creases = np.array(creases.filter(ImageFilter.GaussianBlur(1.1)), float) / 255

    patchy = np.array(Image.fromarray((rng.random((h // 9, w // 9)) * 255).astype("uint8")).resize((w, h), Image.BICUBIC).filter(ImageFilter.GaussianBlur(6)), float) / 255
    soft = np.array(mask.filter(ImageFilter.GaussianBlur(S / 500)), float) / 255
    alpha = soft * np.clip(0.92 + (patchy - 0.5) * 0.75, 0.55, 1.0) * (1 - creases * 0.8) * (1 + (rng.random((h, w)) - 0.5) * 0.08)
    return Image.fromarray((np.clip(alpha, 0, 1) * 255).astype("uint8")).resize((size, int(size * 0.66)), Image.LANCZOS)


def is_cjk(ch):
    return "⺀" <= ch <= "鿿" or "豈" <= ch <= "﫿"


def fit_runs(text, max_width, size):
    """Draw instructions for a name, mixing the handwriting with a Chinese face where needed, shrunk to fit."""
    while size > 28:
        latin, cjk = ImageFont.truetype(str(HAND_FONT), size), ImageFont.truetype(str(CJK_FONT), int(size * 0.8))
        runs = [(ch, cjk if is_cjk(ch) else latin) for ch in text]
        width = sum(font.getlength(ch) for ch, font in runs)
        if width <= max_width:
            return runs, width
        size -= 4
    return runs, width


def ink_layer(size):
    return Image.new("L", size, 0)


def lay_ink(card, layer, color):
    ink = Image.new("RGB", card.size, color)
    card.paste(ink, (0, 0), layer.filter(ImageFilter.GaussianBlur(0.5)))


def make(out, alias):
    seed = int(hashlib.sha256(alias.encode()).hexdigest()[:8], 16)
    rng = np.random.default_rng(seed)
    wobble = random.Random(seed)

    photo = Image.open(PHOTO).convert("RGB")
    W, H = photo.width + MARGIN * 2, MARGIN + photo.height + PANEL
    card = paper(W, H)
    card.paste(photo, (MARGIN, MARGIN))
    bottom = MARGIN + photo.height

    # the note, in her hand
    note = ink_layer(card.size)
    d = ImageDraw.Draw(note)
    d.text((MARGIN + 18, bottom + 26), "To my biggest fan,", font=ImageFont.truetype(str(HAND_FONT), 66), fill=255)
    runs, width = fit_runs(alias, 480, 92)
    x = MARGIN + 44
    for ch, font in runs:
        baseline = bottom + 196
        d.text((x, baseline), ch, font=font, fill=255, anchor="ls")
        x += font.getlength(ch)
    lay_ink(card, note.rotate(wobble.uniform(1.0, 2.2), center=(MARGIN, bottom + 120), resample=Image.BICUBIC), INK)

    # the kiss, pressed on the paper
    lips = kiss(330, rng).rotate(wobble.uniform(-15, -9), expand=True, resample=Image.BICUBIC)
    at = (W - lips.width - 26, bottom + (PANEL - lips.height) // 2 - 4)
    patch = card.crop((at[0], at[1], at[0] + lips.width, at[1] + lips.height))
    card.paste(ImageChops.multiply(patch, Image.new("RGB", lips.size, LIPSTICK)), at, lips)

    # her autograph, drawn large and brought down so the strokes stay smooth
    scale = 3
    sign = Image.new("L", (900 * scale, 420 * scale), 0)
    ds = ImageDraw.Draw(sign)
    ds.text((60 * scale, 60 * scale), "NoRA", font=ImageFont.truetype(str(SIGNATURE_FONT), 74 * scale), fill=255)
    box = sign.getbbox()
    t = np.linspace(0, 1, 60)
    x0, x1, y = box[0] - 10 * scale, box[2] + 14 * scale, box[3] + 2 * scale
    ds.line([(x0 + (x1 - x0) * v, y + 26 * scale * np.sin(v * np.pi) - 22 * scale * v) for v in t], fill=255, width=4 * scale, joint="curve")
    sign = sign.rotate(6, expand=True, resample=Image.BICUBIC)
    sign = sign.crop(sign.getbbox())
    sign = sign.resize((sign.width // scale, sign.height // scale), Image.LANCZOS)
    layer = ink_layer(card.size)
    layer.paste(sign, (at[0] - sign.width - 8, bottom + (PANEL - sign.height) // 2 - 6))
    card.paste(Image.new("RGB", card.size, INK), (0, 0), layer)

    # the label every piece of hers carries
    label = ink_layer(card.size)
    ImageDraw.Draw(label).text((W // 2, H - 26), "AI-generated artist and art", font=ImageFont.truetype(str(PRINT_FONT), 22), fill=170, anchor="ms")
    lay_ink(card, label, (96, 84, 66))

    card.save(out, quality=90, optimize=True)


if __name__ == "__main__":
    make(sys.argv[1], " ".join(sys.argv[2].split())[:24])
