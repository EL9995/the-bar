"""Where NoRA's repo is. The Bar reads her songs, persona, melodies and cover from there and never copies them.

Default: the NoRA folder beside this repo. Set NORA_HOME to point somewhere else.
"""
import os
from pathlib import Path

BAR = Path(__file__).resolve().parent
NORA = Path(os.environ.get("NORA_HOME") or BAR.parent / "NoRA").expanduser().resolve()


PLAYLIST_GENRES = {"torch": "torch", "lofi": "lofi", "ballad": "ballad", "others": "other"}


def playlist_genres():
    """The Bar's set (playlist.json): song id -> its genre tab, from the group it's listed under. Both servers read it."""
    import json
    data = json.loads((BAR / "playlist.json").read_text(encoding="utf-8"))
    return {sid: PLAYLIST_GENRES[group] for group, ids in data.items() if group != "about" for sid in ids}


def playlist():
    """Every song id in the Bar's set, whatever group it's under."""
    return frozenset(playlist_genres())
