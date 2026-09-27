// Games: every imported game, with how you did in it. All games are loaded
// once and filtered here; the filters live in the URL so a game opened from
// the list can link back to the same view, and the list's order is shared
// with the game page for its previous/next buttons (see GAME_LIST_KEY).

import { api } from "../api.js";
import { append, clear, formatDate, h, plural, replaceQuery, saveViewState, titleCase, viewState } from "../dom.js";
import { jobs } from "../jobs.js";
import { MOVE_KINDS, button, colorDot, emptyState, opponentOf, pageHeader, platformBadge, resultPill, segmented, select } from "../ui.js";

export const GAME_LIST_KEY = "chessTrainer.gameList";
const PAGE = 50;
const RESULTS = [["", "All"], ["win", "Won"], ["loss", "Lost"], ["draw", "Drawn"]];
const COLORS = [["", "Both colours"], ["white", "White"], ["black", "Black"]];
const TIME_ORDER = ["ultrabullet", "bullet", "blitz", "rapid", "classical", "correspondence", "daily"];

/** Remember the filtered list so the game page can step through it. */
function shareList(rows, hash) {
  try {
    sessionStorage.setItem(GAME_LIST_KEY, JSON.stringify({ hash, ids: rows.map((row) => row.game.id) }));
  } catch {
    /* storage unavailable: the game page just has no previous/next */
  }
}

