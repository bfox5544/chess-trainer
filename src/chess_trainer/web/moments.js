// Key moments of a game: its turning points (picked by the API,
// reports/key_moments.py) as a list beside the board. Clicking one shows that
// move in the game; the row of the move on the board is marked.

import { h } from "./dom.js";
import { kindBadge, moveKind } from "./ui.js";

const moveLabel = (moment) => `${moment.move_number}${moment.color === "white" ? "." : "..."} ${moment.san}`;

/**
 * moments: the API's key_moments; moves: the game's moves (for each badge).
 * onSelect(ply): show that move. Returns { element, setCurrent(ply) }.
 */
export function createKeyMoments({ moments, moves, onSelect }) {
  const byPly = new Map(moves.map((move) => [move.ply, move]));
  const rows = moments.map((moment) => {
    const move = byPly.get(moment.ply);
    return h(
      "button",
      { class: "moment-row", type: "button", onclick: () => onSelect(moment.ply) },
      kindBadge(move ? moveKind(move) : "good"),
      h(
        "span",
        { class: "moment-body" },
        h("span", { class: "moment-head" }, h("strong", {}, moveLabel(moment)), h("span", { class: "moment-title" }, moment.title)),
        h("span", { class: "moment-text muted small" }, moment.text),
      ),
    );
  });
  const element = h("div", { class: "moment-list" }, rows);
  return {
    element,
    setCurrent(ply) {
      rows.forEach((row, i) => row.classList.toggle("current", moments[i].ply === ply));
    },
  };
}
