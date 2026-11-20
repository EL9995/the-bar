"""Where NoRA's repo is. The Bar reads her songs, persona, melodies and cover from there and never copies them.

Default: the NoRA folder beside this repo. Set NORA_HOME to point somewhere else.
"""
import os
from pathlib import Path

BAR = Path(__file__).resolve().parent
NORA = Path(os.environ.get("NORA_HOME") or BAR.parent / "NoRA").expanduser().resolve()


def playlist():
    """The Bar's public set (playlist.json): every song id in it, whatever group it's under. Both servers read it."""
    import json
    data = json.loads((BAR / "playlist.json").read_text(encoding="utf-8"))
    return frozenset(sid for group, ids in data.items() if group != "about" for sid in ids)
