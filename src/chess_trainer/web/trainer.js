// The puzzle trainer: board, move checking, hints, solution playback. Shared by
// puzzles from your own games and puzzles from the Lichess database; each page
// supplies a `spec` describing the puzzle and what to show around it. Once a
// puzzle is finished, its moves can be stepped through with the arrow keys,
// the buttons under the board, or by clicking a move of the line.
//
// spec = {
//   historyKey, userId,
//   fen,                      // position the puzzle starts from
//   setup: {uci} | null,      // opponent move played before the solver's turn
//   lastMove: {uci, san} | null, // opponent move already on the board at `fen`
//   userColor, solution: [{uci, san, by: "user"|"opponent"}],
//   title, subtitle, back: {href, label}, prevHref, nextHref | onNext(),
//   firstTryText,             // shown when solved cleanly
//   wrongMoveText(uci, step), // optional: {title, text} for a specific wrong move
//   result(),                 // node shown once finished
//   facts(finished),          // [[label, value], ...] for "About this puzzle"
//   finishedLinks(),          // extra buttons once finished
//   onAttempt({solved, firstTry}), // optional: called once per run when it ends
//                             // (finished, or abandoned after a wrong move or
//                             // hint); may return a node (or a promise of one)
//                             // to show under the result
// }

import { Board, checkedKingSquare } from "./board.js";
import { append, clear, formatDate, h, plural, titleCase } from "./dom.js";
import { loadHistory, recordAttempt } from "./history.js";
import { createPlayOn } from "./playon.js";
import { icon } from "./icons.js";
import { button, notice } from "./ui.js";
import { Chess } from "./vendor/chess.js";

const REPLY_DELAY_MS = 450;
const SETUP_DELAY_MS = 600;
const squaresOf = (uci) => [uci.slice(0, 2), uci.slice(2, 4)];

export function historyText(entry) {
  if (!entry) return "First attempt";
  const state = entry.solved ? (entry.firstTry ? "Solved first try" : "Solved") : "Not solved yet";
  return `${state} · ${plural(entry.attempts, "attempt")}, last ${formatDate(entry.lastAt)}`;
}