export async function renderGames(container, context) {
  const user = context.user;
  const q = context.query;
  const filters = {
    q: q.q || "",
    result: RESULTS.some(([v]) => v === q.result) ? q.result : "",
    color: COLORS.some(([v]) => v === q.color) ? q.color : "",
    time: q.time || "",
    account: q.account || "",
  };
  const rows = await api.allUserGames(user.id);

  if (!rows.length) {
    append(
      container,
      pageHeader("Games", "Open a game to step through it and see where the evaluation turned."),
      emptyState({
        iconName: "games",
        title: jobs.active ? "Importing your games…" : "No games here yet",
        text: "Imported games appear here with a move-by-move analysis.",
        action: jobs.active ? null : button("Import games", { variant: "primary", icon: "import", href: "#/import" }),
      }),
    );
    return;
  }

  let shown = viewState("shown", PAGE);
  const list = h("div");
  const count = h("p", { class: "muted small list-count", "aria-live": "polite" });
  const timeClasses = [...new Set(rows.map((row) => row.game.time_class).filter(Boolean))].sort(
    (a, b) => TIME_ORDER.indexOf(a) - TIME_ORDER.indexOf(b),
  );

  const matches = (row) => {
    if (filters.result && row.outcome !== filters.result) return false;
    if (filters.color && row.user_color !== filters.color) return false;
    if (filters.time && row.game.time_class !== filters.time) return false;
    if (filters.account && String(row.account_id) !== filters.account) return false;
    if (filters.q) {
      const needle = filters.q.toLowerCase();
      const haystack = `${opponentOf(row).name} ${row.game.opening_name || ""} ${row.game.eco || ""}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  };

  const render = () => {
    const visible = rows.filter(matches);
    replaceQuery("games", filters);
    shareList(visible, location.hash);
    const filtered = visible.length !== rows.length;
    count.textContent = filtered ? `${visible.length} of ${plural(rows.length, "game")} match` : `${plural(rows.length, "game")}`;
    clear(list);
    if (!visible.length) {
      append(
        list,
        h(
          "div",
          { class: "panel grid-empty" },
          h("p", { class: "muted" }, "No games match these filters. "),
          button("Clear filters", { onclick: reset }),
        ),
      );
      return;
    }
    append(list, gamesTable(visible.slice(0, shown), user.accounts));
    if (visible.length > shown) {
      const more = Math.min(PAGE, visible.length - shown);
      append(
        list,
        h(
          "div",
          { class: "show-more" },
          button(`Show ${more} more`, {
            onclick: () => {
              shown += PAGE;
              saveViewState("shown", shown);
              render();
            },
          }),
          h("span", { class: "muted small" }, `Showing ${shown} of ${visible.length}`),
        ),
      );
    }
  };

  const update = (key, value) => {
    filters[key] = value;
    shown = PAGE;
    saveViewState("shown", shown);
    render();
  };

  const search = h("input", {
    class: "input",
    type: "search",
    placeholder: "Search opponent or opening",
    "aria-label": "Search opponent or opening",
    value: filters.q,
    oninput: () => update("q", search.value.trim()),
  });
  const controls = h("div", { class: "toolbar games-toolbar" });
  const buildControls = () =>
    append(
      clear(controls),
      search,
      segmented(RESULTS, filters.result, (v) => update("result", v), "Result"),
      select(COLORS, filters.color, (v) => update("color", v), "Colour"),
      timeClasses.length > 1
        ? select([["", "All time controls"], ...timeClasses.map((t) => [t, titleCase(t)])], filters.time, (v) => update("time", v), "Time control")
        : null,
      user.accounts.length > 1
        ? select(
            [["", "All accounts"], ...user.accounts.map((a) => [String(a.id), `${a.username} (${a.platform})`])],
            filters.account,
            (v) => update("account", v),
            "Account",
          )
        : null,
    );
  function reset() {
    Object.assign(filters, { q: "", result: "", color: "", time: "", account: "" });
    search.value = "";
    shown = PAGE;
    buildControls();
    render();
  }

  buildControls();
  append(
    container,
    pageHeader(
      "Games",
      "Open a game to step through it and see where the evaluation turned.",
      button("Great and brilliant moves", { icon: "star", href: "#/highlights" }),
      button("Import games", { icon: "import", href: "#/import" }),
    ),
    controls,
    count,
    list,
  );
  render();
}

function gamesTable(rows, accounts) {
  const platformOf = Object.fromEntries(accounts.map((a) => [a.id, a.platform]));
  return h(
    "div",
    { class: "panel table-panel" },
    h(
      "table",
      { class: "table table-rows" },
      h(
        "thead",
        {},
        h(
          "tr",
          {},
          h("th", {}, "Result"),
          h("th", {}, "Opponent"),
          h("th", { class: "hide-sm" }, "Opening"),
          h("th", { class: "hide-md" }, "Played"),
          h("th", { class: "num" }, "Accuracy"),
          h("th", { class: "num" }, "Errors"),
        ),
      ),
      h(
        "tbody",
        {},
        rows.map((row) => {
          const opponent = opponentOf(row);
          const open = () => (location.hash = `#/games/${row.game.id}`);
          return h(
            "tr",
            {
              tabindex: 0,
              onclick: open,
              onkeydown: (event) => event.key === "Enter" && open(),
            },
            h("td", {}, resultPill(row.outcome)),
            h(
              "td",
              {},
              h("div", { class: "cell-main" }, colorDot(row.user_color), h("a", { href: `#/games/${row.game.id}` }, opponent.name), opponent.rating ? h("span", { class: "muted" }, opponent.rating) : null),
              h("div", { class: "muted small show-sm" }, row.game.opening_name || ""),
            ),
            h("td", { class: "hide-sm" }, row.game.opening_name || h("span", { class: "muted" }, "Unknown")),
            h(
              "td",
              { class: "hide-md nowrap" },
              h("div", {}, formatDate(row.game.played_at)),
              h("div", { class: "muted small" }, platformBadge(platformOf[row.account_id]), " ", titleCase(row.game.time_class)),
            ),
            h("td", { class: "num" }, row.stats ? h("strong", {}, `${row.stats.accuracy}%`) : h("span", { class: "muted" }, "Pending")),
            h("td", { class: "num" }, row.stats ? errorCounts(row.stats) : ""),
          );
        }),
      ),
    ),
  );
}

export function errorCounts(stats) {
  const count = (kind, value) =>
    h(
      "span",
      { class: value ? `cls-${kind}` : "muted", title: MOVE_KINDS[kind].label },
      h("span", { "aria-hidden": "true" }, MOVE_KINDS[kind].symbol),
      ` ${value}`,
      h("span", { class: "sr-only" }, ` ${MOVE_KINDS[kind].label}`),
    );
  return h(
    "span",
    { class: "error-counts" },
    count("inaccuracy", stats.inaccuracies),
    count("mistake", stats.mistakes),
    count("blunder", stats.blunders),
  );
}
