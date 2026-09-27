# Chess Trainer

A backend that turns your own games into training material. It imports a
player's games from Lichess and Chess.com, analyzes every move with Stockfish,
reports where winning chances are being lost, and builds puzzles from the
player's own mistakes.

This is the MVP: ingestion, analysis, reports, puzzles, an HTTP API, and a
small web frontend to use it. Spaced repetition, tactical motif detection, and
rating-band baselines are planned and the design leaves room for them (see
[Designed for later](#designed-for-later)).

## Quick start

Requirements: Python 3.11+, [uv](https://docs.astral.sh/uv/), Docker, and a
Stockfish binary (`brew install stockfish`).

```bash
cp .env.example .env                 # set STOCKFISH_PATH if yours differs
docker compose up -d                 # Postgres on localhost:54329
uv sync
uv run alembic upgrade head

uv run uvicorn chess_trainer.api.app:app --reload    # app on :8000, API docs at /docs
uv run chess-trainer-worker                          # in a second terminal
```

Then open <http://localhost:8000>: create a user, link an account, import
games, and watch the analysis run. For rated practice puzzles, open Puzzles →
Lichess database and load part of the Lichess puzzle database, or from a
terminal:

```bash
uv run chess-trainer-puzzle-library --limit 100000      # streams only what it needs
```

The API works on its own too:

```bash
curl -X POST localhost:8000/users -H 'content-type: application/json' \
     -d '{"display_name": "Me"}'                                   # -> {"id": 1, ...}
curl -X POST localhost:8000/users/1/accounts -H 'content-type: application/json' \
     -d '{"platform": "lichess", "username": "your-name"}'         # -> {"id": 1, ...}
curl -X POST localhost:8000/accounts/1/import -H 'content-type: application/json' \
     -d '{"max_games": 20, "time_classes": ["blitz", "rapid"]}'    # -> {"job_id": 1}
curl localhost:8000/jobs/1               # import status, plus the analysis job it queued
curl localhost:8000/users/1/report       # weakness report
curl localhost:8000/users/1/puzzles      # puzzles from your mistakes
```

Tests and linting:

```bash
uv run pytest             # 307 tests; integration tests need `docker compose up -d`
uv run ruff check .
```

## API

| Method & path | Purpose |
|---|---|
| `GET /users` | List users (exists because there is no login yet) |
| `POST /users` | Create a user |
| `GET /users/{id}` | User and linked accounts |
| `POST /users/{id}/accounts` | Link a Lichess or Chess.com account |
| `POST /accounts/{id}/import` | Queue an import (and, by default, analysis): the most recent `max_games` (default 50, up to 500), or `"max_games": null` for the player's whole history. Returns `202 {job_id}` |
| `POST /accounts/{id}/analyze` | Queue (re-)analysis of stored games, optionally at a new depth |
| `GET /jobs/{id}` | Status, progress, result, and child jobs |
| `GET /users/{id}/sync` | Automatic sync interval, and an import of your games being analyzed right now (for the app to follow) |
| `GET /accounts/{id}/games` | Stored games, newest first |
| `GET /users/{id}/games` | Games across all accounts with your color, result, and accuracy (`account_id`, `limit` ≤ 500, `offset`; the app pages through all of them) |
| `GET /games/{id}/analysis` | Game report: every move classified and explained, per-side totals, and the game's key moments (its turning points from your side, each with a one-line summary) |
| `GET /users/{id}/report` | Weakness report (`account_id`, `time_class`, `since` filters) |
| `GET /users/{id}/highlights` | Your great and brilliant moves, newest game first (`kind`, `account_id`, `time_class`, `limit`, `offset`), with counts and the number of analyzed games not yet checked for them |
| `GET /users/{id}/repeated-mistakes` | Positions where you went wrong in at least `min_games` (default 2) games, most repeated first, with the moves you played, the better move, its best continuation and the games (same filters, plus `family`) |
| `GET /users/{id}/opening?family=` | One opening: its most common entry line in your games, and your analyzed games in it with the plies where you went wrong (same filters) |
| `GET /users/{id}/puzzles` | Puzzles (`outcome`, `phase`, `severity`, `account_id`, `limit` ≤ 500, `offset`; the app pages through all of them) |
| `GET /puzzles/{id}` | One puzzle: start position, the opponent's last move, side to move, full solution, and why the game move was a mistake |
| `GET /library` | Lichess puzzle library: how many are loaded, and counts per theme |
| `POST /library/import` | Queue a load of the Lichess puzzle database (`limit`, default 100,000) |
| `GET /library/puzzles` | A random sample of library puzzles (`rating_min`, `rating_max`, `theme`, `limit` ≤ 50) |
| `GET /library/puzzles/random` | A random library puzzle (`rating_min`, `rating_max`, `theme`, `exclude`) |
| `GET /library/puzzles/{id}` | One library puzzle, with the setup move and solution in SAN |
| `POST /analysis/move` | Score a move played in any position (`fen`, `uci`) as game analysis would: classification, win-chance loss, better move, reasons, and the engine's reply |
| `POST /analysis/reply` | The engine's move in a position (`fen`); null when the game is over |
| `GET /users/{id}/puzzle-rating` | Your rating on the Lichess puzzle scale (an estimate from game ratings until a puzzle is rated) |
| `GET /users/{id}/training` | What you should train and why: tactics you miss or allow, openings you play, phases where you go wrong, plus rating and progress |
| `GET /users/{id}/recommended-puzzles` | Library puzzles picked for you: near your puzzle rating, not attempted before, each with the focus it trains (`limit` ≤ 30, `exclude`) |
| `POST /users/{id}/library-attempts` | Record a finished attempt at a library puzzle; the first attempt at a puzzle moves your puzzle rating |

Interactive docs are served at `/docs`.

## Frontend

A single-page app in `src/chess_trainer/web/`, served by the API at `/app`
(same origin, so no CORS setup). Navigation is a narrow icon rail (a tab bar on
phones), so the board pages get the width. Every page sets the browser tab
title, and going back returns a list page to where you were scrolled and how
many rows you had open: those values are kept on the history entry itself, so
following a link to the same page still starts fresh.

| Page | What it does |
|---|---|
| Home | Accuracy and error rate, what to work on, recent games, next puzzle |
| Games | Every game, searchable by opponent or opening and filtered by result, colour, time control and account (the filters stay in the URL), 50 rows at a time. The game page goes back to the list as you filtered it, and "Newer"/"Older" step through that list. Each game opens with its result and both accuracies up top, the board with an eval bar and a winning-chances graph under it, and a coach card for the current move: its class (great `!`, brilliant `!!`, and `□` for a forced move, the only legal one), winning chances before and after, the reasons it was good or bad, and the best line. Tabs below hold the move list, "Key moments" (the game's turning points with a line on each; click one to jump to it) and a per-side summary. "Great and brilliant moves" lists every one you have played, each opening the game at that move |
| Puzzles | Three sources: puzzles from your own mistakes (opening on the unsolved ones, with solved ones a click away, 40 cards at a time); "For you", Lichess puzzles picked from your puzzle rating, the tactics you miss or allow in your games and the openings you play, with the reasons listed; and the Lichess database browsed by difficulty and theme. Solve by clicking or dragging; finished Lichess puzzles move your puzzle rating. After any puzzle, step back through its moves (← → Home End, the buttons under the board, or click a move), and "Keep playing" carries on against the engine with each of your moves scored as in game analysis |
| Stats | Move quality, accuracy by game, and errors by phase, clock, and opening. Click an opening to see its line on a board and go through your games in it, stopping at each of your errors to show the move you should have played. "Mistakes you repeat" lists positions you went wrong in more than once; each opens on a board with your moves and the better one, its best continuation, and "Play on from here" to continue against the engine with your moves scored |
| Import | Link accounts and import; progress shows as a banner on every page. After the first import, new games are imported and analyzed automatically every 15 minutes |

**Design system.** One stylesheet (`styles.css`) built on tokens: an ebony
surface scale, ivory for primary actions, blue for focus and selection, and a
slate-and-ivory board. Move quality has one colour and one symbol each
(best ★, inaccuracy ?!, mistake ?, blunder ??), defined once in `ui.js`
(`MOVE_KINDS`) and reused by the board badge, move list, charts, and tables.
Reusable pieces live in `ui.js` (buttons, panels, stat tiles, empty states,
dialogs), `board.js` (board, eval bar, thumbnails), and `charts.js`.

Decisions worth knowing:

- **No build step.** Plain HTML, CSS, and ES modules: no Node toolchain and
  nothing to install. The trade-off is no type checking or component
  framework; the code compensates with small modules and one `h()` helper.
- **Two vendored assets, no runtime dependencies:** chess.js (BSD-2-Clause)
  for move legality, and the "cburnett" piece set (BSD) that Lichess and
  Wikipedia use. Charts are hand-drawn SVG, so there is no charting library.
- **The board knows nothing about chess rules.** It draws a position, marks,
  arrows, and a badge, and reports the square picked. A press reports its
  square immediately and a drag reports the drop square, so click-to-move and
  drag-and-drop share one code path.
- **Accuracy is a simplified version of Lichess's:** the mean of a per-move
  score derived from win-probability loss. It will not match Lichess or
  Chess.com numbers exactly.
- **"What to work on" has minimum sample sizes** (`insights.js`), so a few
  unlucky moves are not reported as a weakness.
- **Solved marks are stored in the browser**; for puzzles from your own
  games that is the only record, and the UI says so. Attempts at Lichess
  puzzles are also saved on the server, where they drive the puzzle rating.
- **Move sounds are synthesized** (`sounds.js`, Web Audio): a knock for a
  move, a heavier double knock for a capture, so there are no audio files to
  ship or license. The board plays them itself when a new position is one
  move on from the last (`board.moveBetween`, read from piece placement), so
  every page gets them and stepping back, jumping or resetting stays silent.
  A toggle in the menu turns them off; the choice is kept in the browser.
- **All text goes through `textContent`** (`dom.js`), so usernames and opening
  names from the platforms cannot inject markup.
- There is no login: the chosen profile is remembered in `localStorage`
  (`?user=ID` overrides it).

## Architecture

```
        HTTP                      jobs table (Postgres)
client ──────► FastAPI ──enqueue──► ┌────────────┐ ◄──claim── worker process
                 │                  │ queued jobs│              │
                 │ reads            └────────────┘              ├─ ingestion  (Lichess / Chess.com)
                 ▼                                              ├─ analysis   (Stockfish + eval cache)
        reports, puzzles ◄───────────── Postgres ◄──────────────┴─ puzzles
```

```
src/chess_trainer/
├── config.py        every tunable, from environment variables
├── db/              models, enums, session
├── accounts/        users and their platform accounts
├── ingestion/       GameSource protocol, Lichess + Chess.com clients, retrying HTTP, normalization
├── analysis/        winprob, classify, phase, clock, openings, explain, motifs  (pure)
│                    engine, cache, replay, moves, pipeline     (I/O at the edges)
├── reports/         game report, weakness report, opening explorer, repeated mistakes, motif extension point
├── puzzles/         builder (pure), validators, generator, service
├── library/         Lichess puzzle database: parse, present (pure), feed (streaming), store, cli
├── training/        personal training: rating, focus (pure), mistakes, service
├── jobs/            queue, handlers, worker
├── api/             FastAPI app, routes, schemas
└── web/             static frontend served at /app (no build step)
```

The rule throughout: **chess logic is pure, I/O lives at the edges.** Move
classification, phase detection, win probability, and puzzle building are
plain functions with no database, engine, or network access, which is why they
can be tested with known positions and a scripted engine.

## Design decisions

### Background jobs: Postgres as the queue

The API inserts a row into `jobs`; a separate worker process claims rows with
`SELECT … FOR UPDATE SKIP LOCKED`, so several workers can run without ever
taking the same job. The status endpoint reads the same row.

- **Versus FastAPI `BackgroundTasks`:** those run inside the API process, are
  lost on restart, and compete with requests for CPU. Stockfish needs its own
  process.
- **Versus Celery / RQ:** both need a broker (Redis or RabbitMQ) and bring
  more moving parts. In return you get retries, scheduling, routing, and
  dashboards. None of that is needed yet, and throughput here is limited by
  Stockfish, not by a queue that polls once a second.
- **Upgrade path:** handlers are plain functions of `(session, job, context)`
  (`jobs/handlers.py`). Moving to Celery means new wrappers, not new logic.

Jobs are resumable: analysis commits per game and skips games already done, so
a crashed job (detected by a stale heartbeat) is simply re-queued.

### Importing a whole history

"All games" on the Import page (`max_games: null`) reads every game the player
has. On Chess.com that is one request per monthly archive; on Lichess, the
export endpoint without its `max` limit. An import that long reports progress
every 50 games (`ingestion/service.PROGRESS_EVERY`). Each report commits the
games stored so far and refreshes the job's heartbeat, so the import is not
mistaken for a crashed job, and a retry skips what was already stored. The
analysis it queues is the slow part, about a minute per game. It runs newest
first, so recent games become available first, and it resumes after a
restart.

### Automatic sync: the worker imports new games on a timer

Every `AUTO_SYNC_MINUTES` (15) the worker queues an ordinary import job,
flagged `auto`, for each linked account (`jobs/scheduler.py`).

- **Only accounts imported before are synced**, so linking an account never
  starts a large import by itself.
- **Fetched from a day before your newest stored game.** A game that finished
  just before the last sync can reach the platform's archive late; duplicates
  are skipped, so the overlap costs only a fetch. Chess.com serves whole
  monthly archives, so a sync reads at most the current and previous month.
- **One try per interval.** An account with an import queued in the last
  interval is skipped, whatever that import's outcome, so a site that is down
  is not hit on every poll.
- **Quiet when nothing is new.** A sync that stores no games queues no
  analysis. The app checks `GET /users/{id}/sync` once a minute while open,
  and shows the banner only when new games are being analyzed; pages
  refresh when it finishes.
- **A timer in the worker, not cron or Celery beat**, because the worker is
  already the one process that must run, and the jobs table already
  records every sync.

### Mistakes are measured in win probability, not centipawns

Dropping from +8 to +5 loses three pawns of evaluation and almost no winning
chances; dropping from +1 to −2 changes the result of the game. Evaluations
are converted to win probability with the curve Lichess fitted to real games
(`analysis/winprob.py`), and a move is labeled by the points it gave away:
≥5 inaccuracy, ≥10 mistake, ≥15 blunder (configurable).

Edge cases, each covered by a test:

| Case | Handling |
|---|---|
| Point of view | Evals are stored from White's side; `win_pct()` is the only place that flips them |
| Forced mate | 100% / 0% regardless of length, so a slower mate is not an error |
| Mate already on the board | Scored from the rules; the engine is never asked |
| Played move is the engine's first choice | Loss is 0 (otherwise searching the two positions separately invents noise) |
| Position looks better after the move | Search noise; loss clamped to 0 |
| Only one legal move | Flagged `is_forced`, never an error, excluded from reports |
| Book moves | Flagged `in_book` but still classified (some named gambits are simply bad) |

### Great and brilliant moves

Labels for the good moves worth showing off, decided at analysis time
(`analysis/highlights.py`) for the tracked accounts' moves only. Both are
deliberately rare: across 226 games the dev profile has 51 great moves
(about one in four games) and 10 brilliant ones (one in twenty).

- **Brilliant: a sound sacrifice.** After the move the opponent can win at
  least two points of material (an exchange or more) beyond what the move
  took, counted with a static exchange (captures on one square, cheapest
  piece first, either side may stop). The move must also be the engine's
  choice or within 2 win-% points of it. Not a sacrifice: material that was
  lost whatever the mover did (compared with the safest legal move, so a
  rook forked with check is not "given"), or a piece left en prise while
  the move threatens as much in return.
- **Great: the only good move.** The mover played the engine's first choice
  and its second choice is at least 15 win-% points worse. That needs a
  second engine line (MultiPV 2), so it is searched only where a move could
  be great; obvious only-moves are skipped because the second best is
  always far worse there: recaptures, taking the piece that just moved,
  captures that simply win material, and moving a hanging piece to safety.
- **Neither** in book, with one legal move, when already winning (90%+), or
  when left below 35% (an only move that keeps a lost game lost).

The second engine line costs about two seconds a game. Games analyzed
before these labels existed (or before `HIGHLIGHTS_VERSION` changes) are
checked by the next analysis job without being re-analyzed; the page offers
to queue that job. Thresholds are settings (`GREAT_GAP`,
`BRILLIANT_MIN_SACRIFICE`, ...).

### Key moments: a game's turning points

Stepping through 80 plies hides what mattered. `reports/key_moments.py`
picks the turning points from your side, from the stored moves at read time
(no migration, works for every analyzed game), each with a one-line summary:

| Kind | When | Win-% at stake |
|---|---|---|
| Your mistake | your mistake or blunder | what it cost |
| Missed chance | the same, right after the opponent's mistake or blunder | what it cost |
| You punished it | a good answer to the opponent's mistake or blunder | what their error offered |
| Your opponent's mistake | their mistake or blunder not told by one of the two above | what it offered |
| Great / brilliant | marked by the analysis | the gap to the second best (brilliant always qualifies) |

The top `KEY_MOMENTS_MAX` (10) with at least `KEY_MOMENT_MIN_SWING` (10) are
kept, in game order; the dev profile's games have six on average. Clicking
one shows that move, with its full explanation in the coach panel.

### Game phases

A simplified version of Lichess's "Divider" (`analysis/phase.py`), based on
counting minor and major pieces (N, B, R, Q of both colors):

- **Endgame:** 6 or fewer remain.
- **Middlegame:** 10 or fewer remain, *or* either side has fewer than 4 pieces
  on its back rank (development is done), *or* 15 moves have been played.
- **Opening:** everything before that.

Phases only move forward. The ply where each phase starts is stored per game.

### Evaluation cache

Analysis is the expensive part, so no position is evaluated twice
(`analysis/cache.py`). A cached row answers a request only if:

1. it came from a **compatible engine config**,
2. at **at least the requested depth**,
3. with **at least the requested number of lines** (puzzles need two).

A row is only ever overwritten by a deeper search, enforced inside the upsert
so concurrent workers can't clobber each other.

- **Cache key:** `board.epd()` — pieces, side to move, castling, en passant —
  without move counters, so transpositions and different games share rows.
- **Engine fingerprint:** engine name and version (from the UCI handshake)
  plus options that change *what* is evaluated (a custom NNUE file).
  **Threads and hash size are deliberately excluded**: they change speed, not
  meaning, and including them would discard the whole cache whenever you tune
  performance. Upgrading Stockfish creates a new config, and games are
  re-analyzed with it on the next analyze job.
- **History-sensitive positions:** a repeated position, or one close to the
  50-move rule, can evaluate as a draw for reasons the key doesn't capture.
  These are analyzed with their move history and never cached. Everything else
  is analyzed from the bare position, so its row is valid in any game.
- **Mixed depths:** a deeper cached eval may sit next to a fresh shallower one
  for the same move. That is allowed (deeper is better) and both depths are
  stored on the move for auditing.

### Both sides' moves are analyzed and stored

Every position is evaluated anyway, so storing the opponent's moves costs no
engine time. Reports filter by the user's color. It also means a game between
two tracked accounts is stored and analyzed once.

### Puzzles need a real solution

Not every mistake is a puzzle. A candidate (a mistake or blunder that wasn't
forced) is accepted only if (`puzzles/builder.py`):

1. the best move beats the second-best by ≥15 win-% points, or is the only
   move that mates;
2. the solver ends up at least equal (≥50%) — "find the least-bad losing
   move" is not a fun puzzle;
3. the stored line is legal and ends on the solver's move.

The solution is then extended — opponent's best reply, solver's next move —
for as long as the solver's move stays unique, up to 10 plies. Each step
stores its evaluation and the runner-up move, so a puzzle can be re-validated
later without the engine.

Rejected candidates are kept with a reason (`not_unique`, `still_lost`, …), so
tuning the thresholds is a query, not a re-analysis.

**Honest limitation:** uniqueness is a *proxy* for "tactical". It filters out
positions with several good moves and most vague positional slips, but it
can't tell a quiet only-move from a combination. That is motif detection,
which is the next phase.

### Move explanations are built at read time from stored lines

Each move in a game report carries `explanation`: a list of reasons with a
stable `code` and a sentence (`analysis/explain.py`). Examples:

- "Puts the knight on g4 where it can be taken with Bxg4. Black wins a piece: 8...Bxg4 9. Bd2 Nge7."
- "Ignores the threat to the rook on e2: Rxe2 wins it."
- "Allows f4, forking the knight and the queen."
- "Misses Qxh5 (takes the undefended knight on h5), winning two pawns."
- "Misses a forced mate in 2: …" / "Allows White a forced mate in 1: 4. Qxf7#"

No extra engine work is needed. The analysis already stores the engine's best
line from every position, and the line from the position *after* a move
(how the opponent punishes it) is the next ply's `best_line`. Explanations
are therefore computed when a report is read, not stored. Every previously
analyzed game gets them, and improving the wording needs no migration or
re-analysis.

How a material claim is made:

1. Follow the punishing line (and the best line) for up to 8 plies and count
   material at the first *quiet* point: nobody in check, and the next move
   neither captures nor checks. Counting mid-exchange would report a queen as
   lost when it is about to be recaptured.
2. If the opponent just captured and this move (or the best move) takes back
   on that square, count from before their capture. A recapture restores
   balance; it doesn't "win" a piece.
3. Cross-check against the engine: a claim of N points needs the eval to have
   moved by at least 60·N centipawns. Line counting can stop mid-trade (a pawn
   taken now and won back three moves later, as in the Petrov); the eval
   can't be fooled that way.

"Hanging", "ignores the threat" and "stops defending" are only said when
they are literally true on the board. Otherwise the reason falls back to the
line and its net result. A mistake with no material or mate consequence
never gets an invented tactic. It gets the positional facts that can be
checked on the board or in the engine lines instead: the opponent's best line
keeps checking the king, the reply chases a piece with tempo, the king walk
gives up castling, a pawn leaves the castled king's shelter, a passed pawn is
let through, or the engine's move had a plain purpose (castling, developing a
minor piece, pushing a passed pawn). A mistake made while still clearly
winning or already lost (±3 pawns) is said to be one. Only when none of these
applies does it fall back to "the engine prefers X". On one real game
history that fallback went from 58% of errors to 33%.

### Lichess puzzle database: a shared library, streamed in

Your own puzzles are scarce: they need analyzed games and a mistake with one
clearly best reply. The [Lichess puzzle database](https://database.lichess.org/#puzzles)
(CC0, about 5 million rated and themed puzzles) fills the gap.

- **Separate table.** Library puzzles belong to no user and no game, so they
  live in `library_puzzles` rather than being squeezed into `puzzles`
  (whose rows carry a user, game, ply, and engine provenance).
- **Streamed, never saved to disk.** The ~310 MB `.csv.zst` is downloaded and
  decompressed on the fly (`library/feed.py`). Importing the first 100,000
  puzzles reads only the first few megabytes. The file is ordered by puzzle
  id, which is effectively random, so a prefix is a fair sample of ratings
  and themes.
- **Quality floor.** Rows with popularity below 50 (Lichess players' net vote)
  or fewer than 50 plays are skipped. That keeps about 80% of puzzles and drops
  disliked ones and ones whose rating hasn't settled. Both thresholds are
  settings.
- **Idempotent.** Rows are upserted by Lichess id in batches, each committed,
  so a dropped download keeps what was stored and a re-import just refreshes
  ratings and play counts.
- **Cheap structural checks at import, full legality when served.** Replaying
  every line for 5 million rows would dominate import time for data Lichess
  has already validated. `library/present.py` replays a puzzle when it is
  served and turns it into the trainer's format (setup move + steps in SAN).
- **Random selection without sorting.** Each row gets a uniform `random_key`
  (indexed); a random puzzle is the first match at or after a random point,
  wrapping once. `ORDER BY random()` would sort every matching row on each
  request.
- **Difficulty from your puzzle rating.** The hub offers a ±100 window around
  your puzzle rating (see below), 300 below it, or 300 above it.
- **Themes are hidden until you finish.** "Fork" or "mate in 2" gives the
  answer away, so the trainer shows them only after the puzzle is done (as
  Lichess does).

The import runs as a background job (started from the Puzzles page) or from
the command line; both call `library/store.import_library`.

### Recommended puzzles: rating, mistakes and playstyle

"For you" picks Lichess puzzles from three kinds of evidence (`training/`).

- **Puzzle rating (Glicko-1, `training/rating.py`).** A puzzle is an opponent
  with a published rating and deviation; a clean solve is a win and anything
  else (a wrong move, a hint, the solution shown) a loss, as on Lichess.
  Glicko rather than Elo because its deviation says how sure the rating is:
  it starts wide (250), so the first puzzles move the rating a long way, and
  has a floor (70) so it keeps adapting. The rating is seeded from the median
  of your last 30 rated games, with 200 added to Chess.com ratings because
  Lichess ratings run higher; the offset is rough and the wide deviation is
  what corrects it. Only the first attempt at a puzzle is rated. A puzzle
  left after a wrong move or a hint is recorded as a loss, so skipping the
  ones that go badly does not inflate the rating.
- **Mistakes become Lichess themes (`analysis/motifs.py`).** Each of your
  last 600 mistakes and blunders is tagged from its stored engine lines: the
  best line is the tactic you missed, the reply line is the tactic you
  allowed. The tagger names hanging pieces, forks, pins, skewers, discovered
  attacks, promotions and mates, using Lichess's own theme names so matching
  puzzles is an array lookup. It is conservative like the explanations: a
  fork counts only if a forked piece is then taken. On real games about a
  quarter of serious errors get a motif; the rest are positional or lose
  material in ways it does not name. Tags are computed at read time, so
  games analyzed before the tagger existed are covered and changing it needs
  no migration.
- **Playstyle is what can be measured.** The openings you play (matched to
  the database's opening tags) and the pace of your games: mostly bullet and
  blitz gets short puzzles at your level, mostly slower games gets long ones.
  "Aggressive" or "positional" is not guessed at.
- **The mix (`training/focus.py`).** Half the puzzles train tactics from your
  mistakes, 20% your openings, 15% the phases where your errors happen, 15%
  anything at your level. Within a group, weight is the square root of the
  count, so the commonest error leads without crowding out the rest. A
  pattern needs two games; an opening needs three.
- **Picking.** Each slot looks for an unattempted puzzle within ±100 of your
  rating, then ±200, then ±400, and falls back to "at your level" if its
  focus has none, saying so. Attempted puzzles are excluded in SQL.
- **Every pick carries its reason**, shown on the hub. On a card and in the
  trainer a tactic pick only says "From your mistakes" until the puzzle is
  finished, because naming the tactic gives the answer away.

### Playing on: live scoring uses the analysis code

After a puzzle, or from a repeated mistake, you can keep playing against the
engine (`web/playon.js`). Each move goes to `POST /analysis/move`, which runs
the same functions game analysis runs (`win_pct_loss`, `classify`,
`explain_move`, the same thresholds), so a move gets the verdict it would
get in an analyzed game. The differences are forced by there being no game:
no opening book, clock or phase.

- **The API process has its own engine** (`api/deps.SharedEngine`), started
  on the first request that needs it and guarded by a lock, because a UCI
  engine searches one position at a time. The worker keeps its own. A
  queued job would add a second of polling to every move.
- **Same depth as game analysis** (`LIVE_DEPTH`, defaulting to
  `ANALYSIS_DEPTH`), so a verdict matches what the analysis would say and
  the engine's reply is the top move the analysis would show. A new position
  still answers in under a second. Evaluations go through the shared cache:
  positions from your analyzed games are already there, and each new
  position is searched once (your move's "after" is the next move's
  "before").
- **The engine always answers with its top move** at that depth. It is a
  sparring partner for checking your ideas, not an opponent at your level.

### One time-class formula for both platforms

Lichess and Chess.com draw the bullet/blitz/rapid lines differently. Every
game is classified with Lichess's formula (`base + 40 × increment`), so a
filter or report bucket means the same thing regardless of source.

### Opening names from one dataset

Lichess puts the opening in the PGN; Chess.com only gives a URL slug. Each
game is matched by position against the bundled Lichess openings dataset
(CC0, `data/openings.tsv`), so both platforms get identical names, and
`opening_ply` records where the player left theory. Rebuild the file with
`scripts/build_openings.py`.

The dataset stores positions, not move orders, so the line shown for an
opening on the Stats page comes from your own games. In each game it takes the
moves up to the first position named exactly after the family (1.e4 c6 for
the Caro-Kann), falling back to the first position of that family, and then
shows the most common of those lines. Transpositions then show up the way you
actually play them.

### Repeated mistakes are grouped by position

A habit is the same wrong move in the same spot, so errors are grouped by the
position they were made in (FEN without the move counters), not by the move
or the opening name. That catches the same mistake reached by different move
orders, and under different opening names (a position that is "Petrov's
Defense" in some games and "Italian Game" in others). A position counts once
per game, so shuffling back and forth within one game is not a habit; a group
needs two games. The better move shown is the engine's most common choice
across the games, and the explanation is the newest game's. The best
continuation is the engine line stored for the newest game whose best move
matches, cut to 10 plies because deeper engine lines get speculative; on the
board, ← → play through it and ↑ ↓ change mistake.

### Time pressure scales with the time control

"Under 30 seconds" would label most of a 1-minute game as time pressure. The
threshold is `min(30s, 10% of base time)`, both configurable.

### Smaller choices

- **Sync SQLAlchemy and httpx.** The worker is bound by the engine and FastAPI
  runs sync routes in a thread pool; async would add complexity for no gain.
- **Enums stored as strings**, so adding a member is not a migration.
- **Weakness aggregation in Python.** One light row per move, grouped by pure
  functions. Simple to test; replaceable by SQL `GROUP BY` if it ever matters.
- **Variants and custom-start games are skipped at import**, with the reason
  counted in the job result. So are games shorter than 4 plies.
- **Imports don't auto-apply "since last sync".** A second import with a
  different time-class filter must still reach older games; the unique
  constraint makes re-fetching harmless. Pass `since` explicitly to narrow it.

## Data model

| Table | Purpose |
|---|---|
| `users` | A person. No auth yet |
| `chess_accounts` | A Lichess or Chess.com account, linked to a user |
| `games` | One row per game: PGN, players, time control, opening, phase boundaries, analysis depth |
| `account_games` | Which tracked account played which color |
| `engine_configs` | Engine identities whose evaluations are comparable |
| `position_evals` | The cache: (position, engine config, line count) → depth and lines |
| `move_analyses` | One row per move: evals, win %, classification, phase, clock |
| `puzzles` | Puzzle candidates with full solution, status, and provenance |
| `library_puzzles` | Puzzles from the Lichess puzzle database, shared by all users |
| `library_themes` | Puzzle count per theme, refreshed after each library import |
| `puzzle_ratings` | One row per user: Glicko rating and deviation on the Lichess puzzle scale |
| `library_attempts` | Finished attempts at library puzzles, with the rating before and after |
| `jobs` | Background jobs; also the queue |

Rows in `move_analyses` and `puzzles` are upserted by `(game_id, ply)`.
Re-analysis updates them in place, so ids stay stable for anything that will
reference them later.

## Testing

- **Unit tests** (`tests/unit`) cover the pure logic with known positions and
  the sample games in `tests/fixtures/pgn/`: win probability, classification,
  phases, openings, clocks, cache rules, puzzle building.
- **HTTP is mocked** with `respx`; no test touches the network.
- **The engine is faked** (`tests/fakes.py`) with scripted evaluations and a
  call log, which is how cache hits and misses are proven. One optional test
  runs real Stockfish and is skipped if the binary is missing.
- **Integration tests** run against a real Postgres test database, migrated
  with Alembic, each test inside a rolled-back transaction. SQLite is not used
  because the design depends on `ON CONFLICT`, `SKIP LOCKED`, and JSONB.

## Designed for later

Not built, but the current design was shaped so these fit without rework:

- **Themes on your own puzzles.** `reports/motifs.py` defines a `MotifTagger`
  protocol and an empty registry. Puzzle generation already calls it and
  stores the result in `puzzles.themes`; the weakness report already groups
  by it. The detectors now exist (`analysis/motifs.py`, used for
  recommendations) but are not registered, because the own-puzzle pages show
  themes before solving, which would give the answer away.
- **Attempts at your own puzzles and spaced repetition.** Library attempts
  are stored (`library_attempts`); a matching table for own-game puzzles
  hangs off stable puzzle ids and per-puzzle ownership, both of which exist.
- **External puzzles.** `puzzles.source` distinguishes `own_game` from future
  imports such as the Lichess puzzle database.
- **Rating-band baselines.** Opponents' moves are already analyzed and phase,
  opening, and time-control metadata are stored per move and game.
- **Authentication.** Every user-scoped route resolves its user through one
  function, `api/deps.py: load_user`. That is the only place auth needs to go.

## Known limitations

- The frontend is checked by scripted browser runs, not by an automated test
  suite; the backend only tests that its files are served.
- Attempts at puzzles from your own games are saved only in the browser
  (Lichess puzzle attempts are saved on the server).
- Recommendations need a large library: with 10,000 puzzles loaded, few
  match a rating window plus a tactic or opening, and picks fall back to
  "at your level". Load 500,000 or more for close matches.
- Playing on needs Stockfish on the machine running the API (not only the
  worker); without it the request fails with a 503 and the page says so.
  Promotions while playing on are always to a queen.
- The puzzle rating's starting point is rough (see the design note); it
  takes about ten puzzles to settle.
- The worker runs one job at a time, so loading the full puzzle database
  (several minutes) delays game analysis queued behind it. Run a second
  worker process if that matters.
- Explanations cover material, forks and mates. They don't yet name pins,
  skewers, discovered attacks (the motif tagger does, for recommendations
  only) or trapped pieces (a trap shows up as "after the
  reply …, material can't be held"). About a third of positional mistakes
  still get only "the engine prefers X": weak squares, bad pieces and pawn
  structure aren't described yet.
- There is no light theme and no board/piece theme choice.
- A position with two different mating moves is rejected as "not unique",
  which loses some legitimate mate puzzles.
- Usernames are verified at import time, not when an account is linked; a typo
  shows up as a failed import job.
- A dropped connection in the middle of a Lichess stream fails the import job
  rather than resuming; re-running the import is safe.
