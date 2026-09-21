"""Key moments: the turning points of a game, each with a one-line summary.

Pure: works on the stored move rows of one game, from the user's side
(`user_colors`, the colors their linked accounts played):

- **mistake**: the user's mistake or blunder.
- **missed**: the same, right after the opponent's mistake or blunder: the
  chance they gave was let go.
- **punished**: the opponent's mistake or blunder, answered with a good move.
- **opponent**: the opponent's mistake or blunder that is not already part
  of a missed or punished moment (say, answered with an inaccuracy).
- **great** / **brilliant**: the user's moves marked so by the analysis.

Each is ranked by the winning chances at stake (win-% points: what a mistake
cost or what the opponent's error offered; for a great move, how much worse
the second best was) and the top `max_moments` with at least `min_swing` are
kept, in game order. Brilliant moves always qualify.
"""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from typing import Protocol

from chess_trainer.db.enums import Classification, Color, Highlight

ERRORS = (Classification.MISTAKE, Classification.BLUNDER)
BRILLIANT_SWING = 100.0  # ranks first


@dataclass(frozen=True)
class KeyMomentConfig:
    max_moments: int = 10
    min_swing: float = 10.0  # win-% points


class MoveRow(Protocol):
    """The stored move fields a moment needs (a `MoveAnalysis` row)."""

    ply: int
    move_number: int
    color: Color
    san: str
    best_move_san: str | None
    win_pct_before: float
    win_pct_after: float
    win_pct_loss: float
    classification: Classification
    is_forced: bool
    highlight: Highlight | None
    second_best_san: str | None
    second_best_win_pct: float | None


@dataclass(frozen=True)
class KeyMoment:
    ply: int  # the move the moment is about (the opponent's, for "opponent")
    move_number: int
    color: Color
    san: str
    kind: str  # mistake | missed | punished | opponent | great | brilliant
    title: str
    text: str
    # The user's winning chances before the moment (before the opponent's
    # error, if it started with one) and after it.
    win_pct_before: float
    win_pct_after: float
    swing: float


def pct(value: float) -> str:
    return f"{round(value)}%"


def moment(
    kind: str, move: MoveRow, title: str, text: str, before: float, after: float, swing: float
) -> KeyMoment:
    return KeyMoment(
        ply=move.ply,
        move_number=move.move_number,
        color=move.color,
        san=move.san,
        kind=kind,
        title=title,
        text=text,
        win_pct_before=round(before, 1),
        win_pct_after=round(after, 1),
        swing=round(swing, 1),
    )


def own_moment(move: MoveRow, previous: MoveRow | None) -> KeyMoment | None:
    """A moment on one of the user's moves, if it is one."""
    opponent_erred = previous is not None and previous.classification in ERRORS
    best = move.best_move_san or "another move"
    before, after = move.win_pct_before, move.win_pct_after
    if move.highlight is Highlight.BRILLIANT:
        text = f"{move.san} sacrificed material, and it was the best move."
        return moment("brilliant", move, "Brilliant move", text, before, after, BRILLIANT_SWING)
    if move.highlight is Highlight.GREAT and move.second_best_win_pct is not None:
        second = f", {move.second_best_san}," if move.second_best_san else ""
        text = (
            f"{move.san} was the only good move: the next best{second} would have left "
            f"{pct(move.second_best_win_pct)} instead of {pct(after)}."
        )
        return moment(
            "great", move, "Great move", text, before, after, after - move.second_best_win_pct
        )
    if move.classification in ERRORS and previous is not None and opponent_erred:
        text = (
            f"Your opponent's {previous.san} gave you a chance, but {move.san} let it go "
            f"({pct(before)} to {pct(after)}). {best} kept it."
        )
        return moment("missed", move, "Missed chance", text, before, after, move.win_pct_loss)
    if move.classification in ERRORS:
        title = f"Your {move.classification.value}"
        text = (
            f"{move.san} dropped your winning chances from {pct(before)} to {pct(after)}. "
            f"{best} was better."
        )
        return moment("mistake", move, title, text, before, after, move.win_pct_loss)
    if opponent_erred and previous is not None and move.classification is Classification.GOOD:
        start = 100 - previous.win_pct_before
        text = (
            f"Your opponent's {previous.san} was a {previous.classification.value}, and "
            f"{move.san} made them pay ({pct(start)} to {pct(after)})."
        )
        return moment(
            "punished", move, "You punished it", text, start, after, previous.win_pct_loss
        )
    return None


def opponent_moment(move: MoveRow) -> KeyMoment | None:
    """The opponent's mistake or blunder, seen from the user's side."""
    if move.classification not in ERRORS:
        return None
    before, after = 100 - move.win_pct_before, 100 - move.win_pct_after
    title = f"Your opponent's {move.classification.value}"
    text = f"{move.san} raised your winning chances from {pct(before)} to {pct(after)}."
    return moment("opponent", move, title, text, before, after, move.win_pct_loss)


def find_key_moments(
    moves: Sequence[MoveRow], user_colors: Collection[Color], config: KeyMomentConfig
) -> list[KeyMoment]:
    """The game's turning points from the user's side, in game order. None
    when no linked account played the game."""
    if not user_colors:
        return []
    found: list[KeyMoment] = []
    told: set[int] = set()  # opponent errors already told by the user's reply
    for index, move in enumerate(moves):
        if move.color not in user_colors or move.is_forced:
            continue
        previous = moves[index - 1] if index > 0 else None
        if previous is not None and previous.ply != move.ply - 1:
            previous = None
        own = own_moment(move, previous)
        if own is None:
            continue
        found.append(own)
        if previous is not None and own.kind in ("missed", "punished"):
            told.add(previous.ply)
    for move in moves:
        if move.color in user_colors or move.ply in told or move.is_forced:
            continue
        if (theirs := opponent_moment(move)) is not None:
            found.append(theirs)
    kept = [m for m in found if m.swing >= config.min_swing]
    top = sorted(kept, key=lambda m: (-m.swing, m.ply))[: config.max_moments]
    return sorted(top, key=lambda m: m.ply)
