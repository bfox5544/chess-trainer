// Thin wrapper around the backend API. Same origin, so paths are absolute.

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      // Lets a save sent while leaving the page (an abandoned puzzle) finish.
      keepalive: method === "POST",
    });
  } catch {
    throw new ApiError("Can't reach the Chess Trainer server. Check that it is still running.", 0);
  }
  if (!response.ok) {
    let detail = "";
    try {
      const data = await response.json();
      if (typeof data.detail === "string") detail = data.detail;
      else if (Array.isArray(data.detail)) detail = data.detail.map((d) => d.msg).join("; ");
    } catch {
      /* non-JSON error body */
    }
    throw new ApiError(friendly(response.status, detail), response.status);
  }
  return response.json();
}

function friendly(status, detail) {
  if (status === 409) return "That account is already linked to a profile.";
  if (status === 404) return "That item no longer exists.";
  if (status === 422) return detail ? `Please check your input: ${detail}.` : "Please check your input.";
  if (status >= 500) return "The server ran into a problem. Please try again in a moment.";
  return detail || "Something went wrong. Please try again.";
}

function query(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null && value !== undefined && value !== "") search.set(key, value);
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

// The API caps one response at PAGE_SIZE rows; this follows offsets until a
// short page so lists like a user's puzzles are never silently cut off.
const PAGE_SIZE = 500;

async function everyPage(pathFor) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await request("GET", pathFor({ limit: PAGE_SIZE, offset }));
    rows.push(...page);
    if (page.length < PAGE_SIZE) return rows;
  }
}

export const api = {
  listUsers: () => request("GET", "/users"),
  createUser: (displayName) => request("POST", "/users", { display_name: displayName }),
  getUser: (userId) => request("GET", `/users/${userId}`),
  linkAccount: (userId, platform, username) =>
    request("POST", `/users/${userId}/accounts`, { platform, username }),
  importGames: (accountId, options) => request("POST", `/accounts/${accountId}/import`, options),
  analyzeAccount: (accountId) => request("POST", `/accounts/${accountId}/analyze`, {}),
  job: (jobId) => request("GET", `/jobs/${jobId}`),
  userGames: (userId, filters = {}) =>
    request("GET", `/users/${userId}/games${query({ limit: 100, ...filters })}`),
  allUserGames: (userId, filters = {}) => everyPage((page) => `/users/${userId}/games${query({ ...filters, ...page })}`),
  gameAnalysis: (gameId) => request("GET", `/games/${gameId}/analysis`),
  opening: (userId, filters) => request("GET", `/users/${userId}/opening${query(filters)}`),
  highlights: (userId, filters = {}) => request("GET", `/users/${userId}/highlights${query(filters)}`),
  repeatedMistakes: (userId, filters = {}) => request("GET", `/users/${userId}/repeated-mistakes${query(filters)}`),
  report: (userId, filters = {}) => request("GET", `/users/${userId}/report${query(filters)}`),
  puzzles: (userId, filters = {}) => everyPage((page) => `/users/${userId}/puzzles${query({ ...filters, ...page })}`),
  puzzle: (puzzleId) => request("GET", `/puzzles/${puzzleId}`),
  librarySummary: () => request("GET", "/library"),
  libraryImport: (limit) => request("POST", "/library/import", { limit }),
  librarySample: (filters = {}) => request("GET", `/library/puzzles${query({ limit: 12, ...filters })}`),
  libraryRandom: (filters = {}) => request("GET", `/library/puzzles/random${query(filters)}`),
  libraryPuzzle: (puzzleId) => request("GET", `/library/puzzles/${encodeURIComponent(puzzleId)}`),
  syncStatus: (userId) => request("GET", `/users/${userId}/sync`),
  scoreMove: (fen, uci) => request("POST", "/analysis/move", { fen, uci }),
  engineReply: (fen) => request("POST", "/analysis/reply", { fen }),
  puzzleRating: (userId) => request("GET", `/users/${userId}/puzzle-rating`),
  training: (userId) => request("GET", `/users/${userId}/training`),
  recommended: (userId, options = {}) => request("GET", `/users/${userId}/recommended-puzzles${query({ limit: 12, ...options })}`),
  libraryAttempt: (userId, attempt) => request("POST", `/users/${userId}/library-attempts`, attempt),
};
