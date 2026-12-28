#!/usr/bin/env node
// End-to-end check of a running Worker (local `wrangler dev` with DEV_AUTH=true):
//   node scripts/smoke.mjs http://localhost:8787
// Signs in through /auth/dev-login, exercises every API route, deletes the
// test account at the end and exits non-zero on the first failure. Tokens are
// never printed.

const base = (process.argv[2] || "http://localhost:8787").replace(/\/+$/, "");
const EXT = process.env.TREEHUB_EXT_ID || "kamkelclcngghlnfcejjkcckpcnkdaim";
const run = Date.now().toString(36);
const login = `smoke-${run}`; // a fresh user per run keeps the checks exact
const nonce = `smoke_nonce_${run}_${Math.random().toString(36).slice(2, 10)}`;

let step = 0;
function ok(msg) {
  console.log(`ok ${++step} - ${msg}`);
}
function check(cond, msg, detail) {
  if (!cond) {
    const extra = detail === undefined ? "" : `\n  ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
    throw new Error(`${msg}${extra}`);
  }
}

async function call(method, path, { token, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers }, redirect: "manual" };
  if (token) init.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await fetch(base + path, init);
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { res, status: res.status, json, text };
}

async function expectJSON(method, path, status, opts) {
  const r = await call(method, path, opts);
  check(r.status === status, `${method} ${path}: status ${r.status}, want ${status}`, r.text);
  check(r.json !== undefined, `${method} ${path}: body is not JSON`, r.text);
  check(r.res.headers.get("access-control-allow-origin") === "*", `${method} ${path}: missing CORS header`);
  return r.json;
}

// devLogin signs in as handle and returns the session from the redirect's
// fragment (the redirect itself is not followed).
async function devLogin(handle) {
  const q = new URLSearchParams({ ext: EXT, nonce, login: handle });
  const r = await call("GET", `/auth/dev-login?${q}`);
  check(r.status === 302, `dev-login: status ${r.status}, want 302 (is DEV_AUTH=true in .dev.vars?)`, r.text);
  const location = r.res.headers.get("location") || "";
  const prefix = `https://${EXT}.chromiumapp.org/github#`;
  check(location.startsWith(prefix), "dev-login: redirect target", location.split("#")[0]);
  const frag = new URLSearchParams(location.slice(prefix.length));
  const session = frag.get("session");
  check(!frag.has("error"), "dev-login: error in fragment", frag.get("error"));
  check(session && session.split(".").length === 3, "dev-login: no session JWT in fragment");
  check(frag.get("login") === handle, "dev-login: login", frag.get("login"));
  check(frag.get("nonce") === nonce, "dev-login: nonce not echoed");
  check(!frag.has("github_token"), "dev-login: unexpected github_token");
  return session;
}

async function main() {
  console.log(`TreeHub smoke test against ${base} (user ${login})`);

  // Preflight.
  {
    const r = await call("OPTIONS", "/api/bookmarks/octo-org/hello-world", {
      headers: {
        Origin: `chrome-extension://${EXT}`,
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "authorization, content-type",
      },
    });
    check(r.status === 204, `OPTIONS: status ${r.status}, want 204`, r.text);
    const want = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "Authorization, Content-Type",
      "access-control-allow-methods": "GET, PUT, PATCH, POST, DELETE, OPTIONS",
      "access-control-max-age": "86400",
    };
    for (const [k, v] of Object.entries(want)) {
      check(r.res.headers.get(k) === v, `OPTIONS: ${k} = ${r.res.headers.get(k)}, want ${v}`);
    }
    ok("OPTIONS preflight answers 204 with CORS headers");
  }

  // Health.
  {
    const j = await expectJSON("GET", "/api/health", 200);
    check(j.ok === true && j.service === "treehub", "health body", j);
    ok("GET /api/health");
  }

  // 401 without a token.
  {
    const j = await expectJSON("GET", "/api/me", 401);
    check(j.error === "login_required", "error code", j);
    const b = await expectJSON("GET", "/api/bookmarks", 401);
    check(b.error === "login_required", "error code", b);
    const h = await expectJSON("PUT", "/api/history/repos/octo-org/hello-world", 401);
    check(h.error === "login_required", "error code", h);
    const a = await expectJSON("POST", "/api/activity", 401);
    check(a.error === "login_required", "error code", a);
    const g = await expectJSON("PUT", "/api/goals?version=0", 401);
    check(g.error === "login_required", "error code", g);
    const s = await expectJSON("POST", "/api/sprints", 401);
    check(s.error === "login_required", "error code", s);
    ok("401 login_required without a token");
  }

  // OAuth start and a cancelled callback: exercises the signed state without
  // calling GitHub. Needs GITHUB_CLIENT_ID/SECRET (any value); skipped otherwise.
  {
    const q = new URLSearchParams({ ext: EXT, nonce });
    const bad = await expectJSON("GET", `/auth/github/start?ext=${"a".repeat(32)}&nonce=${nonce}`, 400);
    check(bad.error === "invalid_request", "start with an unknown extension", bad);
    const r = await call("GET", `/auth/github/start?${q}`);
    if (r.status === 500 && r.json?.error === "oauth_not_configured") {
      ok("OAuth start rejects unknown extensions; round trip skipped (GITHUB_CLIENT_ID/SECRET not set)");
    } else {
      check(r.status === 302, `start: status ${r.status}, want 302`, r.text);
      const loc = new URL(r.res.headers.get("location"));
      check(loc.origin + loc.pathname === "https://github.com/login/oauth/authorize", "start: authorize URL", loc.origin + loc.pathname);
      check(loc.searchParams.get("scope") === "repo", "start: scope", loc.searchParams.get("scope"));
      check(loc.searchParams.get("redirect_uri") === `${base}/auth/github/callback`, "start: redirect_uri", loc.searchParams.get("redirect_uri"));
      const state = loc.searchParams.get("state") || "";
      const cancelled = await call("GET", `/auth/github/callback?error=access_denied&state=${encodeURIComponent(state)}`);
      const want = `https://${EXT}.chromiumapp.org/github#error=access_denied&nonce=${nonce}`;
      check(cancelled.status === 302 && cancelled.res.headers.get("location") === want, "cancelled callback redirect", cancelled.res.headers.get("location"));
      const tampered = (state[0] === "e" ? "f" : "e") + state.slice(1);
      const t = await expectJSON("GET", `/auth/github/callback?error=access_denied&state=${encodeURIComponent(tampered)}`, 400);
      check(t.error === "invalid_state", "tampered state", t);
      ok("OAuth start -> GitHub authorize URL; cancelled callback -> extension; tampered state -> 400");
    }
  }

  // Dev login: read the redirect, do not follow it.
  const session = await devLogin(login);
  ok(`dev-login redirects to the extension with a session (${session.length} chars, not shown)`);

  // Me.
  {
    const j = await expectJSON("GET", "/api/me", 200, { token: session });
    check(j.user && j.user.login === login && j.user.github_id > 0 && j.user.created_at, "me body", j);
    ok(`GET /api/me -> ${j.user.login} (github_id ${j.user.github_id})`);
  }

  // Bookmarks.
  {
    const repo = "octo-org/Hello.World";
    const b = await expectJSON("PUT", `/api/bookmarks/${repo}`, 200, { token: session });
    check(b.repo === repo && b.created_at, "PUT bookmark body", b);
    const again = await expectJSON("PUT", `/api/bookmarks/${repo}`, 200, { token: session });
    check(again.created_at === b.created_at, "PUT bookmark is idempotent", again);
    let list = await expectJSON("GET", "/api/bookmarks", 200, { token: session });
    check((list.bookmarks || []).length === 1 && list.bookmarks[0].repo === repo, "GET bookmarks", list);
    const del = await expectJSON("DELETE", "/api/bookmarks/OCTO-ORG/hello.world", 200, { token: session });
    check(del.ok === true, "DELETE bookmark", del);
    list = await expectJSON("GET", "/api/bookmarks", 200, { token: session });
    check((list.bookmarks || []).length === 0, "bookmark still listed after DELETE", list);
    const bad = await expectJSON("PUT", "/api/bookmarks/-bad/repo", 400, { token: session });
    check(bad.error === "invalid_repo", "invalid repo", bad);
    ok("bookmarks PUT / GET / DELETE (+ idempotency, case-insensitivity, validation)");
  }

  // Review queue.
  {
    const path = "/api/queue/octo-org/hello-world/42";
    const item = await expectJSON("PUT", path, 200, { token: session, body: { title: "  Smoke test PR  " } });
    check(item.repo === "octo-org/hello-world" && item.number === 42 && item.title === "Smoke test PR" && item.added_at, "PUT queue item", item);
    check(item.last_seen_at === undefined, "new item already seen", item);
    const kept = await expectJSON("PUT", path, 200, { token: session });
    check(kept.title === "Smoke test PR", "PUT of a queued one keeps it as it is", kept);
    let list = await expectJSON("GET", "/api/queue", 200, { token: session });
    check((list.items || []).length === 1 && list.items[0].number === 42, "GET queue", list);
    const seen = await expectJSON("POST", `${path}/seen`, 200, { token: session });
    check(typeof seen.last_seen_at === "string" && !Number.isNaN(Date.parse(seen.last_seen_at)), "seen sets last_seen_at", seen);
    const missing = await expectJSON("POST", "/api/queue/octo-org/hello-world/43/seen", 404, { token: session });
    check(missing.error === "not_found", "seen on a missing item", missing);
    const oid = "7eb73c20241465745ea97afd0f8baa13f7a5a6df";
    const finished = await expectJSON("PUT", `${path}/finished?version=${seen.version}`, 200, { token: session, body: { as_of: "2026-01-02T03:04:05.678Z", head_oid: oid } });
    check(finished.finished_at === "2026-01-02T03:04:05.678Z" && finished.finished_head_oid === oid && finished.title === "Smoke test PR", "finish", finished);
    const badFinish = await expectJSON("PUT", `${path}/finished?version=${finished.version}`, 400, { token: session, body: { as_of: "yesterday" } });
    check(badFinish.error === "invalid_body", "finish with a bad time", badFinish);
    const back = await expectJSON("DELETE", `${path}/finished?version=${finished.version}`, 200, { token: session });
    check(back.finished_at === undefined && back.finished_head_oid === undefined && back.last_seen_at === seen.last_seen_at, "put back to review", back);
    // A change from an older version is refused, with the current item.
    const conflict = await expectJSON("PATCH", `${path}?version=${back.version - 1}`, 409, { token: session, body: { note: "lost" } });
    check(conflict.error === "version_conflict" && conflict.queue_item.version === back.version && !conflict.queue_item.note, "version conflict", conflict);
    const noted = await expectJSON("PATCH", `${path}?version=${back.version}`, 200, { token: session, body: { note: "kept" } });
    check(noted.note === "kept" && noted.version === back.version + 1, "PATCH from the current version", noted);
    // Pulls from GitHub: of those made from the same version at once, one is saved, with all that it read.
    await expectJSON("PUT", "/api/queue/octo-org/hello-world/44", 200, { token: session });
    list = await expectJSON("GET", "/api/queue", 200, { token: session });
    check(!list.version && !list.checked_at, "a queue never pulled", list);
    const state = (browser) => JSON.stringify({ browser, title: 'a "quoted" 標題' });
    const pull = (version, checkedAt, items) =>
      call("POST", "/api/queue/updates", { token: session, body: { version, checked_at: checkedAt, items } });
    const pulls = await Promise.all(
      [0, 1, 2, 3, 4].map((browser) =>
        pull(0, `2026-01-02T03:04:0${browser}.678Z`, [
          { repo: "Octo-Org/hello-world", number: 42, state: state(browser), title: "Renamed" },
          { repo: "octo-org/hello-world", number: 44, state: state(browser) },
          { repo: "octo-org/hello-world", number: 45, state: state(browser) }, // not queued
        ]),
      ),
    );
    check(pulls.map((r) => r.status).sort().join() === "200,409,409,409,409", "pulls at once", pulls.map((r) => r.status));
    check(pulls.every((r) => r.status === 200 || r.json.error === "version_conflict"), "refused pulls", pulls.map((r) => r.json));
    const winner = pulls.findIndex((r) => r.status === 200);
    const at = `2026-01-02T03:04:0${winner}.678Z`;
    check(pulls[winner].json.version === 1 && pulls[winner].json.checked_at === at, "the saved pull", pulls[winner].json);
    list = await expectJSON("GET", "/api/queue", 200, { token: session });
    const saved = list.items.find((q) => q.number === 42);
    check(list.items.length === 2 && list.items.every((q) => q.state === state(winner)), "states of one browser", list);
    check(saved.title === "Renamed" && saved.note === "kept" && saved.version === noted.version, "a pull isn't a change of the user", saved);
    check(list.version === 1 && list.checked_at === at, "progress in GET queue", list);
    // Nothing changed: only the time moves.
    const noop = await pull(1, "2026-02-02T03:04:05.678Z");
    check(noop.status === 200 && noop.json.version === 2 && noop.json.checked_at === "2026-02-02T03:04:05.678Z", "pull without changes", noop.json);
    // An invalid one: nothing is saved.
    const badPull = await pull(2, "2026-03-02T03:04:05.678Z", [{ repo: "octo-org/hello-world", number: 44, state: "{" }]);
    check(badPull.status === 400 && badPull.json.error === "invalid_body", "invalid pull", badPull.json);
    await expectJSON("DELETE", "/api/queue/octo-org/hello-world/44", 200, { token: session });
    const del = await expectJSON("DELETE", path, 200, { token: session });
    check(del.ok === true, "DELETE queue item", del);
    list = await expectJSON("GET", "/api/queue", 200, { token: session });
    check((list.items || []).length === 0, "queue item still listed after DELETE", list);
    const badNumber = await expectJSON("PUT", "/api/queue/octo-org/hello-world/0", 400, { token: session });
    check(badNumber.error === "invalid_number", "invalid number", badNumber);
    ok("queue PUT / GET / seen / finished / updates / DELETE (+ versions, pulls at once, 404, validation)");
  }

  // History. Timestamps come from the Worker's clock, so two quick views may
  // share a millisecond: the order is checked against the listing rule rather
  // than assumed.
  {
    const key = (i) => `${i.kind}:${i.repo}#${i.number ?? 0}`;
    const listedBefore = (a, b) =>
      a.last_viewed_at !== b.last_viewed_at
        ? a.last_viewed_at > b.last_viewed_at
        : a.kind !== b.kind
          ? a.kind > b.kind
          : a.repo.toLowerCase() !== b.repo.toLowerCase()
            ? a.repo.toLowerCase() > b.repo.toLowerCase()
            : (a.number ?? 0) > (b.number ?? 0);
    const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

    const settings = await expectJSON("GET", "/api/history/settings", 200, { token: session });
    check(settings.retention_days === 30 && settings.paused === undefined, "default history settings", settings);
    const repo = await expectJSON("PUT", "/api/history/repos/octo-org/Hello-World", 200, { token: session });
    const first = repo.item;
    check(repo.paused === undefined && first && first.kind === "repo" && first.repo === "octo-org/Hello-World" && first.number === undefined && first.view_count === 1, "record a repository view", repo);
    check(stamp.test(first.first_viewed_at) && first.last_viewed_at === first.first_viewed_at, "history timestamps", first);
    const pull = await expectJSON("PUT", "/api/history/pulls/octo-org/hello-world/42", 200, { token: session, body: { title: "  Smoke test PR  " } });
    check(pull.item && pull.item.kind === "pull" && pull.item.number === 42 && pull.item.title === "Smoke test PR" && pull.item.view_count === 1, "record a pull request view", pull);
    const again = await expectJSON("PUT", "/api/history/repos/OCTO-ORG/hello-world", 200, { token: session });
    check(
      again.item.view_count === 2 && again.item.repo === "OCTO-ORG/hello-world" && again.item.first_viewed_at === first.first_viewed_at && again.item.last_viewed_at >= first.last_viewed_at,
      "record the repository again",
      again,
    );
    const kept = await expectJSON("PUT", "/api/history/pulls/octo-org/hello-world/42", 200, { token: session });
    check(kept.item.view_count === 2 && kept.item.title === "Smoke test PR", "a view without a title keeps it", kept);
    await expectJSON("PUT", "/api/history/pulls/octo-org/hello-world/43", 200, { token: session, body: { title: "Another" } });
    ok("history PUT repos / pulls: record, record again (count, times, spelling, title kept)");

    const all = await expectJSON("GET", "/api/history", 200, { token: session });
    const keys = (all.items || []).map(key);
    check(all.next_cursor === undefined && keys.length === 3, "GET history", all);
    for (const k of ["repo:OCTO-ORG/hello-world#0", "pull:octo-org/hello-world#42", "pull:octo-org/hello-world#43"]) {
      check(keys.includes(k), `history lacks ${k}`, keys);
    }
    check(all.items.every((it, i) => i === 0 || listedBefore(all.items[i - 1], it)), "history order", all.items);
    const paged = [];
    let cursor;
    do {
      const q = new URLSearchParams({ limit: "1" });
      if (cursor) q.set("cursor", cursor);
      const page = await expectJSON("GET", `/api/history?${q}`, 200, { token: session });
      check((page.items || []).length === 1, "page of one", page);
      paged.push(key(page.items[0]));
      cursor = page.next_cursor;
    } while (cursor && paged.length <= keys.length);
    check(paged.join() === keys.join(), "pages of one add up to the list", { paged, keys });
    const pulls = await expectJSON("GET", "/api/history?kind=pull", 200, { token: session });
    check((pulls.items || []).length === 2 && pulls.items.every((i) => i.kind === "pull"), "kind=pull", pulls);
    const repos = await expectJSON("GET", "/api/history?kind=repo&limit=1", 200, { token: session });
    check((repos.items || []).length === 1 && repos.items[0].kind === "repo" && repos.next_cursor === undefined, "kind=repo", repos);
    for (const q of ["limit=0", "limit=101", "kind=issue", "cursor=!!"]) {
      const bad = await expectJSON("GET", `/api/history?${q}`, 400, { token: session });
      check(bad.error === "invalid_request", `GET /api/history?${q}`, bad);
    }
    ok("history GET: last viewed first, keyset pages of one, kind filter, 400 on bad parameters");

    const badSettings = await expectJSON("PUT", "/api/history/settings", 400, { token: session, body: { paused: true } });
    check(badSettings.error === "invalid_body", "settings without retention_days", badSettings);
    const paused = await expectJSON("PUT", "/api/history/settings", 200, { token: session, body: { retention_days: 7, paused: true } });
    check(paused.retention_days === 7 && paused.paused === true, "PUT history settings", paused);
    const stored = await expectJSON("GET", "/api/history/settings", 200, { token: session });
    check(stored.retention_days === 7 && stored.paused === true, "GET history settings", stored);
    const skipped = await expectJSON("PUT", "/api/history/pulls/octo-org/hello-world/44", 200, { token: session });
    check(skipped.paused === true && skipped.item === undefined, "a view while paused", skipped);
    const whilePaused = await expectJSON("GET", "/api/history", 200, { token: session });
    check((whilePaused.items || []).length === 3, "a view was stored while paused", whilePaused);
    const resumed = await expectJSON("PUT", "/api/history/settings", 200, { token: session, body: { retention_days: 30 } });
    check(resumed.retention_days === 30 && resumed.paused === undefined, "resume", resumed);
    ok("history settings: validation, pause (nothing recorded), resume");

    for (let i = 0; i < 2; i++) {
      const del = await expectJSON("DELETE", "/api/history/pulls/octo-org/hello-world/43", 200, { token: session });
      check(del.ok === true, "DELETE history pull request", del);
    }
    const delRepo = await expectJSON("DELETE", "/api/history/repos/octo-org/HELLO-WORLD", 200, { token: session });
    check(delRepo.ok === true, "DELETE history repository", delRepo);
    let list = await expectJSON("GET", "/api/history", 200, { token: session });
    check((list.items || []).map(key).join() === "pull:octo-org/hello-world#42", "history after DELETE", list);
    const cleared = await expectJSON("DELETE", "/api/history", 200, { token: session });
    check(cleared.ok === true, "DELETE /api/history", cleared);
    list = await expectJSON("GET", "/api/history", 200, { token: session });
    check((list.items || []).length === 0, "history after clearing", list);
    const badRepo = await expectJSON("PUT", "/api/history/repos/-bad/repo", 400, { token: session });
    check(badRepo.error === "invalid_repo", "invalid repo", badRepo);
    const badNumber = await expectJSON("DELETE", "/api/history/pulls/octo-org/hello-world/0", 400, { token: session });
    check(badNumber.error === "invalid_number", "invalid number", badNumber);
    ok("history DELETE one (idempotent, case-insensitive) and clear (+ validation)");
  }

  // Activity.
  {
    const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
    const item = (id, minutes, title) => ({ id, at: at(minutes), details: JSON.stringify({ title }) });
    const titles = (page) => (page.items || []).map((it) => JSON.parse(it.details).title).join();
    const save = (items, checkedAt) => expectJSON("POST", "/api/activity", 200, { token: session, body: { items, checked_at: checkedAt } });
    const stamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

    const none = await expectJSON("GET", "/api/activity", 200, { token: session });
    check(titles(none) === "" && none.status && none.status.checked_at === undefined && none.status.paused === undefined, "no activity at first", none);
    const part = await save([item("event:1", 30, "First"), item("asked:RRE_a-b=", 20, "Second")]);
    check(part.checked_at === undefined, "a part of a read doesn't say until when", part);
    const saved = await save([item("event:1", 5, "First, read again"), item("event:3", 10, "Third")], at(1));
    check(stamp.test(saved.checked_at) && saved.from === undefined, "the last part says until when", saved);
    const back = await save([], at(60));
    check(back.checked_at === saved.checked_at, "the position never goes back", back);
    const all = await expectJSON("GET", "/api/activity", 200, { token: session });
    check(titles(all) === "Third,Second,First" && all.status.checked_at === saved.checked_at && all.items.every((it) => stamp.test(it.at)), "the latest first, one of each", all);
    const page = await expectJSON("GET", "/api/activity?limit=2", 200, { token: session });
    const rest = await expectJSON("GET", `/api/activity?limit=2&cursor=${page.next_cursor}`, 200, { token: session });
    check(titles(page) === "Third,Second" && titles(rest) === "First" && rest.next_cursor === undefined, "pages", { page, rest });
    for (const body of [{ items: [{ id: "event 1", at: at(1), details: "{}" }] }, { items: [{ id: "event:1", at: at(1), details: "[]" }] }, { checked_at: "today" }]) {
      const bad = await expectJSON("POST", "/api/activity", 400, { token: session, body });
      check(bad.error === "invalid_body", "invalid activity", bad);
    }
    const badPage = await expectJSON("GET", "/api/activity?limit=301", 400, { token: session });
    check(badPage.error === "invalid_request", "invalid limit", badPage);
    ok("activity POST / GET: one of each, the latest first, pages, the position (+ validation)");

    const paused = await expectJSON("PUT", "/api/activity/status", 200, { token: session, body: { paused: true } });
    check(paused.paused === true && paused.checked_at === saved.checked_at, "pause", paused);
    const ignored = await save([item("event:4", 0, "While paused")], at(0));
    check(ignored.paused === true && ignored.checked_at === saved.checked_at, "nothing is saved while paused", ignored);
    const resumed = await expectJSON("PUT", "/api/activity/status", 200, { token: session, body: {} });
    check(resumed.paused === undefined && stamp.test(resumed.from), "resume", resumed);
    await save([item("event:4", 1, "While paused")]);
    const status = await expectJSON("GET", "/api/activity/status", 200, { token: session });
    check(status.from === resumed.from, "GET status", status);
    const cleared = await expectJSON("DELETE", "/api/activity", 200, { token: session });
    check(stamp.test(cleared.from) && cleared.from >= resumed.from && cleared.checked_at === saved.checked_at, "clear", cleared);
    await save([item("event:1", 30, "First")]);
    const empty = await expectJSON("GET", "/api/activity", 200, { token: session });
    check(titles(empty) === "", "what happened before a pause was lifted, or before clearing, stays out", empty);
    ok("activity status and DELETE: pause, resume, clear for good");
  }

  // Goals.
  {
    const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
    const plan = (title) => JSON.stringify({ title, phases: [] });
    const put = (version, status, body) => expectJSON("PUT", `/api/goals?version=${version}`, status, { token: session, body });
    const read = (found, checkedAt, status = 200) =>
      expectJSON("PUT", "/api/goals/progress", status, { token: session, body: { progress: found, checked_at: checkedAt } });

    const none = await expectJSON("GET", "/api/goals", 200, { token: session });
    check(Object.keys(none).length === 0, "no goals at first", none);
    const early = await read(JSON.stringify({ merged: [] }), at(1));
    check(Object.keys(early).length === 0, "progress without a plan is dropped", early);
    const first = await put(0, 200, { plan: plan("First") });
    check(first.plan === plan("First") && first.version === 1 && first.progress === undefined, "PUT the first plan", first);
    const again = await put(0, 409, { plan: plan("Another first") });
    check(again.error === "version_conflict", "a second first plan", again);
    const second = await put(1, 200, { plan: plan("Second") });
    check(second.plan === plan("Second") && second.version === 2, "PUT a plan from the current version", second);
    const stale = await put(1, 409, { plan: plan("Lost") });
    check(stale.error === "version_conflict", "PUT a plan from an older version", stale);

    const found = await read(JSON.stringify({ merged: [1] }), at(5));
    check(found.progress === JSON.stringify({ merged: [1] }) && found.checked_at && found.version === 2, "PUT progress", found);
    const older = await read(JSON.stringify({ merged: [] }), at(10));
    check(older.progress === found.progress && older.checked_at === found.checked_at, "an older read doesn't replace a later one", older);
    const later = await read(JSON.stringify({ merged: [1, 2] }), at(1));
    check(later.progress === JSON.stringify({ merged: [1, 2] }) && later.checked_at > found.checked_at, "a later read does", later);
    const third = await put(2, 200, { plan: plan("Third") });
    check(third.version === 3 && third.progress === later.progress && third.checked_at === later.checked_at, "a change of the plan keeps the progress", third);

    for (const body of [{}, { plan: "" }, { plan: "[]" }, { plan: "{" }, { plan: JSON.stringify({ text: "x".repeat(33 << 10) }) }]) {
      const bad = await put(3, 400, body);
      check(bad.error === "invalid_body", "invalid plan", bad);
    }
    const badVersion = await expectJSON("PUT", "/api/goals", 400, { token: session, body: { plan: plan("No version") } });
    check(badVersion.error !== undefined, "PUT a plan without a version", badVersion);
    const badRead = await read("[]", at(1), 400);
    check(badRead.error === "invalid_body", "invalid progress", badRead);
    await read(JSON.stringify({ merged: [] }), "yesterday", 400);
    ok("goals GET / PUT / progress (+ versions, reads in order, validation)");

    // The issues of the plan follow Jira like the queue follows GitHub: a pull is saved from the version it started from,
    // with until when each Jira is read from then on: Apache's, and a site of Jira Cloud.
    const state = (status) => JSON.stringify({ status });
    const cloud = "example.atlassian.net/TEAM-12";
    const apache = JSON.stringify({ "": at(9) });
    const both = JSON.stringify({ "": at(5), "example.atlassian.net": at(4) });
    const pull = (version, status, keys, items, read) =>
      expectJSON("POST", "/api/goals/issues", status, { token: session, body: { version, read, keys, items } });
    const issues = async () => {
      const g = await expectJSON("GET", "/api/goals", 200, { token: session });
      return { version: g.issues_version || 0, read: g.issues_read, list: (g.issues || []).map((i) => `${i.key} ${i.state}`).join(", ") };
    };
    const unread = await issues();
    check(unread.version === 0 && unread.list === "" && unread.read === "{}", "no issues at first", unread);
    await pull(0, 200, ["HDDS-1", "RATIS-2"], [{ key: "RATIS-2", state: state("Open") }, { key: "HDDS-1", state: state("Open") }], apache);
    const pulled = await issues();
    check(pulled.version === 1 && pulled.list === `HDDS-1 ${state("Open")}, RATIS-2 ${state("Open")}` && pulled.read === apache, "the first pull of the issues", pulled);
    const twice = await pull(0, 409, ["HDDS-1"], [{ key: "HDDS-1", state: state("Resolved") }], both);
    check(twice.error === "version_conflict" && (await issues()).list === pulled.list, "a pull from an older version", twice);
    await pull(1, 200, ["HDDS-1", cloud], [{ key: "HDDS-1", state: state("Resolved") }, { key: cloud, state: state("To Do") }], both);
    const changed = await issues();
    check(changed.version === 2 && changed.list === `HDDS-1 ${state("Resolved")}, ${cloud} ${state("To Do")}` && changed.read === both, "a pull with a change, a new issue of another Jira and one less", changed);
    await pull(2, 200, ["HDDS-1", cloud], [], apache);
    const moved = await issues();
    check(moved.version === 3 && moved.list === changed.list && moved.read === apache, "a pull without changes says until when Jira is read, as it is", moved);
    const kept = await put(3, 200, { plan: plan("Fourth") });
    check(kept.version === 4 && kept.issues_version === 3 && kept.issues.length === 2, "a change of the plan keeps the issues", kept);
    for (const [keys, items] of [[["hdds-1"], []], [["HDDS-1) OR (key = X-1"], []], [["localhost/TEAM-12"], []], [["HDDS-1"], [{ key: "HDDS-1", state: "[]" }]], [["HDDS-1"], [{ state: "{}" }]]]) {
      const bad = await pull(3, 400, keys, items, apache);
      check(bad.error === "invalid_body", "invalid issues", bad);
    }
    for (const read of [undefined, "yesterday", "[]"]) await pull(3, 400, ["HDDS-1"], [], read);
    ok("goal issues POST (+ versions, changes, removal, each Jira, validation)");

    const del = await expectJSON("DELETE", "/api/goals", 200, { token: session });
    check(del.ok === true, "DELETE goals", del);
    await expectJSON("DELETE", "/api/goals", 200, { token: session });
    const gone = await expectJSON("GET", "/api/goals", 200, { token: session });
    check(Object.keys(gone).length === 0, "goals still there after DELETE", gone);
    const lost = await put(4, 409, { plan: plan("Changed after it was deleted") });
    check(lost.error === "version_conflict", "a change of a deleted plan", lost);
    const late = await expectJSON("POST", "/api/goals/issues", 409, { token: session, body: { version: 3, read: "{}", keys: ["HDDS-1"], items: [] } });
    check(late.error === "version_conflict", "a pull of the issues of a deleted plan", late);
    ok("goals DELETE (idempotent), and no change of a deleted plan, nor of its issues");
  }

  // Sprint plans.
  {
    const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
    const none = await expectJSON("GET", "/api/sprints", 200, { token: session });
    check(Object.keys(none).length === 0, "no sprint plans at first", none);
    const made = await expectJSON("POST", "/api/sprints", 200, { token: session, body: { title: "  Sprint 12  " } });
    check(/^[0-9a-f]{32}$/.test(made.id) && made.title === "Sprint 12" && made.owner === login && made.created_at && made.issues_read === "{}", "POST a sprint plan", made);
    const path = `/api/sprints/${made.id}`;
    const next = await expectJSON("POST", "/api/sprints", 200, { token: session, body: { title: "Sprint 13" } });
    const renamed = await expectJSON("PUT", path, 200, { token: session, body: { title: "Sprint 12, again" } });
    check(renamed.id === made.id && renamed.title === "Sprint 12, again" && renamed.created_at === made.created_at, "PUT another title", renamed);
    const list = await expectJSON("GET", "/api/sprints", 200, { token: session });
    check(list.plans.map((p) => `${p.owner}: ${p.title}`).join() === `${login}: Sprint 13,${login}: Sprint 12, again` && list.plans[0].id === next.id, "GET sprint plans, the newest first", list);
    for (const body of [{}, { title: " " }, { title: "x".repeat(101) }]) {
      const bad = await expectJSON("POST", "/api/sprints", 400, { token: session, body });
      check(bad.error === "invalid_body", "invalid title", bad);
    }
    for (const id of ["0".repeat(32), "sprint-12", made.id.toUpperCase() + "A"]) {
      const missing = await expectJSON("GET", `/api/sprints/${id}`, 404, { token: session });
      check(missing.error === "not_found", "a plan that isn't there", missing);
    }
    ok("sprint plans POST / GET / PUT (+ the newest first, validation, 404)");

    // What the browsers of its user read for a plan, on GitHub and in Jira, like for the goals. Each plan has its own.
    const progress = JSON.stringify({ merged: [1] });
    const found = await expectJSON("PUT", `${path}/progress`, 200, { token: session, body: { progress, checked_at: at(5) } });
    check(found.progress === progress && found.checked_at && found.title === "Sprint 12, again", "PUT progress", found);
    const older = await expectJSON("PUT", `${path}/progress`, 200, { token: session, body: { progress: "{}", checked_at: at(10) } });
    check(older.progress === progress && older.checked_at === found.checked_at, "an older read doesn't replace a later one", older);
    const issue = { key: "example.atlassian.net/TEAM-12", state: JSON.stringify({ status: "To Do" }) };
    const read = JSON.stringify({ "": at(5), "example.atlassian.net": at(4) });
    const pull = (version, status, token = session) =>
      expectJSON("POST", `${path}/issues`, status, { token, body: { version, read, keys: ["HDDS-1", issue.key], items: [issue] } });
    check((await pull(0, 200)).ok === true, "a pull of the issues");
    check((await pull(0, 409)).error === "version_conflict", "a pull from an older version");
    const plan = await expectJSON("GET", path, 200, { token: session });
    check(plan.issues_version === 1 && plan.issues_read === read && JSON.stringify(plan.issues) === JSON.stringify([issue]) && plan.progress === progress, "GET a sprint plan", plan);
    const other = await expectJSON("GET", `/api/sprints/${next.id}`, 200, { token: session });
    check(other.title === "Sprint 13" && other.progress === undefined && other.issues === undefined && other.issues_read === "{}", "nothing was read for the other plan", other);
    ok("sprint plan progress and issues (+ reads in order, versions, each plan its own)");

    // Shared with someone: they read all of the plan and may write its document, but change nothing else of it.
    const friend = `${login}-friend`;
    const guest = await devLogin(friend);
    const unshared = await expectJSON("GET", path, 404, { token: guest });
    check(unshared.error === "not_found", "a plan that isn't shared", unshared);
    const shared = await expectJSON("PUT", `${path}/shares`, 200, { token: session, body: { guests: [friend.toUpperCase(), "octocat"] } });
    check(JSON.stringify(shared.shared_with) === JSON.stringify(["octocat", friend]), "PUT shares", shared);
    const theirs = await expectJSON("GET", path, 200, { token: guest });
    check(theirs.owner === login && theirs.shared_with === undefined && theirs.progress === progress && theirs.issues.length === 1, "a guest reads the plan", theirs);
    const listed = await expectJSON("GET", "/api/sprints", 200, { token: guest });
    check(listed.plans.length === 1 && listed.plans[0].id === made.id, "a guest lists the plan", listed);
    const live = await expectJSON("GET", `${path}/live`, 200, { token: guest });
    check(live.doc === made.id && live.login === friend && live.owner === undefined, "GET live as a guest", live);
    const mine = await expectJSON("GET", `${path}/live`, 200, { token: session });
    check(mine.doc === made.id && mine.login === login && mine.owner === true, "GET live as its user", mine);
    await expectJSON("PUT", path, 404, { token: guest, body: { title: "Theirs" } });
    await expectJSON("PUT", `${path}/shares`, 404, { token: guest, body: { guests: [] } });
    await expectJSON("PUT", `${path}/progress`, 404, { token: guest, body: { progress: "{}", checked_at: at(0) } });
    await pull(1, 409, guest);
    await expectJSON("DELETE", path, 200, { token: guest });
    const still = await expectJSON("GET", path, 200, { token: session });
    check(still.title === "Sprint 12, again" && still.progress === progress && still.issues_version === 1 && still.shared_with.length === 2, "a guest changed the plan", still);
    const alone = await expectJSON("PUT", `${path}/shares`, 200, { token: session, body: { guests: [] } });
    check(alone.shared_with === undefined, "PUT no shares", alone);
    await expectJSON("GET", `${path}/live`, 404, { token: guest });
    await expectJSON("DELETE", "/api/me", 200, { token: guest });
    ok("sprint plan shares and live (+ what a guest reads, and may not change)");

    const del = await expectJSON("DELETE", path, 200, { token: session });
    check(del.ok === true, "DELETE a sprint plan", del);
    await expectJSON("DELETE", path, 200, { token: session });
    await expectJSON("GET", path, 404, { token: session });
    check((await pull(1, 409)).error === "version_conflict", "a pull of the issues of a deleted plan");
    await expectJSON("DELETE", `/api/sprints/${next.id}`, 200, { token: session });
    const gone = await expectJSON("GET", "/api/sprints", 200, { token: session });
    check(Object.keys(gone).length === 0, "sprint plans still there after DELETE", gone);
    ok("sprint plans DELETE (idempotent), and no change of a deleted plan");
  }

  // A rename keeps data and sessions, which needs D1 to run ON UPDATE CASCADE.
  // The dev login id comes from the lowercased handle, so another spelling is
  // the same account renamed (a case-only rename, done through a parked name).
  {
    const repo = "octo-org/rename-check";
    await expectJSON("PUT", `/api/bookmarks/${repo}`, 200, { token: session });
    await expectJSON("PUT", "/api/queue/octo-org/rename-check/7", 200, { token: session, body: { title: "Rename check" } });
    await expectJSON("PUT", "/api/history/pulls/octo-org/rename-check/7", 200, { token: session, body: { title: "Rename check" } });
    await expectJSON("PUT", "/api/goals?version=0", 200, { token: session, body: { plan: "{}" } });
    const issue = { key: "HDDS-7", state: "{}" };
    await expectJSON("POST", "/api/goals/issues", 200, { token: session, body: { version: 0, read: "{}", keys: ["HDDS-7"], items: [issue] } });
    const sprint = await expectJSON("POST", "/api/sprints", 200, { token: session, body: { title: "Rename check" } });
    const renamed = login.toUpperCase();
    await devLogin(renamed);
    const me = await expectJSON("GET", "/api/me", 200, { token: session });
    check(me.user.login === renamed, "old session after rename: login", me.user);
    const list = await expectJSON("GET", "/api/bookmarks", 200, { token: session });
    check((list.bookmarks || []).some((b) => b.repo === repo), "bookmark lost by the rename", list);
    const queue = await expectJSON("GET", "/api/queue", 200, { token: session });
    check((queue.items || []).some((q) => q.number === 7 && q.title === "Rename check"), "queue item lost by the rename", queue);
    const history = await expectJSON("GET", "/api/history", 200, { token: session });
    check((history.items || []).some((h) => h.kind === "pull" && h.number === 7 && h.title === "Rename check"), "history entry lost by the rename", history);
    await expectJSON("DELETE", `/api/bookmarks/${repo}`, 200, { token: session });
    await expectJSON("DELETE", "/api/queue/octo-org/rename-check/7", 200, { token: session });
    await expectJSON("DELETE", "/api/history/pulls/octo-org/rename-check/7", 200, { token: session });
    const goals = await expectJSON("GET", "/api/goals", 200, { token: session });
    check(goals.plan === "{}" && goals.version === 1, "goals lost by the rename", goals);
    check(JSON.stringify(goals.issues) === JSON.stringify([issue]) && goals.issues_version === 1, "issues of the goals lost by the rename", goals);
    await expectJSON("DELETE", "/api/goals", 200, { token: session });
    const sprints = await expectJSON("GET", "/api/sprints", 200, { token: session });
    check((sprints.plans || []).some((p) => p.id === sprint.id && p.owner === renamed), "sprint plan lost by the rename", sprints);
    await expectJSON("DELETE", `/api/sprints/${sprint.id}`, 200, { token: session });
    ok(`rename ${login} -> ${renamed} keeps the session, bookmarks, queue, history, goals and sprint plans`);
  }

  // Sign out everywhere revokes the session.
  {
    const j = await expectJSON("POST", "/api/logout-all", 200, { token: session });
    check(j.ok === true, "logout-all", j);
    const after = await expectJSON("GET", "/api/me", 401, { token: session });
    check(after.error === "login_required", "revoked session still accepted", after);
    ok("POST /api/logout-all revokes the session");
  }

  // Deleting the account removes its data, and its sessions stay dead even
  // after the same user signs up again. This also removes the smoke user.
  {
    const before = await devLogin(login);
    await expectJSON("PUT", "/api/bookmarks/octo-org/delete-check", 200, { token: before });
    await expectJSON("PUT", "/api/queue/octo-org/delete-check/1", 200, { token: before, body: { title: "Delete check" } });
    await expectJSON("PUT", "/api/history/repos/octo-org/delete-check", 200, { token: before });
    await expectJSON("PUT", "/api/history/settings", 200, { token: before, body: { retention_days: 7, paused: true } });
    await expectJSON("POST", "/api/activity", 200, { token: before, body: { items: [{ id: "event:9", at: new Date().toISOString(), details: "{}" }] } });
    await expectJSON("PUT", "/api/activity/status", 200, { token: before, body: { paused: true } });
    await expectJSON("PUT", "/api/goals?version=0", 200, { token: before, body: { plan: "{}" } });
    await expectJSON("POST", "/api/sprints", 200, { token: before, body: { title: "Delete check" } });
    const del = await expectJSON("DELETE", "/api/me", 200, { token: before });
    check(del.ok === true, "DELETE /api/me", del);
    const gone = await expectJSON("GET", "/api/me", 401, { token: before });
    check(gone.error === "login_required", "session of a deleted account still accepted", gone);

    const fresh = await devLogin(login);
    const me = await expectJSON("GET", "/api/me", 200, { token: fresh });
    check(me.user.login === login, "fresh account", me);
    const list = await expectJSON("GET", "/api/bookmarks", 200, { token: fresh });
    check((list.bookmarks || []).length === 0, "fresh account has old bookmarks", list);
    const queue = await expectJSON("GET", "/api/queue", 200, { token: fresh });
    check((queue.items || []).length === 0, "fresh account has old queue items", queue);
    const history = await expectJSON("GET", "/api/history", 200, { token: fresh });
    check((history.items || []).length === 0, "fresh account has old history", history);
    const settings = await expectJSON("GET", "/api/history/settings", 200, { token: fresh });
    check(settings.retention_days === 30 && settings.paused === undefined, "fresh account has old history settings", settings);
    const activity = await expectJSON("GET", "/api/activity", 200, { token: fresh });
    check((activity.items || []).length === 0 && Object.keys(activity.status).length === 0, "fresh account has old activity", activity);
    const goals = await expectJSON("GET", "/api/goals", 200, { token: fresh });
    check(Object.keys(goals).length === 0, "fresh account has old goals", goals);
    const sprints = await expectJSON("GET", "/api/sprints", 200, { token: fresh });
    check(Object.keys(sprints).length === 0, "fresh account has old sprint plans", sprints);
    const still = await expectJSON("GET", "/api/me", 401, { token: before });
    check(still.error === "login_required", "old session revived by signing up again", still);
    await expectJSON("DELETE", "/api/me", 200, { token: fresh });
    ok("DELETE /api/me deletes the account and its data; old sessions stay dead after signing up again");
  }

  console.log(`\nall ${step} checks passed`);
}

main().catch((err) => {
  console.error(`not ok ${step + 1} - ${err.message}`);
  process.exit(1);
});
