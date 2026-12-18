// The background worker against a fake TreeHub server, which counts the pulls of the queue and the changes of each
// item as the real one (server/internal/api), and a fake GitHub. "Another browser" changes the server directly.
import test, {beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prKey, type PRNode, type PRRef, type QueueQueryResult} from '../app/src/lib/status.ts';
import type {Hub, QueueEntry, RefreshFailure} from '../app/src/lib/storage.ts';

const fixture: {refs: PRRef[]; result: QueueQueryResult} = JSON.parse(
  readFileSync(new URL('./fixtures/queue-apache-ozone.json', import.meta.url), 'utf8')
);
const recorded = new Map<number, PRNode>();
fixture.refs.forEach((ref, index) => {
  const found = fixture.result.data![`pr${index}`];
  if (found && found.pullRequest) recorded.set(ref.number, found.pullRequest);
});

const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const REPO = 'apache/ozone';
const ref = (number: number): PRRef => ({repo: REPO, number});

interface Row {
  repo: string;
  number: number;
  version: number;
  [field: string]: unknown;
}

let storage: Record<string, unknown>;
let rows: Map<string, Row>; // of the server: the queue, and the bookmarks (number 0)
let queueVersion: number;
let checkedAt: string | undefined;
let github: Map<number, PRNode>;
let requests: string[]; // to the server
let reads: number[][]; // from GitHub, by request
let logs: number; // read from GitHub
/** Runs once, just before the server answers the next request matching the pattern. */
let meanwhile: Array<{pattern: RegExp; change: () => void}>;
let logLength: number | undefined; // told by GitHub, if not the real one

const key = (repo: string, number: number) => `${repo.toLowerCase()}#${number}`;
const row = (number: number, repo = REPO) => rows.get(key(repo, number))!;
const change = (number: number, fields: object, repo = REPO) =>
  Object.assign(row(number, repo), fields, {version: row(number, repo).version + 1});
/** What another browser pulled. */
const pulled = (states: Record<number, object>, at = ago(0)) => {
  for (const [number, state] of Object.entries(states)) row(Number(number)).state = JSON.stringify(state);
  queueVersion++;
  checkedAt = at;
};

function answer(method: string, url: URL, body: Record<string, any>): [number, object] {
  const conflict = (current: Row): [number, object] => [
    409,
    {error: 'version_conflict', [current.number ? 'queue_item' : 'bookmark']: current}
  ];
  const version = url.searchParams.get('version');
  const path = url.pathname;
  if (path === '/api/queue') {
    return [200, {items: [...rows.values()].filter((r) => r.number), version: queueVersion, checked_at: checkedAt}];
  }
  if (path === '/api/bookmarks') return [200, {bookmarks: [...rows.values()].filter((r) => !r.number)}];
  if (path === '/api/queue/updates') {
    if ((body.version || 0) !== queueVersion) return [409, {error: 'version_conflict'}];
    for (const {repo, number, state, title} of body.items || []) {
      const current = rows.get(key(repo, number));
      if (current) Object.assign(current, {state, title: title ?? current.title});
    }
    queueVersion++;
    checkedAt = body.checked_at || checkedAt;
    return [200, {version: queueVersion, checked_at: checkedAt}];
  }
  if (path === '/api/bookmarks/details') {
    for (const {repo, details} of body.items) rows.get(key(repo, 0))!.details = details;
    return [200, {ok: true}];
  }
  const [, , kind, owner, name, ...rest] = path.split('/');
  const number = kind === 'queue' ? Number(rest.shift()) : 0;
  const repo = `${owner}/${name}`;
  const current = rows.get(key(repo, number));
  if (method === 'DELETE' && !rest.length) {
    rows.delete(key(repo, number));
    return [200, {ok: true}];
  }
  if (!current) {
    if (method !== 'PUT' || rest.length) return [404, {error: 'not_found'}];
    const added = {repo, number: number || undefined, version: 1, added_at: ago(0), created_at: ago(0), ...body} as Row;
    rows.set(key(repo, number), added);
    return [200, added];
  }
  if (rest[0] === 'seen') return [200, change(number, {last_seen_at: ago(0)}, repo)];
  if (method === 'PUT' && !rest.length) return [200, current];
  if (Number(version) !== current.version) return conflict(current);
  if (rest[0] === 'finished') {
    const fields = method === 'PUT' ? {finished_at: body.as_of, finished_head_oid: body.head_oid} : {finished_at: undefined, finished_head_oid: undefined};
    return [200, change(number, fields, repo)];
  }
  return [200, change(number, body, repo)];
}

