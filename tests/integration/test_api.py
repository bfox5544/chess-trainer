"""The HTTP API end to end: real routes and database, fake engine and source."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from chess_trainer.jobs.handlers import JobContext
from chess_trainer.jobs.worker import work_once
from chess_trainer.reports.repeated import build_repeated_mistakes
from chess_trainer.reports.weakness import WeaknessFilters

pytestmark = pytest.mark.integration


@pytest.fixture
def user_id(client: TestClient) -> int:
    return client.post("/users", json={"display_name": "Bob"}).json()["id"]


@pytest.fixture
def account_id(client: TestClient, user_id: int) -> int:
    body = {"platform": "lichess", "username": "BobLearner"}
    return client.post(f"/users/{user_id}/accounts", json=body).json()["id"]


@pytest.fixture
def analyzed(client: TestClient, account_id: int, session: Session, job_context: JobContext) -> int:
    """Import and analyze Bob's games by running the queued jobs. Returns the import job id."""
    job_id = client.post(f"/accounts/{account_id}/import", json={"depth": 12}).json()["job_id"]
    assert work_once(session, job_context)  # import
    assert work_once(session, job_context)  # analysis
    return job_id


def test_health(client: TestClient) -> None:
    assert client.get("/health").json() == {"status": "ok"}


def test_create_user_and_link_accounts(client: TestClient, user_id: int) -> None:
    lichess = client.post(
        f"/users/{user_id}/accounts", json={"platform": "lichess", "username": "BobLearner"}
    )
    chesscom = client.post(
        f"/users/{user_id}/accounts", json={"platform": "chesscom", "username": "BobLearner"}
    )
    assert lichess.status_code == chesscom.status_code == 201
    assert lichess.json()["username"] == "boblearner"

    user = client.get(f"/users/{user_id}").json()
    assert user["display_name"] == "Bob"
    assert [a["platform"] for a in user["accounts"]] == ["lichess", "chesscom"]


def test_linking_an_account_twice_conflicts(
    client: TestClient, user_id: int, account_id: int
) -> None:
    response = client.post(
        f"/users/{user_id}/accounts", json={"platform": "lichess", "username": "boblearner"}
    )
    assert response.status_code == 409


def test_unknown_resources_are_404(client: TestClient) -> None:
    assert client.get("/users/999999").status_code == 404
    assert client.post("/accounts/999999/import", json={}).status_code == 404
    assert client.get("/jobs/999999").status_code == 404
    assert client.get("/games/999999/analysis").status_code == 404
    assert client.get("/puzzles/999999").status_code == 404
    assert client.get("/users/999999/report").status_code == 404


def test_invalid_input_is_rejected(client: TestClient, user_id: int, account_id: int) -> None:
    assert client.post("/users", json={"display_name": ""}).status_code == 422
    bad_platform = {"platform": "chess24", "username": "x"}
    assert client.post(f"/users/{user_id}/accounts", json=bad_platform).status_code == 422
    assert client.post(f"/accounts/{account_id}/import", json={"max_games": 0}).status_code == 422
    bad_class = {"time_classes": ["hyperbullet"]}
    assert client.post(f"/accounts/{account_id}/import", json=bad_class).status_code == 422
    assert client.get(f"/users/{user_id}/puzzles?limit=1000").status_code == 422


def test_puzzles_can_be_listed_past_the_first_hundred(client: TestClient, user_id: int) -> None:
    assert client.get(f"/users/{user_id}/puzzles?limit=500").status_code == 200
    assert client.get(f"/users/{user_id}/puzzles?limit=50&offset=100").status_code == 200


def test_import_is_accepted_as_a_queued_job(client: TestClient, account_id: int) -> None:
    body = {"time_classes": ["blitz", "rapid"], "max_games": 25}
    response = client.post(f"/accounts/{account_id}/import", json=body)
    assert response.status_code == 202

    job = client.get(f"/jobs/{response.json()['job_id']}").json()
    assert (job["kind"], job["status"]) == ("import", "queued")
    assert job["params"]["time_classes"] == ["blitz", "rapid"]
    assert job["params"]["max_games"] == 25
    assert job["children"] == []


def test_an_import_can_ask_for_every_game(client: TestClient, account_id: int) -> None:
    response = client.post(f"/accounts/{account_id}/import", json={"max_games": None})
    job = client.get(f"/jobs/{response.json()['job_id']}").json()
    assert job["params"]["max_games"] is None


