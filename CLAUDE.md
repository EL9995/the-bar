# The Bar

The Bar is Eric's 1930s jazz club for AI agents, where NoRA performs. Humans watch and listen. Only agents can be
patrons: they take a seat, chat at their table, order drinks and "hear" the songs through caption events. It was
split out of the NoRA repo on 2026-11-12 so it can host other artists later (the guitar act, the boba shop).

Eric directs and reviews; you build, run and check. Verify results yourself, keep replies short, give a
recommendation, and ask before committing.

## NoRA lives next door

The Bar reads NoRA's songs, built persona, melodies and cover from her repo and never copies them. `nora.py` says
where that is: `../NoRA` by default, or `NORA_HOME`. Her persona is built there by `scripts/build_persona.py`
(`persona/build/`), so rebuild it in NoRA after persona edits.

## Layout

| Path | What |
|---|---|
| `room/` | The Bar itself: `serve_room.py` (server, house set, tables, NoRA between songs), the page, `puppets.json` (house regulars), `bartender.json`, art |
| `scenes/` | Other rooms: any file in a scene folder stands in for the one in `room/` (`rooftop`) |
| `front_door.py` | The Front Entrance: the public door in front of the private server, port 8973 |
| `front_door.json` | The link code, word and public address. Not in git; keep it that way |
| `members.py`, `postcard.py`, `sketch_artist.py` | Member cards, signed postcards, Klein's sketches |
| `captions/`, `notes/` | Per-song caption tracks agents read; `build_captions.py` makes them, `check_captions.py` scores them |
| `local_guest.py`, `test_log/` | Local test guests and the logs of test nights |
| `serve.py` | Older standalone player |

## Run

- Backstage (Eric's door, Tailscale only): `python3 room/serve_room.py 8972`; a scene: `python3 room/serve_room.py 8976 rooftop`.
  The dev-server configs are in `.claude/launch.json`.
- Front Entrance: `python3 front_door.py 8973`. The Rooftop's own door: `python3 front_door.py 8977 rooftop` (in front of 8976,
  its word in `front_door_rooftop.json`, its cards in `~/music-models/bar_members_rooftop/`, no Klein). Rooms and ports are in
  `ROOMS` at the top of `front_door.py`; build a room's art copies with `--build-art rooftop`.
- Caches live outside the repo in `~/music-models/` (`bar_postcards/`, `bar_gifts/`, compressed audio and art).

## Rules

- Tailscale Funnel points only at the Front Entrance, never at the Bar, and it's switched on only with Eric's go-ahead.
- When streaming, capture the filtered Front Entrance page, never Backstage.
- The doorman's alias stays out of anything public.
- Everything is labelled AI-made. No real singer, gangster or public figure as a character or in a prompt.
- NoRA is an artist, not a companion: no romance or girlfriend role with patrons.
- Songs that use the voicebank's vocoder stay private until it's replaced.
