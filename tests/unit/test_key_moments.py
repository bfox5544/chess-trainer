from dataclasses import dataclass

from chess_trainer.db.enums import Classification, Color, Highlight
from chess_trainer.reports.key_moments import KeyMoment, KeyMomentConfig, find_key_moments

GOOD, INACCURACY = Classification.GOOD, Classification.INACCURACY
MISTAKE, BLUNDER = Classification.MISTAKE, Classification.BLUNDER
WHITE = {Color.WHITE}


@dataclass
class Row:
    """A stored move with only what key moments read. Win percentages are the mover's."""

    ply: int
    san: str
    classification: Classification = GOOD
    win_pct_before: float = 50.0
    win_pct_after: float = 50.0
    win_pct_loss: float = 0.0
    best_move_san: str | None = None
    highlight: Highlight | None = None
    second_best_san: str | None = None
    second_best_win_pct: float | None = None
    is_forced: bool = False

    @property
    def color(self) -> Color:
        return Color.WHITE if self.ply % 2 == 0 else Color.BLACK

    @property
    def move_number(self) -> int:
        return self.ply // 2 + 1


def moments(
    *rows: Row, colors: set[Color] = WHITE, config: KeyMomentConfig | None = None
) -> list[KeyMoment]:
    return find_key_moments(list(rows), colors, config or KeyMomentConfig())


def test_a_mistake_of_yours() -> None:
    (moment,) = moments(Row(0, "e4"), Row(1, "e5"), Row(2, "Qh5", MISTAKE, 50, 38, 12, "Nf3"))
    assert (moment.kind, moment.title, moment.ply, moment.san) == (
        "mistake",
        "Your mistake",
        2,
        "Qh5",
    )
    assert moment.text == "Qh5 dropped your winning chances from 50% to 38%. Nf3 was better."


def test_an_opponent_error_is_told_once() -> None:
    blunder = Row(1, "f6", BLUNDER, 50, 20, 30)
    # Answered well: you punished it (even by just taking what was hung).
    (punished,) = moments(blunder, Row(2, "Qh5+", GOOD, 80, 80))
    assert (punished.kind, punished.ply, punished.swing) == ("punished", 2, 30)
    assert (punished.win_pct_before, punished.win_pct_after) == (50, 80)
    assert punished.text == "Your opponent's f6 was a blunder, and Qh5+ made them pay (50% to 80%)."
    # Answered with a mistake: a missed chance.
    (missed,) = moments(blunder, Row(2, "d3", MISTAKE, 80, 55, 25, "Qh5+"))
    assert (missed.kind, missed.title) == ("missed", "Missed chance")
    # Answered with an inaccuracy: the opponent's error is its own moment.
    (theirs,) = moments(blunder, Row(2, "d3", INACCURACY, 80, 74, 6))
    assert (theirs.kind, theirs.ply, theirs.title) == ("opponent", 1, "Your opponent's blunder")
    assert theirs.text == "f6 raised your winning chances from 50% to 80%."


def test_great_and_brilliant_moves() -> None:
    great = Row(0, "Kh2", highlight=Highlight.GREAT, second_best_san="Kh1", second_best_win_pct=3.0)
    brilliant = Row(2, "Qxh6", highlight=Highlight.BRILLIANT)
    first, second = moments(great, Row(1, "a6"), brilliant)
    assert (first.kind, first.swing) == ("great", 47)
    assert (
        first.text
        == "Kh2 was the only good move: the next best, Kh1, would have left 3% instead of 50%."
    )
    assert (second.kind, second.title) == ("brilliant", "Brilliant move")


def test_the_biggest_swings_are_kept_in_game_order() -> None:
    rows = [
        Row(0, "a3", MISTAKE, 50, 39, 11),
        Row(2, "b3", BLUNDER, 50, 20, 30),
        Row(4, "c3", MISTAKE, 50, 35, 15),
        Row(6, "d3", MISTAKE, 50, 30, 20),
        Row(8, "h3", BLUNDER, 50, 10, 40, is_forced=True),  # forced: never a moment
        Row(10, "g3", MISTAKE, 50, 41, 9.5),  # too small
    ]
    kept = moments(*rows, config=KeyMomentConfig(max_moments=3, min_swing=10))
    assert [m.san for m in kept] == ["b3", "c3", "d3"]
    assert [m.san for m in moments(*rows)] == ["a3", "b3", "c3", "d3"]


def test_a_game_without_linked_accounts_has_no_moments() -> None:
    assert moments(Row(0, "a3", MISTAKE, 50, 30, 20), colors=set()) == []
