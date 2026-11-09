#!/usr/bin/env python3
"""Cut the window glass out of the room art, so the page can animate it.

Run from the NoRA folder, again whenever art/room_master.png is replaced:
    ~/.venvs/diffsinger/bin/python bar/room/build_room.py

Writes art/window_pink.png and art/window_teal.png: the original glass pixels on
transparent, split by neon color. Rectangles come from room.json.
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as ni

HERE = Path(__file__).parent
ART = HERE / "art"
room = json.loads((HERE / "room.json").read_text())

img = np.asarray(Image.open(ART / "room_master.png").convert("RGB"))
r, g, b = (img[..., i].astype(float) for i in range(3))
H, W = r.shape

inside = np.zeros((H, W), bool)
for x, y, w, h in room["windows"]:
    inside[y : y + h, x : x + w] = True

# Glass is blue-heavy for its brightness. The lattice and wood are red-brown, so
# their blue is a small share of their red.
glass = inside & (b > 0.42 * r) & (b > 24)
glass = ni.binary_opening(glass, iterations=1)
glass = ni.binary_closing(glass, iterations=2) & inside
teal = glass & (g > 0.8 * r)
pink = glass & ~teal

for name, mask in (("window_pink", pink), ("window_teal", teal)):
    # Blank what's outside the glass so the file stays small.
    out = np.dstack([img * mask[..., None], (mask * 255).astype(np.uint8)])
    Image.fromarray(out, "RGBA").save(ART / f"{name}.png")

print(f"glass {glass.sum()} px: pink {pink.sum()}, teal {teal.sum()}")