function answerGitHub(query: string): object {
  if (query.includes('TreeHubLog')) {
    logs++;
    const since = Date.parse(query.match(/updated:>=([^"\\ ]+)/)![1]);
    const nodes = [...github.values()].filter((pr) => Date.parse(pr.updatedAt) >= since).map(({url, updatedAt}) => ({url, updatedAt}));
    const none = {issueCount: 0, pageInfo: {hasNextPage: false}, nodes: []};
    return {data: {involved: {...none, issueCount: logLength ?? nodes.length, nodes}, reviewed: none, requested: none}};
  }
  if (query.includes('TreeHubRepos')) {
    return {data: {r0: {description: 'Scalable storage', stargazerCount: 9, pushedAt: null, isPrivate: false, isArchived: false,
      primaryLanguage: null, pullRequests: {totalCount: 1}, issues: {totalCount: 2}}}};
  }
  const numbers = Array.from(query.matchAll(/pullRequest\(number: (\d+)\)/g), (m) => Number(m[1]));
  reads.push(numbers);
  return {data: Object.fromEntries(numbers.map((n, i) => [`pr${i}`, {pullRequest: github.get(n) || null}]))};
}

globalThis.fetch = (async (input: string, init: RequestInit) => {
  const url = new URL(input);
  const body = init.body ? JSON.parse(init.body as string) : {};
  if (url.hostname === 'api.github.com') return Response.json(answerGitHub(body.query));
  const request = `${init.method} ${url.pathname}${url.search}`;
  requests.push(request);
  const index = meanwhile.findIndex(({pattern}) => pattern.test(request));
  if (index >= 0) meanwhile.splice(index, 1)[0].change();
  const [status, json] = answer(init.method!, url, body);
  return new Response(JSON.stringify(json), {status});
}) as typeof fetch;

const nothing = async () => undefined;
// As JSON, like Chrome
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
Object.assign(globalThis, {
  chrome: {
    storage: {
      local: {
        get: async (keys: string | string[]) =>
          copy(Object.fromEntries([keys].flat().filter((k) => k in storage).map((k) => [k, storage[k]]))),
        set: async (values: object) => void Object.assign(storage, copy(values)),
        remove: async (keys: string | string[]) => void [keys].flat().forEach((k) => delete storage[k])
      }
    },
    action: {setBadgeText: nothing, setBadgeTextColor: nothing, setBadgeBackgroundColor: nothing, setTitle: nothing}
  }
});
const hub = await import('../app/src/lib/hub.ts');

const shown = () => storage['treehub.hub'] as Hub;
const entry = (number: number) => shown().queue.find((e) => prKey(e) === prKey(ref(number))) as QueueEntry;
/** Lets what a change started in the background end, e.g. reading the pull request. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

/** Puts a pull request of the fixture on GitHub, last updated `days` ago. */
function onGitHub(number: number, days: number, changes: Partial<PRNode> = {}): PRNode {
  const pr = {...recorded.get(number)!, updatedAt: ago(days * DAY), ...changes};
  github.set(number, pr);
  return pr;
}

beforeEach(async () => {
  await settle();
  requests = [];
  reads = [];
  logs = 0;
  meanwhile = [];
  logLength = undefined;
  queueVersion = 0;
  checkedAt = undefined;
  github = new Map();
  rows = new Map();
  storage = {
    'treehub.auth': {
      session: 'x',
      githubToken: 'token',
      account: {login: 'peterxcli', githubId: '1'},
      signedInAt: ago(0)
    }
  };
  for (const number of [11314, 11321, 10183]) {
    onGitHub(number, 1);
    rows.set(key(REPO, number), {repo: REPO, number, version: 1, added_at: ago(5 * DAY)});
  }
  rows.set(key(REPO, 0), {repo: REPO, version: 1, created_at: ago(DAY)} as Row);
});

test('what a browser pulls is saved on the server, for the others', async () => {
  await hub.pull();
  assert.equal(row(11314).title, recorded.get(11314)!.title);
  assert.deepEqual(JSON.parse(row(11314).state as string), entry(11314).state);
  // Not a change of the user
  assert.equal(row(11314).version, 1);
  assert.equal(shown().queueVersion, 1);
  assert.ok(checkedAt);
  assert.equal(shown().checkedAt, checkedAt);

  // Another browser shows it all without asking GitHub
  const before = structuredClone(shown());
  delete storage['treehub.hub'];
  reads = [];
  requests = [];
  await hub.pull({ifOlderThanMs: 60 * 1000});
  assert.deepEqual(shown(), before);
  assert.deepEqual(reads, []);
  assert.deepEqual(requests.sort(), ['GET /api/bookmarks', 'GET /api/queue']);
  // ... except what nobody read yet, which doesn't move the position
  row(11321).state = undefined;
  await hub.pull({ifOlderThanMs: 60 * 1000});
  assert.deepEqual([reads, logs], [[[11321]], 0]);
  assert.ok(entry(11321).state);
  assert.equal(shown().checkedAt, before.checkedAt);
});

test('a pull without changes only moves the position', async () => {
  await hub.pull();
  const {checkedAt: before, queue} = structuredClone(shown());
  await settle();
  const states = [...rows.values()].map((r) => r.state);
  requests = [];
  await hub.pull();
  assert.deepEqual(requests.slice(2), ['POST /api/queue/updates']);
  assert.ok(checkedAt! > before!);
  assert.equal(shown().checkedAt, checkedAt);
  assert.equal(shown().queueVersion, 2);
  assert.deepEqual(shown().queue, queue);
  assert.deepEqual([...rows.values()].map((r) => r.state), states);
});

test('a pull saved by another browser meanwhile wins, and the next one goes on from it', async () => {
  await hub.pull();
  const theirs = {...entry(11321).state!, state: 'merged' as const, updatedAt: ago(0), fetchedAt: ago(0)};
  const at = ago(-1000);
  onGitHub(11314, 0, {title: 'Renamed'});
  meanwhile.push({pattern: /queue\/updates/, change: () => pulled({11321: theirs}, at)});
  requests = [];
  await hub.pull();
  // Refused, then takes over theirs: not made again, and not told as a failure
  assert.deepEqual(requests.filter((r) => r.startsWith('POST')), ['POST /api/queue/updates']);
  assert.equal(requests.filter((r) => r === 'GET /api/queue').length, 2);
  assert.notEqual(row(11314).title, 'Renamed');
  assert.deepEqual(entry(11321).state, theirs);
  assert.equal(shown().checkedAt, at);
  assert.equal(shown().queueVersion, queueVersion);
  assert.equal(storage['treehub.refresh_failure'], undefined);

  // The next pull saves what this one could not
  await hub.pull();
  assert.equal(row(11314).title, 'Renamed');
  assert.equal(entry(11314).title, 'Renamed');
  assert.equal(shown().queueVersion, queueVersion);
});

test('a long pull is saved in parts, and the position moves with the last one', async () => {
  for (let number = 1; number <= 45; number++) {
    github.set(number, {...recorded.get(11314)!, url: `https://github.com/${REPO}/pull/${number}`});
    rows.set(key(REPO, number), {repo: REPO, number, version: 1, added_at: ago(5 * DAY)});
  }
  const positions: Array<string | undefined> = [];
  for (let i = 0; i < 3; i++) meanwhile.push({pattern: /queue\/updates/, change: () => positions.push(checkedAt)});
  await hub.pull();
  assert.deepEqual(positions, [undefined, undefined, undefined]);
  assert.equal(queueVersion, 3);
  assert.equal(shown().queueVersion, 3);
  assert.ok(checkedAt && shown().queue.every((e) => e.state));

  // Another browser comes between two parts: the position stays theirs
  for (let number = 1; number <= 45; number++) row(number).state = undefined;
  const at = ago(-1000);
  meanwhile.push({pattern: /queue\/updates/, change: () => undefined}, {pattern: /queue\/updates/, change: () => pulled({}, at)});
  await hub.pull();
  assert.equal(checkedAt, at);
  assert.equal([...rows.values()].filter((r) => r.number && !r.state).length, 25);
  await hub.pull();
  assert.ok([...rows.values()].every((r) => !r.number || r.state));
});

test('pulls of a browser wait for each other', async () => {
  await Promise.all([hub.pull(), hub.pull({refs: [ref(11314)]}), hub.pull(), hub.pull({ifOlderThanMs: 60 * 1000})]);
  assert.equal(storage['treehub.refresh_failure'], undefined);
  assert.equal(queueVersion, 2); // the one of a pull request had nothing to save
  assert.deepEqual(reads, [[11314, 11321, 10183], [11314], [11314, 11321, 10183]]);
});

test('what was pulled while the user changed an item stays', async () => {
  await hub.pull();
  // A later read is one of a later millisecond
  await settle();
  onGitHub(11314, 0, {title: 'Renamed'});
  const old = structuredClone(row(11314));
  // The server answers with the item as it was before the pull
  const {fetch} = globalThis;
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    if (init.method !== 'PATCH') return fetch(input, init);
    change(11314, {note: 'Mine'});
    await hub.pull();
    return Response.json({...old, note: 'Mine', version: 2});
  }) as typeof fetch;
  await hub.setNote(ref(11314), 'Mine', '');
  globalThis.fetch = fetch;
  assert.equal(entry(11314).note, 'Mine');
  assert.equal(entry(11314).title, 'Renamed');
  assert.deepEqual(entry(11314).state, JSON.parse(row(11314).state as string));
});

test('finishing is made again when another browser changed the pull request meanwhile', async () => {
  await hub.pull();
  const known = entry(11314).state!;
  for (let i = 0; i < 3; i++) meanwhile.push({pattern: /finished/, change: () => change(11314, {note: `Note ${i}`})});
  requests = [];
  await hub.setFinished(ref(11314), true);
  assert.deepEqual(requests, [1, 2, 3, 4].map((v) => `PUT /api/queue/${REPO}/11314/finished?version=${v}`));
  assert.equal(entry(11314).finishedAt, known.fetchedAt);
  assert.equal(entry(11314).note, 'Note 2');
  assert.equal(entry(11314).version, row(11314).version);
});

test('news another browser found while finishing brings it back', async () => {
  await hub.pull();
  await settle();
  const reply = {author: {login: 'taklwu'}, createdAt: new Date(Date.now() + 1000).toISOString(), url: 'https://github.com/x#r'};
  meanwhile.push({
    pattern: /finished/,
    change: () => {
      // As a pull of it does, then a change of the user
      const state = {...entry(11314).state!, updatedAt: reply.createdAt, fetchedAt: reply.createdAt};
      state.statuses = [{key: 'replies', label: 'Replies', tone: 'attention', attention: true, at: reply.createdAt}];
      change(11314, {state: JSON.stringify(state)});
    }
  });
  await hub.setFinished(ref(11314), true);
  assert.equal(row(11314).finished_at, undefined);
  assert.equal(entry(11314).finishedAt, undefined);
});

test('gives up when the pull request keeps changing, and shows it as it is', async () => {
  await hub.sync();
  for (let i = 0; i < 9; i++) meanwhile.push({pattern: /finished/, change: () => change(11314, {})});
  await assert.rejects(hub.setFinished(ref(11314), true), /changed in another browser/);
  await settle();
  assert.equal(requests.filter((r) => r.includes('finished')).length, 6);
  assert.equal(entry(11314).finishedAt, undefined);
  assert.equal(entry(11314).version, row(11314).version);
});

test('a pull request removed in another browser goes away', async () => {
  await hub.sync();
  rows.delete(key(REPO, 11314));
  await assert.rejects(hub.setFinished(ref(11314), true), /Not found/);
  await settle();
  assert.equal(entry(11314), undefined);
});

test('a note written in another browser is not lost', async () => {
  for (const [number, target] of [[11314, ref(11314)], [0, {repo: REPO}]] as const) {
    await hub.sync();
    const note = () => (number ? entry(number).note : shown().bookmarks[0].note);

    // Something else changed: the note is saved anyway
    meanwhile.push({pattern: /^(PATCH|PUT)/, change: () => change(number, {title: 'Renamed'})});
    await hub.setNote(target, 'Mine', '');
    assert.equal(row(number).note, 'Mine');

    // The note did: the user decides
    meanwhile.push({pattern: /^(PATCH|PUT)/, change: () => change(number, {note: 'Theirs'})});
    await assert.rejects(hub.setNote(target, 'Mine again', 'Mine'), /It is now “Theirs”/);
    assert.equal(row(number).note, 'Theirs');
    assert.equal(note(), 'Theirs');
    await hub.setNote(target, 'Mine again');
    assert.equal(row(number).note, 'Mine again');
    assert.equal(note(), 'Mine again');

    // Known here already, since the editor was opened
    await assert.rejects(hub.setNote(target, 'Other', 'Mine'), /It is now “Mine again”/);
    await settle();
  }
});

test('adding what another browser added keeps what is there', async () => {
  await hub.sync();
  onGitHub(11325, 1);
  rows.set(key(REPO, 11325), {repo: REPO, number: 11325, version: 7, added_at: ago(DAY), note: 'Theirs', finished_at: ago(0)});
  await assert.rejects(hub.setQueued(ref(11325), true, {title: 'T', note: 'Mine'}), /It is now “Theirs”/);
  await settle();
  // ... and puts it back to review, as asked
  assert.equal(entry(11325).note, 'Theirs');
  assert.equal(entry(11325).finishedAt, undefined);
  assert.ok(entry(11325).state);
  assert.equal(entry(11325).version, row(11325).version);
});

test('the details of a bookmark are kept on the server too', async () => {
  await hub.sync();
  await hub.refreshRepos();
  assert.equal(shown().bookmarks[0].details!.stars, 9);
  assert.deepEqual(JSON.parse(row(0).details as string), shown().bookmarks[0].details);
  requests = [];
  await hub.refreshRepos();
  assert.deepEqual(requests, []);
});

test('pulls read those to review, and the finished or idle ones only when the log has them', async () => {
  onGitHub(10183, 120); // idle
  await hub.pull();
  assert.deepEqual([reads, logs], [[[11314, 11321, 10183]], 0]); // never read before: all
  await hub.setFinished(ref(11321), true);
  const pull = async () => {
    reads = [];
    logs = 0;
    await hub.pull();
    return [reads, logs];
  };
  assert.deepEqual(await pull(), [[[11314]], 1]);
  // Without a log, also the finished ones, but not the idle ones
  logLength = 1001;
  assert.deepEqual(await pull(), [[[11314, 11321]], 1]);
  logLength = undefined;
  checkedAt = undefined;
  assert.deepEqual(await pull(), [[[11314, 11321]], 0]);
  // Both changed
  onGitHub(11321, 0, {state: 'MERGED'});
  onGitHub(10183, 0);
  assert.deepEqual(await pull(), [[[11314, 11321, 10183]], 1]);
  assert.equal(entry(11321).state!.state, 'merged');
  assert.ok(entry(11321).finishedAt);
});

test('a failure of GitHub is told, and leaves what the server has', async () => {
  await hub.pull();
  const before = checkedAt;
  const {fetch} = globalThis;
  globalThis.fetch = (async (input: string, init: RequestInit) =>
    input.includes('github.com') ? new Response('{"message":"Bad credentials"}', {status: 401}) : fetch(input, init)) as typeof fetch;
  await hub.pull();
  globalThis.fetch = fetch;
  assert.ok((storage['treehub.refresh_failure'] as RefreshFailure).problem);
  assert.equal(checkedAt, before);
  assert.ok(entry(11314).state!.statuses.length);
  await hub.pull();
  assert.equal(storage['treehub.refresh_failure'], undefined);
});