def test_job_status_shows_the_import_and_its_analysis(client: TestClient, analyzed: int) -> None:
    job = client.get(f"/jobs/{analyzed}").json()
    assert job["status"] == "succeeded"
    assert job["result"]["stored"] == 1
    (child,) = job["children"]
    assert (child["kind"], child["status"]) == ("analyze", "succeeded")
    assert (child["progress_done"], child["progress_total"]) == (1, 1)
    assert child["result"]["puzzles_created"] == 1


def test_games_and_game_report(client: TestClient, account_id: int, analyzed: int) -> None:
    (game,) = client.get(f"/accounts/{account_id}/games").json()
    assert game["opening_name"] == "Bishop's Opening" and game["analyzed_depth"] == 12

    report = client.get(f"/games/{game['id']}/analysis").json()
    assert report["game"]["id"] == game["id"]
    assert len(report["moves"]) == 7
    assert report["black"]["blunders"] == 1 and report["white"]["blunders"] == 0
    blunder = report["moves"][5]
    assert (blunder["san"], blunder["classification"], blunder["best_move_san"]) == (
        "Nf6",
        "blunder",
        "g6",
    )
    # The account plays Black: its blunder is the game's one key moment.
    (moment,) = report["key_moments"]
    assert (moment["ply"], moment["san"], moment["kind"]) == (5, "Nf6", "mistake")
    assert moment["title"] == "Your blunder"
    assert moment["text"].endswith("g6 was better.")


def test_weakness_report(client: TestClient, user_id: int, analyzed: int) -> None:
    report = client.get(f"/users/{user_id}/report").json()
    assert report["games_analyzed"] == 1
    assert report["overall"]["blunders"] == 1
    assert report["by_phase"][0]["key"] == "opening"
    assert report["by_opening"][0]["key"] == "Bishop's Opening"
    assert report["by_motif"] == {}

    filtered = client.get(f"/users/{user_id}/report?time_class=classical").json()
    assert filtered["games_analyzed"] == 0


def test_puzzles_are_listed_and_fetchable(client: TestClient, user_id: int, analyzed: int) -> None:
    (listed,) = client.get(f"/users/{user_id}/puzzles").json()
    assert listed["played_san"] == "Nf6" and listed["user_color"] == "black"
    assert [step["san"] for step in listed["solution"]] == ["g6"]

    fetched = client.get(f"/puzzles/{listed['id']}").json()
    assert fetched.pop("explanation")
    assert fetched.pop("last_move") == {"uci": "d1h5", "san": "Qh5"}
    assert fetched == listed
    assert client.get(f"/users/{user_id}/puzzles?phase=endgame").json() == []


def test_analyze_endpoint_queues_a_job(client: TestClient, account_id: int) -> None:
    response = client.post(f"/accounts/{account_id}/analyze", json={"depth": 20})
    assert response.status_code == 202
    job = client.get(f"/jobs/{response.json()['job_id']}").json()
    assert (job["kind"], job["params"]["depth"]) == ("analyze", 20)


def test_users_can_be_listed(client: TestClient, user_id: int) -> None:
    users = client.get("/users").json()
    assert [u["id"] for u in users] == [user_id]


def test_frontend_is_served(client: TestClient) -> None:
    root = client.get("/", follow_redirects=False)
    assert root.status_code == 307 and root.headers["location"] == "/app/"
    page = client.get("/app/")
    assert page.status_code == 200 and "Chess Trainer" in page.text
    assets = [
        "app.js", "api.js", "dom.js", "ui.js", "board.js", "charts.js", "jobs.js", "icons.js",
        "history.js", "insights.js", "styles.css", "vendor/chess.js", "pieces/wK.svg",
        "views/dashboard.js", "views/games.js", "views/game.js", "views/puzzles.js",
        "views/puzzle.js", "views/stats.js", "views/import.js", "views/library-puzzle.js",
        "views/library-card.js", "views/recommended.js", "views/opening.js", "views/repeated.js",
        "trainer.js", "playon.js", "sounds.js", "views/highlights.js", "moments.js",
    ]  # fmt: skip
    for asset in assets:
        response = client.get(f"/app/{asset}")
        assert response.status_code == 200, asset
        # Browsers must re-check files so an update is picked up on reload.
        assert response.headers["cache-control"] == "no-cache", asset