export function mountTrainer(container, spec) {
  const userSteps = spec.solution.filter((step) => step.by === "user").length;

  const feedback = h("div", { class: "feedback", "aria-live": "polite" });
  const pips = h("div", { class: "pips", "aria-hidden": "true" });
  const lineBox = h("div", { class: "solution-line" });
  const actions = h("div", { class: "puzzle-actions" });
  const result = h("div");
  const factsBox = h("div");
  const board = new Board({ orientation: spec.userColor, interactive: true, onSquare: (square) => onSquare(square) });

  let chess, step, selected, targets, wrongTries, hints, finished, revealed, timers, lastMove, waiting;
  // Every position of this run, for stepping through once finished:
  // [{fen, lastMove, san, by: "start"|"setup"|"user"|"opponent"}], and the one shown.
  let positions, viewing;
  const review = h(
    "div",
    { class: "controls trainer-review", hidden: true },
    button("", { icon: "first", "aria-label": "Start position", title: "Start (Home)", onclick: () => view(0) }),
    button("", { icon: "prev", "aria-label": "Previous move", title: "Previous (←)", onclick: () => view(viewing - 1) }),
    button("", { icon: "next", "aria-label": "Next move", title: "Next (→)", onclick: () => view(viewing + 1) }),
    button("", { icon: "last", "aria-label": "Final position", title: "End (End)", onclick: () => view(positions.length - 1) }),
  );
  const remember = (by, san) => {
    positions.push({ fen: chess.fen(), lastMove, san, by });
    viewing = positions.length - 1;
  };
  // Once finished, the board can be lent out to play the position on.
  const playOn = createPlayOn({
    board,
    exitLabel: "Back to the puzzle",
    onExit: () => {
      setPlaying(false);
      draw();
    },
  });
  const setPlaying = (playing) => {
    [feedback, actions, result].forEach((part) => (part.hidden = playing));
    review.hidden = playing || !finished;
    if (!playing && finished) view(positions.length - 1);
  };
  const keepPlaying = () => {
    setPlaying(true);
    playOn.start(chess.fen(), spec.userColor);
  };

  let run = 0; // counts restarts, so a late onAttempt result is not shown on a new run
  let reported = true; // whether this run's outcome has been passed to onAttempt

  /** Tell the page how this run ended, once. */
  const report = (outcome) => {
    if (reported || !spec.onAttempt) return null;
    reported = true;
    return spec.onAttempt(outcome);
  };
  /** A run left after a wrong move or a hint counts as a failed attempt. */
  const abandon = () => {
    if (wrongTries || hints || revealed) report({ solved: false, firstTry: false });
  };

  const draw = (extra = {}) => {
    board.setPosition(chess.fen());
    board.setMarks({ selected, targets, lastMove, check: checkedKingSquare(chess), ...extra });
  };

  const say = (kind, title, text) => {
    const iconName = { success: "check", error: "close", info: null }[kind];
    clear(feedback).append(
      h(
        "div",
        { class: `feedback-box feedback-${kind}` },
        iconName ? h("span", { class: "feedback-icon" }, icon(iconName, 18)) : h("span", { class: `color-dot ${spec.userColor} large` }),
        h("div", {}, h("strong", {}, title), text ? h("p", {}, text) : null),
      ),
    );
  };

  const renderProgress = () => {
    const found = spec.solution.slice(0, step).filter((s) => s.by === "user").length;
    clear(pips);
    append(pips, Array.from({ length: userSteps }, (_, i) => h("span", { class: `pip${i < found ? " done" : ""}` })));
    clear(lineBox);
    if (finished) {
      // The moves as played (a different mate counts too), each one a step to view.
      positions.forEach((position, i) => {
        if (position.by !== "user" && position.by !== "opponent") return;
        const current = i === viewing ? " current" : "";
        append(lineBox, h("button", { class: `line-move ${position.by}${current}`, type: "button", onclick: () => view(i) }, position.san));
      });
    } else if (step) {
      append(lineBox, spec.solution.slice(0, step).map((s) => h("span", { class: `line-move ${s.by}` }, s.san)));
    }
  };

  /** Show the i-th position of a finished run (clamped). */
  function view(i) {
    if (!finished || !positions.length) return;
    viewing = Math.max(0, Math.min(i, positions.length - 1));
    const shown = positions[viewing];
    const position = new Chess(shown.fen);
    board.setArrows([]);
    board.setPosition(shown.fen);
    board.setMarks({ lastMove: shown.lastMove, check: checkedKingSquare(position) });
    renderProgress();
  }

  let aboutOpen = true; // the reader's choice survives re-renders
  const renderFacts = () => {
    const rows = [...spec.facts(finished), ["Your history", historyText(loadHistory(spec.userId)[spec.historyKey])]];
    const about = h(
      "details",
      { class: "about", open: aboutOpen, ontoggle: () => (aboutOpen = about.open) },
      h("summary", {}, "About this puzzle"),
      h("dl", { class: "facts" }, rows.map(([label, value]) => [h("dt", {}, label), h("dd", {}, value)])),
    );
    clear(factsBox).append(about);
  };

  const goNext = async () => {
    if (spec.nextHref) {
      location.hash = spec.nextHref;
      return;
    }
    try {
      await spec.onNext();
    } catch (error) {
      clear(result).append(notice(error.message || "Couldn't load the next puzzle.", "error"));
    }
  };
  const hasNext = Boolean(spec.nextHref || spec.onNext);

  const renderActions = () => {
    clear(actions);
    if (finished) {
      append(
        actions,
        hasNext ? button("Next puzzle", { variant: "primary", icon: "next", onclick: goNext }) : null,
        button("Try again", { icon: "retry", onclick: reset }),
        chess.isGameOver() ? null : button("Keep playing", { icon: "arrow", title: "Play on from here; your moves are scored like in game analysis", onclick: keepPlaying }),
        spec.finishedLinks ? spec.finishedLinks() : null,
      );
      return;
    }
    append(
      actions,
      button(hints ? "Show the move" : "Hint", { icon: "hint", onclick: hint, disabled: revealed || waiting }),
      button("Show solution", { icon: "eye", onclick: showSolution, disabled: revealed || waiting }),
      button("Restart", { icon: "retry", variant: "ghost", onclick: reset }),
    );
  };

  const yourTurn = () => {
    waiting = false;
    renderActions();
    const played = spec.setup?.san || spec.lastMove?.san;
    const opponent = spec.userColor === "white" ? "Black" : "White";
    const find = userSteps > 1 ? `${userSteps} moves to find in total.` : "One move to find.";
    say("info", played ? `${opponent} just played ${played}` : "Find the best move", played ? `Find the best reply. ${find}` : find);
  };

  function reset() {
    playOn.stop(true);
    setPlaying(false);
    if (run) abandon();
    run += 1;
    reported = false;
    (timers || []).forEach(clearTimeout);
    timers = [];
    chess = new Chess(spec.fen);
    [step, wrongTries, hints, finished, revealed] = [0, 0, 0, false, false];
    [selected, targets, lastMove] = [null, [], spec.lastMove ? squaresOf(spec.lastMove.uci) : []];
    positions = [];
    remember("start", null);
    review.hidden = true;
    waiting = Boolean(spec.setup);
    board.setArrows([]);
    clear(result);
    renderProgress();
    renderActions();
    renderFacts();
    draw();
    if (!spec.setup) return yourTurn();
    // Lichess puzzles start one move early: show the opponent's move first.
    say("info", "Watch your opponent's move", null);
    timers.push(
      setTimeout(() => {
        const uci = spec.setup.uci;
        const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
        lastMove = squaresOf(uci);
        remember("setup", move.san);
        draw();
        yourTurn();
      }, SETUP_DELAY_MS),
    );
  }

  const play = (uci) => {
    const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    const by = spec.solution[step].by;
    step += 1;
    [selected, targets, lastMove] = [null, [], squaresOf(uci)];
    remember(by, move.san);
    board.setArrows([]);
    renderProgress();
    draw();
  };

  const finish = (kind, title, text) => {
    finished = true;
    const clean = !revealed && wrongTries === 0 && hints === 0;
    recordAttempt(spec.userId, spec.historyKey, { solved: !revealed, firstTry: clean });
    say(kind, title, text);
    review.hidden = false;
    renderProgress(); // the line becomes clickable
    clear(result).append(spec.result());
    const thisRun = run;
    Promise.resolve(report({ solved: !revealed, firstTry: clean }))
      .then((node) => {
        if (node && thisRun === run) append(result, node);
      })
      .catch(() => {});
    renderActions();
    renderFacts();
  };

  const afterUserMove = () => {
    if (step >= spec.solution.length) {
      if (revealed) finish("info", "Solution shown", "Play it through again to make it stick.");
      else if (wrongTries || hints) finish("success", "Solved", `${wrongTries ? plural(wrongTries, "wrong try") : "No wrong tries"}${hints ? ", with a hint" : ""}.`);
      else finish("success", "Solved on the first try", spec.firstTryText);
      return;
    }
    if (!revealed) {
      const left = spec.solution.slice(step).filter((s) => s.by === "user").length;
      say("success", `Correct, ${spec.solution[step - 1].san}`, `Keep going: ${plural(left, "more move")} to find.`);
    }
    timers.push(
      setTimeout(() => {
        play(spec.solution[step].uci); // the opponent's reply
        if (revealed) revealNext();
      }, REPLY_DELAY_MS),
    );
  };

  const revealNext = () => {
    timers.push(
      setTimeout(() => {
        play(spec.solution[step].uci);
        afterUserMove();
      }, REPLY_DELAY_MS),
    );
  };

  const tryMove = (from, to) => {
    const expected = spec.solution[step].uci;
    const promotes = chess.get(from)?.type === "p" && (to[1] === "8" || to[1] === "1");
    // Promote to what the solution wants when the squares match, else a queen.
    const promotion = promotes ? (expected.slice(0, 4) === from + to ? expected[4] : "q") : "";
    const uci = from + to + promotion;
    if (uci === expected) {
      play(uci);
      afterUserMove();
      return;
    }
    // A different move that delivers checkmate is just as good.
    const trial = new Chess(chess.fen());
    const mate = trial.move({ from, to, promotion: promotion || undefined });
    if (trial.isCheckmate()) {
      chess = trial;
      [selected, targets, lastMove] = [null, [], [from, to]];
      remember("user", mate.san);
      draw();
      finish("success", "Checkmate", "Not the expected line, but mate is mate.");
      return;
    }
    wrongTries += 1;
    [selected, targets] = [null, []];
    draw({ wrong: to });
    const special = spec.wrongMoveText?.(uci, step);
    say("error", special?.title || "Not the best move", special?.text || "The position is unchanged. Try another move.");
  };

  function onSquare(square) {
    if (finished || revealed || waiting || spec.solution[step]?.by !== "user") return;
    if (selected && targets.includes(square)) {
      tryMove(selected, square);
      return;
    }
    const piece = chess.get(square);
    if (piece && piece.color === chess.turn()) {
      selected = square;
      targets = chess.moves({ square, verbose: true }).map((move) => move.to);
    } else {
      [selected, targets] = [null, []];
    }
    board.setArrows([]);
    draw();
  }

  function hint() {
    if (finished || revealed || waiting) return;
    hints += 1;
    const [from, to] = squaresOf(spec.solution[step].uci);
    [selected, targets] = [null, []];
    if (hints === 1) {
      draw({ hint: from });
      say("info", "Hint", "The highlighted piece is the one to move.");
    } else {
      board.setArrows([{ from, to, kind: "hint" }]);
      draw({ hint: from });
      say("info", "Hint", "Play the move shown by the arrow.");
    }
    renderActions();
  }

  function showSolution() {
    if (finished || revealed || waiting) return;
    revealed = true;
    [selected, targets] = [null, []];
    say("info", "Showing the solution…", null);
    renderActions();
    revealNext();
  }

  const reviewKeys = {
    ArrowLeft: () => view(viewing - 1),
    ArrowRight: () => view(viewing + 1),
    Home: () => view(0),
    End: () => view(positions.length - 1),
  };
  const onKey = (event) => {
    if (event.target.matches("input, select, textarea") || event.metaKey || event.ctrlKey) return;
    // Stepping through works with focus on a button too (say, the arrow just clicked).
    if (finished && !review.hidden && reviewKeys[event.key]) {
      event.preventDefault();
      reviewKeys[event.key]();
      return;
    }
    if (event.target.matches("button, a")) return;
    if (finished && hasNext && (event.key === "Enter" || event.key === "n")) goNext();
  };
  document.addEventListener("keydown", onKey);

  append(
    container,
    h(
      "div",
      { class: "trainer-top" },
      h("a", { class: "back", href: spec.back.href }, spec.back.label),
      h(
        "div",
        { class: "trainer-nav" },
        h("span", { class: "muted small" }, spec.title),
        spec.prevHref ? button("", { icon: "prev", href: spec.prevHref, "aria-label": "Previous puzzle" }) : null,
        hasNext ? button("", { icon: "next", onclick: goNext, "aria-label": "Next puzzle" }) : null,
      ),
    ),
    h(
      "div",
      { class: "trainer" },
      h(
        "div",
        { class: "trainer-board" },
        board.element,
        h("p", { class: "board-caption muted" }, h("span", { class: `color-dot ${spec.userColor}` }), "You play ", h("strong", {}, titleCase(spec.userColor))),
        review,
      ),
      h(
        "div",
        { class: "trainer-side" },
        h("div", { class: "trainer-head" }, h("p", { class: "eyebrow" }, spec.subtitle), h("h1", { class: "display" }, `${titleCase(spec.userColor)} to move`)),
        feedback,
        h("div", { class: "progress-line" }, pips, lineBox),
        actions,
        playOn.element,
        result,
        factsBox,
      ),
    ),
  );
  reset();
  return () => {
    playOn.stop(true);
    abandon();
    timers.forEach(clearTimeout);
    document.removeEventListener("keydown", onKey);
  };
}
