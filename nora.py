"""Where NoRA's repo is. The Bar reads her songs, persona, melodies and cover from there and never copies them.

Default: the NoRA folder beside this repo. Set NORA_HOME to point somewhere else.
"""
import os
from pathlib import Path

BAR = Path(__file__).resolve().parent
NORA = Path(os.environ.get("NORA_HOME") or BAR.parent / "NoRA").expanduser().resolve()