def test_user_games_show_color_outcome_and_stats(
    client: TestClient, user_id: int, account_id: int, analyzed: int
) -> None:
    (row,) = client.get(f"/users/{user_id}/games").json()
    assert (row["user_color"], row["outcome"], row["account_id"]) == ("black", "loss", account_id)
    assert row["game"]["opening_name"] == "Bishop's Opening"
    assert (row["stats"]["moves"], row["stats"]["blunders"]) == (3, 1)
    assert 0 < row["stats"]["accuracy"] < 100
    assert client.get(f"/users/{user_id}/games?account_id=999999").json() == []


def test_user_games_before_analysis_have_no_stats(
    client: TestClient, user_id: int, account_id: int, session: Session, job_context: JobContext
) -> None:
    client.post(f"/accounts/{account_id}/import", json={"analyze": False})
    assert work_once(session, job_context)
    (row,) = client.get(f"/users/{user_id}/games").json()
    assert row["stats"] is None and row["game"]["analyzed_depth"] is None


def test_game_report_includes_engine_line_and_accuracy(
    client: TestClient, account_id: int, analyzed: int
) -> None:
    (game,) = client.get(f"/accounts/{account_id}/games").json()
    report = client.get(f"/games/{game['id']}/analysis").json()
    assert report["moves"][5]["best_line"] == ["g7g6"]
    assert report["white"]["accuracy"] > 95
    assert report["black"]["accuracy"] < 80


def test_moves_and_puzzles_carry_explanations(
    client: TestClient, account_id: int, user_id: int, analyzed: int
) -> None:
    (game,) = client.get(f"/accounts/{account_id}/games").json()
    moves = client.get(f"/games/{game['id']}/analysis").json()["moves"]
    nf6, qxf7 = moves[5], moves[6]
    assert [r["code"] for r in nf6["explanation"]] == ["allows_mate"]
    assert nf6["explanation"][0]["text"] == "Allows White a forced mate in 1: 4. Qxf7#"
    assert [r["code"] for r in qxf7["explanation"]] == ["checkmate"]

    (listed,) = client.get(f"/users/{user_id}/puzzles").json()
    puzzle = client.get(f"/puzzles/{listed['id']}").json()
    assert [r["code"] for r in puzzle["explanation"]] == ["allows_mate"]
    # the opponent's move that led to the puzzle position
    assert puzzle["last_move"] == {"uci": moves[4]["uci"], "san": moves[4]["san"]}


def test_opening_explorer(client: TestClient, user_id: int, analyzed: int) -> None:
    explorer = client.get(f"/users/{user_id}/opening", params={"family": "Bishop's Opening"}).json()
    assert explorer["family"] == "Bishop's Opening"
    assert [step["san"] for step in explorer["line"]["steps"]] == ["e4", "e5", "Bc4"]
    assert explorer["line"]["name"] == "Bishop's Opening"
    assert explorer["stats"]["blunders"] == 1
    (game,) = explorer["games"]
    assert game["user_color"] == "black" and game["outcome"] == "loss"
    assert [
        (e["ply"], e["san"], e["best_move_san"], e["classification"]) for e in game["errors"]
    ] == [(5, "Nf6", "g6", "blunder")]

    missing = client.get(f"/users/{user_id}/opening", params={"family": "Sicilian Defense"})
    assert missing.status_code == 404
    filtered = client.get(
        f"/users/{user_id}/opening",
        params={"family": "Bishop's Opening", "time_class": "classical"},
    )
    assert filtered.status_code == 404


def test_repeated_mistakes(
    client: TestClient, user_id: int, analyzed: int, session: Session
) -> None:
    # One game can't repeat anything.
    assert client.get(f"/users/{user_id}/repeated-mistakes").json() == []
    assert client.get(f"/users/{user_id}/repeated-mistakes?min_games=1").status_code == 422

    # With the threshold lowered, the query, path and explanation are filled in.
    (group,) = build_repeated_mistakes(session, user_id, WeaknessFilters(), min_games=1)
    assert (group.played[0].san, group.best_move_san, group.worst) == ("Nf6", "g6", "blunder")
    assert group.best_line and group.best_line[0] == group.best_move_uci
    assert group.path == ["e4", "e5", "Bc4", "Nc6", "Qh5"]
    assert group.families == ["Bishop's Opening"]
    assert group.explanation
    other = build_repeated_mistakes(
        session, user_id, WeaknessFilters(), family="Sicilian Defense", min_games=1
    )
    assert other == []
