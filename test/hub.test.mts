// The background worker against a fake TreeHub server, which counts the pulls of the queue and the changes of each
// item as the real one (server/internal/api), and keeps the activity, the goals and the sprint plans as it does; a
// fake GitHub; and fake Jiras, Apache's and a site of Jira Cloud.
// "Another browser" changes the server directly.
import test, {beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {labelOf, type ActivityEntry, type CommitNode, type GitHubEvent} from '../app/src/lib/activity.ts';
import {ASKED, NO_GOALS, addDays, dayOf, newPlan, signOf, type Goals, type JiraIssue, type Linked, type Plan} from '../app/src/lib/goals.ts';
import type {SprintPlan} from '../app/src/lib/sprints.ts';
import {prKey, type PRNode, type PRRef, type QueueQueryResult} from '../app/src/lib/status.ts';
import type {ActivityStatus, Hub, QueueEntry, RefreshFailure} from '../app/src/lib/storage.ts';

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

// The activity. On GitHub: the pages of the user's events, the commits and the pull request of what they pushed (by
// its head), and the pull requests that ask for their review. On the server: the entries, and how far they go.
let events: GitHubEvent[][];
let pushed: Map<string, {history: CommitNode[]; pull?: object}>;
let asked: object[];
let activity: {items: Map<string, {id: string; at: string; details: string}>; status: {checked_at?: string; from?: string; paused: boolean}};
let eventReads: string[]; // the pages read from GitHub
let detailReads: string[]; // what was read to complete the events: heads, and numbers of pull requests
let askedSince: string[]; // from when the reviews asked were read
let saves: Array<{ids: string[]; until?: string}>; // on the server

// The goals. On the server: the plan, its version, the progress with when it was read, and who the plan is shared
// with. On GitHub: the pull requests that the searches of the progress find, and the state of what the lists of the
// plan link to. The lists themselves are a document that only the dashboard reads: it tells what they link to.
let goals: {plan?: string; version: number; progress?: string; checked_at?: string; shared_with?: string[]};
// The goals of the users who share their plan with this one, on the server, by their logins
let theirs: Map<string, object>;
// The issues of a plan, on the server: their states by key, the version that counts their pulls, and until when each
// Jira was read
interface Issues {
  states: Map<string, string>;
  version: number;
  read: string;
}
const noIssues = (): Issues => ({states: new Map(), version: 0, read: '{}'});
let issues: Issues;
let found: {merged: object[]; reviewed: object[]};
let goalReads: string[]; // from GitHub: 'counts' and 'links'
let linkReads: string[]; // ... and which pull requests and issues the links were read of
// The sprint plans, on the server, by what names them
let sprints: Map<string, {id: string; title: string; owner: string; created_at: string; progress?: string; checked_at?: string; shared_with: string[]; issues: Issues}>;
// Apache's Jira: whether the user allowed this browser to read it, what it was asked (its searches, and of which
// issues what they link to), and what it answers: to a search, and the addresses that each issue links to
let jiraAllowed: boolean;
let jiraReads: string[];
let jiraLinkReads: string[];
let jiraAnswer: () => Response;
let jiraLinks: Map<string, string[]>;
// A site of Jira Cloud: whether the user allowed this browser to read it, whether they are signed in to it, what it
// was asked, its issues by key (those it tells of when asked for what changed are marked), the addresses that each
// links to, and the pull requests of its development panel
const SITE = 'example.atlassian.net';
let cloud: {
  allowed: boolean;
  signedIn: boolean;
  reads: string[];
  issues: Map<string, {id: string; summary: string; status: string; category: string; assignee?: string; changed?: boolean}>;
  links: Map<string, string[]>;
  pulls: Map<string, Array<{url: string; status: string}>>;
};

/** A pull of the issues of a plan, as the server saves it. */
function savePull(of: Issues, body: Record<string, any>): [number, object] {
  if ((body.version || 0) !== of.version) return [409, {error: 'version_conflict'}];
  for (const {key, state} of body.items || []) of.states.set(key, state);
  for (const key of of.states.keys()) if (!(body.keys || []).includes(key)) of.states.delete(key);
  of.version++;
  of.read = body.read;
  return [200, {ok: true}];
}
const toldIssues = (of: Issues) => ({issues: [...of.states].sort().map(([key, state]) => ({key, state})), issues_version: of.version, issues_read: of.read});

function answerGoals(method: string, url: URL, body: Record<string, any>): [number, object] {
  const of = url.searchParams.get('of');
  if (of) return theirs.has(of) ? [200, theirs.get(of)!] : [404, {error: 'not_found'}];
  if (url.pathname === '/api/goals/shares') {
    if (!goals.plan) return [404, {error: 'not_found'}];
    goals.shared_with = body.guests || [];
    return [200, goals];
  }
  if (url.pathname === '/api/goals/issues') return goals.plan ? savePull(issues, body) : [409, {error: 'version_conflict'}];
  if (url.pathname === '/api/goals/progress') {
    if (goals.plan && !(Date.parse(goals.checked_at || '2000-01-01') >= Date.parse(body.checked_at))) {
      Object.assign(goals, {progress: body.progress, checked_at: body.checked_at});
    }
  } else if (method === 'PUT') {
    if (Number(url.searchParams.get('version')) !== goals.version) return [409, {error: 'version_conflict'}];
    Object.assign(goals, {plan: body.plan, version: goals.version + 1});
  } else if (method === 'DELETE') {
    goals = {version: 0};
    issues = noIssues();
    return [200, {ok: true}];
  }
  return [200, {...goals, ...toldIssues(issues), others: [...theirs.keys()]}];
}

function answerSprints(method: string, path: string, body: Record<string, any>): [number, object] {
  const [, , , id, what] = path.split('/');
  const missing: [number, object] = [404, {error: 'not_found'}];
  if (!id) {
    if (method === 'GET') return [200, {plans: [...sprints.values()].reverse().map(({id, title, owner, created_at}) => ({id, title, owner, created_at}))}];
    const made = {id: `${sprints.size + 1}`.padStart(32, '0'), title: body.title, owner: ME, created_at: ago(0), shared_with: [], issues: noIssues()};
    sprints.set(made.id, made);
    return answerSprints('GET', `/api/sprints/${made.id}`, {});
  }
  const plan = sprints.get(id);
  // One of another user is shared with this one, and theirs to change
  if (!plan || (plan.owner !== ME && (method !== 'GET' || !plan.shared_with.includes(ME)))) return what === 'issues' ? [409, {error: 'version_conflict'}] : missing;
  if (what === 'issues') return savePull(plan.issues, body);
  if (what === 'shares') plan.shared_with = body.guests || [];
  else if (what === 'progress') {
    if (!(Date.parse(plan.checked_at || '2000-01-01') >= Date.parse(body.checked_at))) Object.assign(plan, {progress: body.progress, checked_at: body.checked_at});
  } else if (method === 'PUT') plan.title = body.title;
  else if (method === 'DELETE') {
    sprints.delete(id);
    return [200, {ok: true}];
  }
  const {issues: of, shared_with, ...told} = plan;
  return [200, {...told, ...toldIssues(of), shared_with: plan.owner === ME ? shared_with : []}];
}

function answerActivity(method: string, path: string, body: Record<string, any>): [number, object] {
  const {items, status} = activity;
  if (path === '/api/activity/status') {
    if (method === 'PUT') {
      if (status.paused && !body.paused) status.from = ago(0);
      status.paused = !!body.paused;
    }
  } else if (method === 'GET') {
    return [200, {items: [...items.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), status}];
  } else if (method === 'DELETE') {
    items.clear();
    status.from = ago(0);
  } else if (!status.paused) {
    saves.push({ids: (body.items || []).map((item: {id: string}) => item.id), until: body.checked_at});
    for (const item of body.items || []) {
      if (!items.has(item.id) && Date.parse(item.at) >= Date.parse(status.from || '2000-01-01')) items.set(item.id, item);
    }
    status.checked_at = body.checked_at || status.checked_at;
  }
  return [200, status];
}

/** A page of the user's events, with an ETag that changes with the first one. */
function listEvents(url: URL, init: RequestInit): Response {
  const page = url.searchParams.get('page')!;
  const etag = `"${events[0].map(({id}) => id).join()}"`;
  if (new Headers(init.headers).get('If-None-Match') === etag) {
    eventReads.push(`${page} unchanged`);
    return new Response(null, {status: 304});
  }
  eventReads.push(page);
  return Response.json(events[Number(page) - 1] || [], {headers: {etag}});
}

function answerDetails(query: string): object {
  const fields = query.split(/\n {2}(?=d\d+: )/).slice(1);
  return {
    data: Object.fromEntries(
      fields.map((field, index) => {
        const number = field.match(/pullRequest\(number: (\d+)\)/);
        const head = number ? '' : field.match(/expression: "([^"]+)"/)![1];
        detailReads.push(number ? `#${number[1]}` : head);
        if (number) return [`d${index}`, {pullRequest: {title: `Title of ${number[1]}`}}];
        const commits = pushed.get(head);
        const object = commits && {associatedPullRequests: {nodes: commits.pull ? [commits.pull] : []}, history: {nodes: commits.history}};
        return [`d${index}`, object ? {object} : null];
      })
    )
  };
}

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
  if (path.startsWith('/api/activity')) return answerActivity(method, path, body);
  if (path.startsWith('/api/goals')) return answerGoals(method, url, body);
  if (path.startsWith('/api/sprints')) return answerSprints(method, path, body);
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
  if (query.includes('TreeHubAsked')) {
    askedSince.push(query.match(/updated:>=([^"\\ ]+)/)![1]);
    const none = {pageInfo: {hasNextPage: false}, nodes: []};
    return {data: {requested: {...none, nodes: asked}, reviewed: none}};
  }
  if (query.includes('TreeHubActivity')) return answerDetails(query);
  if (query.includes('TreeHubGoals')) {
    goalReads.push('counts');
    const page = (nodes: object[]) => ({pageInfo: {hasNextPage: false}, nodes});
    return {data: {merged: page(found.merged), reviewed: page(found.reviewed)}};
  }
  if (query.includes('TreeHubLinks')) {
    goalReads.push('links');
    // Each is an open draft, but for one that was merged, and one that GitHub doesn't know
    const asked = Array.from(query.matchAll(/(l\d+): repository\(owner: "(.+?)", name: "(.+?)"\) \{ issueOrPullRequest\(number: (\d+)\)/g));
    return {
      data: Object.fromEntries(
        asked.map(([, name, owner, repo, number]) => {
          linkReads.push(`${owner}/${repo}#${number}`);
          const state = number === '2' ? {state: 'MERGED', isDraft: false} : {state: 'OPEN', isDraft: true};
          return [name, number === '404' ? null : {issueOrPullRequest: {__typename: 'PullRequest', title: number === '608' ? 'A design' : `Title of ${number}`, ...state}}];
        })
      )
    };
  }
  if (query.includes('TreeHubRepos')) {
    return {data: {r0: {description: 'Scalable storage', stargazerCount: 9, pushedAt: null, isPrivate: false, isArchived: false,
      primaryLanguage: null, pullRequests: {totalCount: 1}, issues: {totalCount: 2}}}};
  }
  const numbers = Array.from(query.matchAll(/pullRequest\(number: (\d+)\)/g), (m) => Number(m[1]));
  reads.push(numbers);
  return {data: Object.fromEntries(numbers.map((n, i) => [`pr${i}`, {pullRequest: github.get(n) || null}]))};
}

/** What the site of Jira Cloud answers: only to the user who is signed in to it, by their cookies there. */
function answerCloud(url: URL, init: RequestInit): Response {
  const path = url.pathname.replace(/^\/rest\//, '');
  const asked = [...url.searchParams].flatMap(([name, value]) => (name === 'fields' || name === 'maxResults' ? [] : [`${name}=${value}`]));
  cloud.reads.push([path, ...asked].join(' '));
  if (init.method && init.method !== 'GET') throw new Error(`Jira is only read: ${init.method} ${url}`);
  if (init.credentials !== 'include' || !cloud.signedIn) return Response.json({message: 'Not signed in'}, {status: 401});
  const told = (key: string) => {
    const {id, summary, status, category, assignee} = cloud.issues.get(key)!;
    return {id, key, fields: {summary, status: {name: status, statusCategory: {key: category}}, resolution: null, assignee: assignee ? {accountId: '7', displayName: assignee} : null}};
  };
  if (path === 'api/3/myself') return Response.json({accountId: '1'});
  if (path === 'api/3/search/jql') {
    const keys = /^key in \((.*)\) AND updated >= -\d+m$/.exec(url.searchParams.get('jql')!)![1].split(',');
    // It refuses to search for an issue it doesn't know
    if (keys.some((key) => !cloud.issues.has(key))) return Response.json({errorMessages: ['No such issue']}, {status: 400});
    return Response.json({issues: keys.filter((key) => cloud.issues.get(key)!.changed).map(told), isLast: true});
  }
  const [, key, links] = /^api\/[23]\/issue\/([^/]+)(\/remotelink)?$/.exec(path) || [];
  if (key && !cloud.issues.has(key)) return Response.json({errorMessages: ['Issue does not exist or you do not have permission to see it.']}, {status: 404});
  if (links) return Response.json((cloud.links.get(key) || []).map((address) => ({object: {url: address, title: 'A link'}})));
  if (key) return Response.json(told(key));
  const pulls = cloud.pulls.get(url.searchParams.get('issueId')!) || [];
  if (path === 'dev-status/latest/issue/summary') {
    return Response.json({summary: {pullrequest: {overall: {count: pulls.length}, byInstanceType: pulls.length ? {githube: {count: pulls.length, name: 'GitHub Enterprise'}} : {}}}});
  }
  if (path === 'dev-status/latest/issue/detail') return Response.json({detail: [{pullRequests: pulls}]});
  return new Response('Not found', {status: 404});
}

globalThis.fetch = (async (input: string, init: RequestInit) => {
  const url = new URL(input);
  const body = init.body ? JSON.parse(init.body as string) : {};
  if (url.hostname === 'api.github.com') {
    return url.pathname === '/graphql' ? Response.json(answerGitHub(body.query)) : listEvents(url, init);
  }
  if (url.hostname === 'issues.apache.org') {
    const linked = /^\/jira\/rest\/api\/2\/issue\/([^/]+)\/remotelink$/.exec(url.pathname);
    if (!linked) {
      jiraReads.push(`${url.pathname} ${url.searchParams.get('jql')} ${init.credentials}`);
      return jiraAnswer();
    }
    jiraLinkReads.push(`${linked[1]} ${init.credentials}`);
    return Response.json((jiraLinks.get(linked[1]) || []).map((address) => ({object: {url: address, title: 'A link'}})));
  }
  if (url.hostname === SITE) return answerCloud(url, init);
  const request = `${init.method} ${url.pathname}${url.search}`;
  // Those of the queue and the bookmarks
  if (!/^\/api\/(activity|goals|sprints)/.test(url.pathname)) requests.push(request);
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
    action: {setBadgeText: nothing, setBadgeTextColor: nothing, setBadgeBackgroundColor: nothing, setTitle: nothing},
    permissions: {
      contains: async ({origins}: {origins: string[]}) =>
        (jiraAllowed && origins.join() === 'https://issues.apache.org/*') || (cloud.allowed && origins.join() === `https://${SITE}/*`)
    }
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
  events = [[]];
  pushed = new Map();
  asked = [];
  activity = {items: new Map(), status: {paused: false}};
  eventReads = [];
  detailReads = [];
  askedSince = [];
  saves = [];
  goals = {version: 0};
  theirs = new Map();
  issues = noIssues();
  found = {merged: [], reviewed: []};
  goalReads = [];
  linkReads = [];
  sprints = new Map();
  jiraAllowed = false;
  jiraReads = [];
  jiraLinkReads = [];
  jiraAnswer = () => Response.json({issues: []});
  jiraLinks = new Map();
  cloud = {allowed: false, signedIn: true, reads: [], issues: new Map(), links: new Map(), pulls: new Map()};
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

// ---------- Activity ----------

const MINUTE = 60 * 1000;
const ME = 'peterxcli';
const FORK = 'peterxcli/ozone';
let lastEvent = 0;
/** Something the user did on GitHub, some time ago. */
const did = (type: string, msAgo: number, payload: object, repo = REPO): GitHubEvent =>
  ({id: String(++lastEvent), type, created_at: ago(msAgo), repo: {name: repo}, payload});
const pushOf = (msAgo: number, branch: string, before: string, head: string) =>
  did('PushEvent', msAgo, {ref: `refs/heads/${branch}`, before, head}, FORK);
const approval = (msAgo: number, number: number) =>
  did('PullRequestReviewEvent', msAgo, {action: 'created', review: {id: msAgo, state: 'approved', html_url: 'review'}, pull_request: {number}});
const by = (login: string, oid: string): CommitNode =>
  ({oid, messageHeadline: `Commit ${oid}`, committedDate: ago(DAY), author: {user: {login}}, committer: {user: {login}}});
const askedBy = (login: string, msAgo: number, number: number) => ({
  number,
  title: 'Asked',
  url: `https://github.com/${REPO}/pull/${number}`,
  repository: {nameWithOwner: REPO},
  timelineItems: {nodes: [{id: `RRE_${number}`, createdAt: ago(msAgo), actor: {login}, requestedReviewer: {login: ME}}]}
});
/** Stars, which the activity leaves out. */
const stars = (count: number) => Array.from({length: count}, () => did('WatchEvent', 2 * DAY, {action: 'started'}));

/** The activity as the dashboard lists it, the latest first. */
async function listed(): Promise<string[]> {
  const {entries} = await hub.listActivity({});
  return entries.map((e: ActivityEntry) => `${e.repo}${e.number ? `#${e.number}` : ''} ${e.title ? `${e.title}: ` : ''}${labelOf(e)}`);
}
const forgetReads = () => {
  eventReads = [];
  detailReads = [];
  askedSince = [];
  saves = [];
};

test('the activity is read on GitHub along with the queue, and saved for all browsers', async () => {
  events = [[
    approval(5 * MINUTE, 11321),
    pushOf(10 * MINUTE, 'fix', 'c1', 'c3'),
    // The fork brought up to date: the commits of others
    pushOf(20 * MINUTE, 'master', 'm1', 'm2'),
    did('PullRequestEvent', 30 * MINUTE, {action: 'labeled', number: 11314, pull_request: {number: 11314}}),
    ...stars(40)
  ]];
  pushed.set('c3', {
    history: [by(ME, 'c3'), by(ME, 'c2'), by(ME, 'c1')],
    pull: {number: 11314, title: 'Fix it', headRefName: 'fix', repository: {nameWithOwner: REPO}}
  });
  pushed.set('m2', {history: [by('hubot', 'm2'), by('hubot', 'm1')]});
  asked = [askedBy('hubot', 15 * MINUTE, 10183), askedBy('hubot', 40 * DAY, 11325)];

  await hub.pull();
  assert.deepEqual(await listed(), [
    'apache/ozone#11321 Title of 11321: Approved',
    'apache/ozone#11314 Fix it: Pushed 2 commits',
    'apache/ozone#10183 Asked: hubot asked for your review'
  ]);
  // All that GitHub tells: the events until a page without any, and the reviews asked in the last 30 days
  assert.deepEqual(eventReads, ['1', '2']);
  assert.deepEqual(detailReads.sort(), ['#11321', 'c3', 'm2']);
  assert.ok(Math.abs(Date.parse(askedSince[0]) - (Date.now() - 30 * DAY)) < MINUTE);
  // The oldest first, and until when with them
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].ids.map((id) => id.split(':')[0]), ['asked', 'event', 'event']);
  const until = activity.status.checked_at;
  assert.ok(until && until === saves[0].until);
  // The queue was pulled as ever
  assert.equal(shown().queueVersion, 1);

  // Nothing new on GitHub: only how far it goes is saved
  forgetReads();
  await hub.pull();
  assert.deepEqual([eventReads, detailReads, saves.map(({ids}) => ids)], [['1 unchanged'], [], [[]]]);
  assert.ok(Date.parse(activity.status.checked_at!) > Date.parse(until!));
  // GitHub's search may find a change late
  assert.equal(Date.parse(askedSince[0]), Math.floor((Date.parse(until!) - 10 * MINUTE) / 1000) * 1000);

  // Something new: only that is read, and no page after one that ends with what was read already
  events[0].unshift(did('IssueCommentEvent', 0, {action: 'created', issue: {number: 11314, title: 'Fix it', pull_request: {}}, comment: {html_url: 'comment'}}));
  events.push([approval(3 * DAY, 11325)]);
  forgetReads();
  await hub.pull();
  assert.deepEqual([eventReads, detailReads, saves.map(({ids}) => ids.length)], [['1'], [], [1]]);
  assert.equal((await listed())[0], 'apache/ozone#11314 Fix it: Commented');

  // Another browser reads all the events again, and the server keeps one of each
  delete storage['treehub.activity_seen'];
  forgetReads();
  await hub.pull();
  assert.deepEqual([eventReads, saves.map(({ids}) => ids.length)], [['1', '2', '3'], [4]]);
  assert.deepEqual(await listed(), [
    'apache/ozone#11314 Fix it: Commented',
    'apache/ozone#11321 Title of 11321: Approved',
    'apache/ozone#11314 Fix it: Pushed 2 commits',
    'apache/ozone#10183 Asked: hubot asked for your review',
    'apache/ozone#11325 Title of 11325: Approved'
  ]);

  // Pulls of a few pull requests, or soon after another, leave it alone
  forgetReads();
  await hub.pull({refs: [ref(11314)]});
  await hub.pull({ifOlderThanMs: 60 * 1000});
  assert.deepEqual([eventReads, saves], [[], []]);
});

test('the dashboard refreshes the activity, pauses it and clears it', async () => {
  events = [[approval(5 * MINUTE, 11321)]];
  const first: ActivityStatus = await hub.refreshActivity();
  assert.equal(first.checkedAt, activity.status.checked_at);
  assert.deepEqual(await listed(), ['apache/ozone#11321 Title of 11321: Approved']);
  // The queue isn't pulled for it
  assert.equal(storage['treehub.hub'], undefined);
  // Just read
  forgetReads();
  assert.deepEqual(await hub.refreshActivity(60 * 1000), first);
  assert.deepEqual(eventReads, []);

  // Paused: GitHub isn't read
  assert.equal((await hub.setActivityPaused(true)).paused, true);
  events[0].unshift(approval(0, 11314));
  await settle();
  await hub.pull();
  assert.equal((await hub.refreshActivity()).paused, true);
  assert.deepEqual([eventReads, saves], [[], []]);
  // Resumed: what happened meanwhile stays out, without reading more about it
  const resumed: ActivityStatus = await hub.setActivityPaused(false);
  assert.ok(resumed.from);
  await settle();
  events[0].unshift(approval(0, 10183));
  await hub.refreshActivity();
  assert.deepEqual([eventReads, detailReads], [['1', '2'], ['#10183']]);
  assert.deepEqual(await listed(), ['apache/ozone#10183 Title of 10183: Approved', 'apache/ozone#11321 Title of 11321: Approved']);

  // Cleared: GitHub still tells it all, to any browser, and it doesn't come back
  await settle();
  await hub.clearActivity();
  delete storage['treehub.activity_seen'];
  forgetReads();
  await hub.refreshActivity();
  assert.deepEqual([eventReads, detailReads, await listed()], [['1', '2'], [], []]);
});

test('the queue and the activity do not wait for each other to work', async () => {
  events = [[approval(5 * MINUTE, 11321)]];
  const {fetch} = globalThis;
  const failing = (pattern: RegExp, method = 'GET') => {
    globalThis.fetch = (async (input: string, init: RequestInit) =>
      pattern.test(input) && (init.method || 'GET') === method
        ? new Response('{"message":"Server Error"}', {status: 500})
        : fetch(input, init)) as typeof fetch;
  };
  // GitHub fails to list the events
  failing(/\/events/);
  await hub.pull();
  assert.equal(storage['treehub.refresh_failure'], undefined);
  assert.equal(shown().queueVersion, 1);
  assert.equal(activity.status.checked_at, undefined);
  // The dashboard is told when it asks
  await assert.rejects(hub.refreshActivity(), /Server Error/);

  // The server fails to save the queue
  failing(/\/api\/queue\/updates/, 'POST');
  onGitHub(11314, 0);
  await hub.pull();
  assert.ok(storage['treehub.refresh_failure']);
  assert.deepEqual(await listed(), ['apache/ozone#11321 Title of 11321: Approved']);

  // The server fails to save the activity: what was read is read again the next time
  events[0].unshift(approval(0, 11314));
  forgetReads();
  failing(/\/api\/activity$/, 'POST');
  await assert.rejects(hub.refreshActivity(), /HTTP 500/);
  globalThis.fetch = fetch;
  await hub.refreshActivity();
  assert.deepEqual([eventReads, detailReads], [['1', '2', '1', '2'], ['#11314', '#11314']]);
  assert.equal((await listed()).length, 2);
});

/** A plan of 60 days that started 10 days ago, in two phases. What to get done in them isn't in it. */
function plan(changes: Partial<Plan> = {}): Plan {
  const start = addDays(dayOf(Date.now()), -10);
  return {
    ...newPlan(Date.now()),
    start,
    repos: [REPO],
    merged: 15,
    reviewed: 30,
    phases: [
      {id: 'p1', title: '30 days', end: addDays(start, 29)},
      {id: 'p2', title: '60 days', end: addDays(start, 59)}
    ],
    ...changes
  };
}
const counted = (number: number, fields: object) => ({number, title: `Title of ${number}`, repository: {nameWithOwner: REPO}, ...fields});
/** What the lists link to, as the dashboard tells: a design on GitHub. */
const DESIGN: Linked = {refs: [{repo: 'apache/ozone-site', number: 608}], jira: []};

test('the progress of the goals is read on GitHub along with the queue, and saved for all browsers', async () => {
  // Without a plan, GitHub isn't asked
  await hub.pull();
  assert.deepEqual([goalReads, copy(await hub.getGoals())], [[], NO_GOALS]);

  const made = plan();
  assert.equal((await hub.saveGoals(made, 0)).version, 1);
  found = {
    merged: [counted(1, {mergedAt: ago(2 * DAY)})],
    // Reviewed before the plan, and since; and only before it
    reviewed: [counted(2, {reviews: {nodes: [{submittedAt: ago(40 * DAY)}, {submittedAt: ago(DAY)}]}}), counted(3, {reviews: {nodes: [{submittedAt: ago(40 * DAY)}]}})]
  };
  await settle();
  await hub.pull();
  // What the lists link to isn't in the plan: nobody told yet
  assert.deepEqual(goalReads, ['counts']);
  const first: Goals = await hub.getGoals();
  // Not a change of the user
  assert.equal(first.version, 1);
  assert.deepEqual(first.plan, made);
  assert.equal(first.checkedAt, goals.checked_at);
  assert.deepEqual(first.progress!.merged.map(({number, title}) => [number, title]), [[1, 'Title of 1']]);
  assert.deepEqual(first.progress!.reviewed.map(({number}) => number), [2]);
  assert.deepEqual([first.progress!.links, 'linked' in first.progress!], [[], false]);

  // The dashboard has the lists, and tells what they link to
  goalReads = [];
  await settle();
  const saved: Goals = await hub.refreshGoals(undefined, DESIGN);
  assert.deepEqual(goalReads, ['counts', 'links']);
  assert.deepEqual(saved.progress!.links, [{repo: 'apache/ozone-site', number: 608, title: 'A design', state: 'draft'}]);
  assert.deepEqual([saved.progress!.linked, signOf(DESIGN)], ['apache/ozone-site#608', 'apache/ozone-site#608']);
  assert.deepEqual(await hub.getGoals(), saved);

  // Just read: the dashboard shows it without asking GitHub again, unless the user asks
  goalReads = [];
  assert.deepEqual(await hub.refreshGoals(60 * 1000, DESIGN), saved);
  assert.deepEqual(goalReads, []);
  // A pull with the queue doesn't have the lists: it goes on with what they linked to
  found.merged.push(counted(4, {mergedAt: ago(0)}));
  await settle();
  await hub.pull();
  const pulled: Goals = await hub.getGoals();
  assert.deepEqual([goalReads, pulled.progress!.merged.length], [['counts', 'links'], 2]);
  assert.deepEqual([pulled.progress!.links, pulled.progress!.linked], [saved.progress!.links, saved.progress!.linked]);
  assert.ok(Date.parse(pulled.checkedAt!) > Date.parse(saved.checkedAt!));

  // What another browser read later stays
  const later = {...pulled.progress!, merged: []};
  meanwhile.push({pattern: /^PUT \/api\/goals\/progress/, change: () => Object.assign(goals, {progress: JSON.stringify(later), checked_at: ago(-60 * 1000)})});
  assert.deepEqual((await hub.refreshGoals(undefined, DESIGN)).progress, later);
  Object.assign(goals, {checked_at: pulled.checkedAt});

  // The lists link to nothing anymore: only what counts is asked for, by the dashboard and by the pulls after it
  goalReads = [];
  await settle();
  const none: Goals = await hub.refreshGoals(undefined, {refs: [], jira: []});
  assert.deepEqual([goalReads, none.progress!.links, none.progress!.linked], [['counts'], [], '']);
  await settle();
  await hub.pull();
  const after: Goals = await hub.getGoals();
  assert.deepEqual([goalReads, after.progress!.links, after.progress!.linked], [['counts', 'counts'], [], '']);
});

test('a plan is changed from the version the user saw, and read again when other pull requests count', async () => {
  const made = plan();
  const first: Goals = await hub.saveGoals(made, 0);
  await hub.refreshGoals(undefined, DESIGN);
  // Another goal, or other names, keep the progress
  const renamed = plan({title: 'The first 60 days', merged: 20, phases: made.phases.map((phase) => ({...phase, title: `${phase.title}, or so`}))});
  assert.equal((await hub.saveGoals(renamed, first.version)).version, 2);
  goalReads = [];
  await hub.refreshGoals(60 * 1000, DESIGN);
  assert.deepEqual(goalReads, []);
  // Changed in another browser meanwhile: nothing is saved
  await assert.rejects(hub.saveGoals(made, first.version), {code: 'version_conflict'});
  assert.deepEqual(JSON.parse(goals.plan!), renamed);

  // Other repositories: what was read isn't its progress anymore
  const wider = plan({repos: [REPO, 'apache/ratis']});
  await hub.saveGoals(wider, 2);
  await settle();
  await hub.refreshGoals(60 * 1000, DESIGN);
  assert.deepEqual(goalReads, ['counts', 'links']);

  // Over, and read since: nothing more can count
  const over = plan({start: addDays(dayOf(Date.now()), -70)});
  over.phases = [{id: 'p1', title: '', end: addDays(over.start, 29)}];
  await hub.saveGoals(over, 3);
  goalReads = [];
  await settle();
  await hub.pull();
  // The lists are the same on other days: what they linked to is read with what counts now
  assert.deepEqual(goalReads, ['counts', 'links']);
  const read: Goals = await hub.getGoals();
  assert.deepEqual([read.progress!.links.map(prKey), read.progress!.linked], [['apache/ozone-site#608'], signOf(DESIGN)]);
  await settle();
  await hub.pull();
  assert.deepEqual(goalReads, ['counts', 'links']);
  // ... unless the user asks
  await hub.refreshGoals();
  assert.deepEqual(goalReads, ['counts', 'links', 'counts', 'links']);
  await settle();
  assert.equal((await hub.refreshGoals(undefined, DESIGN)).progress!.linked, signOf(DESIGN));
  assert.deepEqual(goalReads, ['counts', 'links', 'counts', 'links', 'counts', 'links']);

  await hub.deleteGoals();
  assert.deepEqual(copy(await hub.getGoals()), NO_GOALS);
  // Changed in another browser after it was deleted here
  await assert.rejects(hub.saveGoals(made, 4), {code: 'version_conflict'});
});

/** What the lists link to in Jira, as the dashboard tells. */
const linking = (...keys: string[]): Linked => ({refs: [], jira: keys});

test("the issues that lists link to in Apache's Jira are pulled like the queue, once the user allows it", async () => {
  const issue = (key: string, name: string, category: string, resolution?: string, more: {parent?: string; subtasks?: string[]; assignee?: string} = {}) => ({
    key,
    fields: {
      summary: `Title of ${key}`,
      status: {name, statusCategory: {key: category}},
      resolution: resolution ? {name: resolution} : null,
      assignee: more.assignee ? {name: 'octocat', displayName: more.assignee} : null,
      parent: more.parent ? {key: more.parent} : undefined,
      subtasks: (more.subtasks || []).map((each) => ({key: each}))
    }
  });
  const answers = (...found: object[]) => {
    jiraReads = [];
    jiraLinkReads = [];
    jiraAnswer = () => Response.json({issues: found});
  };
  /** A pull, and what the issues are after it. Without what the lists link to, it is one made with the queue. */
  const pulled = async (linked?: Linked) => {
    await settle();
    const {issues: list, issuesVersion, issuesRead}: Goals = await hub.refreshGoals(undefined, linked);
    assert.deepEqual(Object.keys(issuesRead).filter(Boolean), []);
    return {told: list.map(({key, status, resolution}) => `${key} ${status}${resolution ? ` (${resolution})` : ''}`), version: issuesVersion, at: issuesRead[''] as string | undefined};
  };
  /** What Jira is asked: these issues and their subtasks. */
  const all = (...keys: string[]) => `key in \\(${keys.join()}\\) OR parent in \\(${keys.join()}\\)`;
  const changed = (...keys: string[]) => `\\(\\(${all(...keys)}\\) AND updated >= -6[01]m\\)`;
  const asked = (...parts: string[]) => new RegExp(`^/jira/rest/api/2/search ${parts.join(' OR ')} omit$`);
  await hub.saveGoals(plan(), 0);
  const both = linking('HDDS-1', 'RATIS-2');

  // Not allowed: Jira isn't asked
  assert.deepEqual([await pulled(both), jiraReads, goalReads], [{told: [], version: 0, at: undefined}, [], ['counts']]);

  // The first pull asks for all the issues, as anyone: without the user's cookies there
  jiraAllowed = true;
  answers(issue('RATIS-2', 'Patch Available', 'indeterminate'), issue('HDDS-1', 'Open', 'new', undefined, {assignee: 'Mona Lisa'}));
  const first = await pulled(both);
  assert.deepEqual([first.told, first.version], [['HDDS-1 Open', 'RATIS-2 Patch Available'], 1]);
  assert.deepEqual(jiraReads, ['/jira/rest/api/2/search key in (HDDS-1,RATIS-2) OR parent in (HDDS-1,RATIS-2) omit']);
  const [one]: JiraIssue[] = (await hub.getGoals()).issues;
  // ... each with who it is assigned to, what was asked of it, and the pull requests that Jira links it to: none
  assert.deepEqual(one, {key: 'HDDS-1', title: 'Title of HDDS-1', status: 'Open', category: 'new', assignee: 'Mona Lisa', asked: ASKED, subtasks: [], pulls: [], pullsAt: Date.parse(first.at!)});
  assert.deepEqual(jiraLinkReads.sort(), ['HDDS-1 omit', 'RATIS-2 omit']);

  // The next ones, of any browser, only for what changed since then (and an hour more): nothing, then one of them.
  // A pull with the queue doesn't have the lists: it goes on with what they linked to when the dashboard last told
  answers();
  const second = await pulled();
  assert.deepEqual([second.told, second.version, second.at! > first.at!], [first.told, 2, true]);
  assert.match(jiraReads.join(), asked(changed('HDDS-1', 'RATIS-2')));
  // What didn't change isn't asked for its pull requests again so soon
  assert.deepEqual(jiraLinkReads, []);
  answers(issue('HDDS-1', 'Resolved', 'done', 'Fixed'));
  const third = await pulled(both);
  assert.deepEqual([third.told, third.version], [['HDDS-1 Resolved (Fixed)', 'RATIS-2 Patch Available'], 3]);
  assert.match(jiraReads.join(), asked(changed('HDDS-1', 'RATIS-2')));
  assert.deepEqual(jiraLinkReads, ['HDDS-1 omit']);

  // Jira doesn't answer: the issues stay, and how far they were read, with what GitHub says now
  jiraAnswer = () => new Response('Bad gateway', {status: 502});
  found.merged.push(counted(1, {mergedAt: ago(DAY)}));
  assert.deepEqual([await pulled(both), (await hub.getGoals()).progress!.merged.length], [third, 1]);
  jiraAnswer = () => {
    throw new TypeError('Failed to fetch');
  };
  assert.deepEqual(await pulled(both), third);

  // Another browser pulled meanwhile: this pull is refused, and isn't made again
  answers(issue('RATIS-2', 'Resolved', 'done', 'Duplicate'));
  meanwhile.push({
    pattern: /^POST \/api\/goals\/issues/,
    change: () => {
      issues.states.set('HDDS-1', JSON.stringify({title: 'Theirs', status: 'Closed', category: 'done', subtasks: [], asked: ASKED}));
      issues.version++;
    }
  });
  assert.deepEqual([await pulled(both), jiraReads.length], [{told: ['HDDS-1 Closed', 'RATIS-2 Patch Available'], version: 4, at: third.at}, 1]);
  // The next one goes on from there
  const fifth = await pulled(both);
  assert.deepEqual([fifth.told, fifth.version, fifth.at! > third.at!], [['HDDS-1 Closed', 'RATIS-2 Resolved (Duplicate)'], 5, true]);

  // A browser that isn't allowed leaves them as they are
  jiraAllowed = false;
  answers();
  assert.deepEqual([await pulled(both), jiraReads], [fifth, []]);

  // The lists link to another issue, which is asked for whenever it changed, and not to one anymore, which goes
  jiraAllowed = true;
  answers(issue('HDDS-3', 'Open', 'new'));
  assert.deepEqual([(await pulled(linking('HDDS-3', 'HDDS-1'))).told, jiraReads.length], [['HDDS-1 Closed', 'HDDS-3 Open'], 1]);
  assert.match(jiraReads[0], asked(all('HDDS-3'), changed('HDDS-1')));
  // One that Jira doesn't know is asked for again
  answers();
  const unknown = linking('HDDS-1', 'NOPE-9');
  assert.deepEqual([(await pulled(unknown)).told, (await pulled(unknown)).told], [['HDDS-1 Closed'], ['HDDS-1 Closed']]);
  assert.deepEqual([jiraReads.length, jiraReads.every((read) => asked(all('NOPE-9'), changed('HDDS-1')).test(read))], [2, true]);

  // An issue with subtasks: they are read with it, and kept with it though no list links to them
  const parent = issue('HDDS-5', 'Open', 'new', undefined, {subtasks: ['HDDS-52', 'HDDS-51', 'HDDS-53']});
  const subtask = (key: string, name = 'Open', resolution?: string) => issue(key, name, resolution ? 'done' : 'new', resolution, {parent: 'HDDS-5'});
  answers(parent, subtask('HDDS-51', 'Resolved', 'Fixed'), subtask('HDDS-52'));
  const withSubtasks = linking('HDDS-1', 'HDDS-5');
  const sixth = await pulled(withSubtasks);
  assert.deepEqual(sixth.told, ['HDDS-1 Closed', 'HDDS-5 Open', 'HDDS-51 Resolved (Fixed)', 'HDDS-52 Open']);
  assert.match(jiraReads[0], asked(all('HDDS-5'), changed('HDDS-1')));
  const kept: Goals = await hub.getGoals();
  // ... without their pull requests, which are read for what the lists link to
  assert.deepEqual(kept.issues.slice(1, 3), [
    {key: 'HDDS-5', title: 'Title of HDDS-5', status: 'Open', category: 'new', assignee: '', asked: ASKED, subtasks: ['HDDS-52', 'HDDS-51', 'HDDS-53'], pulls: [], pullsAt: kept.issues[1].pullsAt},
    {key: 'HDDS-51', title: 'Title of HDDS-51', status: 'Resolved', category: 'done', resolution: 'Fixed', assignee: '', asked: ASKED, parent: 'HDDS-5', subtasks: []}
  ]);
  assert.deepEqual(jiraLinkReads, ['HDDS-5 omit']);
  // Jira didn't tell of one of its subtasks: the issue is asked for again, all of it, until they are all there.
  // Meanwhile, what changed of them, and what came since: a subtask more
  answers(subtask('HDDS-52', 'Patch Available'), subtask('HDDS-54'));
  assert.deepEqual((await pulled(withSubtasks)).told, [...sixth.told.slice(0, 3), 'HDDS-52 Patch Available', 'HDDS-54 Open']);
  assert.match(jiraReads[0], asked(all('HDDS-5'), changed('HDDS-1')));
  // A pull with the queue goes on the same, and keeps what is a subtask of one of them: not what Jira tells of besides
  answers(subtask('HDDS-53'), issue('HDDS-9', 'Open', 'new'));
  const seventh = await pulled();
  assert.deepEqual(seventh.told, [...sixth.told.slice(0, 3), 'HDDS-52 Patch Available', 'HDDS-53 Open', 'HDDS-54 Open']);
  assert.match(jiraReads[0], asked(all('HDDS-5'), changed('HDDS-1')));
  // The pull requests are those of what the lists link to: not of its subtasks
  assert.deepEqual(jiraLinkReads, []);
  // With all its subtasks, only what changed of it is asked for
  answers();
  assert.deepEqual((await pulled(withSubtasks)).told, seventh.told);
  assert.match(jiraReads[0], asked(changed('HDDS-1', 'HDDS-5')));

  // The lists link to one of the subtasks themselves, and not to the issue anymore: the others go with it
  answers();
  assert.deepEqual((await pulled(linking('HDDS-1', 'HDDS-5', 'HDDS-53'))).told, seventh.told);
  assert.deepEqual((await pulled(linking('HDDS-1', 'HDDS-53'))).told, ['HDDS-1 Closed', 'HDDS-53 Open']);
  assert.match(jiraReads[1], asked(changed('HDDS-1', 'HDDS-53')));

  // An issue that was read before its subtasks were is asked for again, all of it, once
  issues.states.set('HDDS-1', JSON.stringify({title: 'Theirs', status: 'Closed', category: 'done', asked: ASKED}));
  answers(issue('HDDS-1', 'Closed', 'done', undefined, {subtasks: ['HDDS-11']}), issue('HDDS-11', 'Open', 'new', undefined, {parent: 'HDDS-1'}));
  assert.deepEqual((await pulled(linking('HDDS-1', 'HDDS-53'))).told, ['HDDS-1 Closed', 'HDDS-11 Open', 'HDDS-53 Open']);
  assert.match(jiraReads[0], asked(all('HDDS-1'), changed('HDDS-53')));
  answers();
  await pulled(linking('HDDS-1', 'HDDS-53'));
  assert.match(jiraReads[0], asked(changed('HDDS-1', 'HDDS-53')));
  // So is one that was read when less was asked of an issue than is now: it comes with the rest, though it didn't
  // change, and with its pull requests as they are
  issues.states.set('HDDS-53', JSON.stringify({title: 'Before', status: 'Open', category: 'new', subtasks: [], pulls: [], pullsAt: Date.now(), asked: 'summary,status,resolution'}));
  answers(issue('HDDS-53', 'Open', 'new', undefined, {assignee: 'Hubot'}));
  await pulled(linking('HDDS-1', 'HDDS-53'));
  assert.match(jiraReads[0], asked(all('HDDS-53'), changed('HDDS-1')));
  const whole = ((await hub.getGoals()) as Goals).issues.find(({key}) => key === 'HDDS-53')!;
  assert.deepEqual([whole.title, whole.assignee, whole.asked, jiraLinkReads], ['Title of HDDS-53', 'Hubot', ASKED, ['HDDS-53 omit']]);
  answers();
  await pulled(linking('HDDS-1', 'HDDS-53'));
  assert.match(jiraReads[0], asked(changed('HDDS-1', 'HDDS-53')));

  // No such links anymore: the issues go, and Jira isn't asked
  answers();
  const before = (await hub.getGoals()).issuesVersion;
  assert.deepEqual([await pulled(linking()), jiraReads], [{told: [], version: before + 1, at: undefined}, []]);
  // ... nor when there is nothing to remove, with the lists or without
  assert.deepEqual([(await pulled(linking())).version, (await pulled()).version, jiraReads], [before + 1, before + 1, []]);
});

test('the pull requests that Jira links an issue to are read with it, and GitHub tells their states', async () => {
  const issue = (key: string, name: string, category: string) => ({key, fields: {summary: `Title of ${key}`, status: {name, statusCategory: {key: category}}, resolution: null, subtasks: []}});
  const pull = (number: number, repo = REPO) => `https://github.com/${repo}/pull/${number}`;
  jiraAllowed = true;
  jiraAnswer = () => Response.json({issues: [issue('HDDS-1', 'Patch Available', 'indeterminate'), issue('HDDS-2', 'Resolved', 'done')]});
  // What Jira links HDDS-1 to: two pull requests, one of them twice, and a design that isn't one
  jiraLinks.set('HDDS-1', [pull(1), 'https://example.com/design.pdf', pull(2), pull(1)]);
  jiraLinks.set('HDDS-2', [pull(2), 'https://ghe.example.com/team/tools/pull/9']);
  await hub.saveGoals(plan(), 0);
  // The lists link to a pull request themselves, which is asked about once
  const linked: Linked = {refs: [{repo: 'apache/ozone-site', number: 608}, {repo: REPO, number: 2}], jira: ['HDDS-1', 'HDDS-2']};
  const first: Goals = await hub.refreshGoals(undefined, linked);
  assert.deepEqual(first.issues.map(({key, pulls}) => [key, pulls]), [
    ['HDDS-1', [{url: pull(1)}, {url: pull(2)}]],
    ['HDDS-2', [{url: pull(2)}, {url: 'https://ghe.example.com/team/tools/pull/9'}]]
  ]);
  assert.deepEqual(jiraLinkReads.sort(), ['HDDS-1 omit', 'HDDS-2 omit']);
  // GitHub tells of those it has
  assert.deepEqual(linkReads, ['apache/ozone-site#608', 'apache/ozone#2', 'apache/ozone#1']);
  assert.deepEqual(first.progress!.links.map(({repo, number, state}) => `${repo}#${number} ${state}`), ['apache/ozone-site#608 draft', 'apache/ozone#2 merged', 'apache/ozone#1 draft']);
  // What the lists link to is what they say: not the pull requests that came with the issues
  assert.equal(first.progress!.linked, signOf(linked));

  // Nothing changed in Jira: its links aren't read again, and GitHub still tells of the pull requests
  jiraAnswer = () => Response.json({issues: []});
  jiraLinkReads = [];
  linkReads = [];
  jiraLinks.set('HDDS-1', [pull(1), pull(2), pull(3)]);
  await settle();
  const second: Goals = await hub.refreshGoals(undefined, linked);
  assert.deepEqual([jiraLinkReads, linkReads.length, second.issues[0].pulls!.length], [[], 3, 2]);
  // ... nor when the pull is one with the queue, which goes by what the lists linked to
  await settle();
  await hub.pull();
  assert.deepEqual([jiraLinkReads, linkReads.length], [[], 6]);

  // An issue that isn't done is asked for them again after an hour; one that is done isn't
  const hourAgo = (state: string) => JSON.stringify({...JSON.parse(state), pullsAt: Date.now() - 61 * 60 * 1000});
  for (const [key, state] of issues.states) issues.states.set(key, hourAgo(state));
  linkReads = [];
  await settle();
  const third: Goals = await hub.refreshGoals(undefined, linked);
  assert.deepEqual(jiraLinkReads, ['HDDS-1 omit']);
  assert.deepEqual(third.issues[0].pulls, [{url: pull(1)}, {url: pull(2)}, {url: pull(3)}]);
  assert.deepEqual(linkReads, ['apache/ozone-site#608', 'apache/ozone#2', 'apache/ozone#1', 'apache/ozone#3']);
  // ... and keeps its status, which wasn't read again
  assert.deepEqual([third.issues[0].status, third.issues[0].title], ['Patch Available', 'Title of HDDS-1']);

  // Jira doesn't tell what an issue links to: its pull requests stay, to ask again
  for (const [key, state] of issues.states) issues.states.set(key, hourAgo(state));
  const answered = globalThis.fetch;
  globalThis.fetch = (async (input: string, init: RequestInit) => (input.endsWith('/remotelink') ? new Response('Bad gateway', {status: 502}) : answered(input, init))) as typeof fetch;
  await settle();
  const fourth: Goals = await hub.refreshGoals(undefined, linked);
  globalThis.fetch = answered;
  assert.deepEqual([fourth.issues[0].pulls, fourth.issues[0].pullsAt], [third.issues[0].pulls, JSON.parse(issues.states.get('HDDS-1')!).pullsAt]);
  jiraLinkReads = [];
  await settle();
  await hub.refreshGoals(undefined, linked);
  assert.deepEqual(jiraLinkReads, ['HDDS-1 omit']);

  // Not linked to anymore: its pull requests aren't asked about
  linkReads = [];
  await settle();
  const last: Goals = await hub.refreshGoals(undefined, {refs: [], jira: ['HDDS-2']});
  assert.deepEqual([last.issues.map(({key}) => key), linkReads], [['HDDS-2'], ['apache/ozone#2']]);
});

test('a site of Jira Cloud is read as the user who is signed in to it, once they allow it', async () => {
  const at = (key: string) => `${SITE}/${key}`;
  cloud.issues.set('TEAM-12', {id: '10012', summary: ' Ship it ', status: 'In Review', category: 'indeterminate', assignee: 'Hubot'});
  cloud.issues.set('TEAM-13', {id: '10013', summary: 'Then this', status: 'Done', category: 'done'});
  cloud.links.set('TEAM-12', ['https://github.com/apache/ozone/pull/1', 'https://example.com/notes']);
  cloud.pulls.set('10012', [{url: 'https://ghe.example.com/team/tools/pull/7', status: 'MERGED'}]);
  jiraAnswer = () => Response.json({issues: [{key: 'HDDS-1', fields: {summary: 'Upstream', status: {name: 'Open', statusCategory: {key: 'new'}}, subtasks: []}}]});
  await hub.saveGoals(plan(), 0);
  const linked = linking('HDDS-1', at('TEAM-12'), at('TEAM-13'), at('NOPE-1'));
  const told = ({issues: list}: Goals) => list.map(({key, status}) => `${key} ${status}`);
  const pulled = async (to = linked) => {
    cloud.reads = [];
    await settle();
    return (await hub.refreshGoals(undefined, to)) as Goals;
  };

  // Not allowed: neither Jira is asked
  assert.deepEqual([told(await pulled()), cloud.reads, jiraReads], [[], [], []]);
  // Apache's is allowed, the site isn't: only Apache's is read, and until when
  jiraAllowed = true;
  const apache = await pulled();
  assert.deepEqual([told(apache), cloud.reads, Object.keys(apache.issuesRead)], [['HDDS-1 Open'], [], ['']]);

  // Allowed, but not signed in there: nothing is read of it, and the dashboard is told
  cloud.allowed = true;
  cloud.signedIn = false;
  assert.deepEqual([told(await pulled()), cloud.reads, storage['treehub.jira_away']], [['HDDS-1 Open'], ['api/3/myself'], [SITE]]);

  // Signed in: each issue is asked for by itself, with its pull requests, among what it links to and in its panel
  cloud.signedIn = true;
  const first = await pulled();
  assert.deepEqual(told(first), ['HDDS-1 Open', `${at('TEAM-12')} In Review`, `${at('TEAM-13')} Done`]);
  assert.deepEqual(cloud.reads.slice(0, 1), ['api/3/myself']);
  assert.deepEqual(cloud.reads.slice(1).sort(), [
    'api/2/issue/TEAM-12/remotelink',
    'api/2/issue/TEAM-13/remotelink',
    'api/3/issue/NOPE-1',
    'api/3/issue/TEAM-12',
    'api/3/issue/TEAM-13',
    'dev-status/latest/issue/detail issueId=10012 applicationType=githube dataType=pullrequest',
    'dev-status/latest/issue/summary issueId=10012',
    'dev-status/latest/issue/summary issueId=10013'
  ]);
  assert.deepEqual(first.issues[1], {
    key: at('TEAM-12'),
    id: '10012',
    title: 'Ship it',
    status: 'In Review',
    category: 'indeterminate',
    assignee: 'Hubot',
    asked: ASKED,
    subtasks: [],
    pulls: [{url: 'https://github.com/apache/ozone/pull/1'}, {url: 'https://ghe.example.com/team/tools/pull/7', state: 'merged'}],
    pullsAt: Date.parse(first.issuesRead[SITE])
  });
  assert.deepEqual([first.issues[2].pulls, Object.keys(first.issuesRead).sort(), storage['treehub.jira_away']], [[], ['', SITE], []]);
  // GitHub tells of the pull request it has
  assert.deepEqual([linkReads, first.progress!.links.map(prKey)], [['apache/ozone#1'], ['apache/ozone#1']]);

  // The next pull asks for what changed since, at once, and for the one it lacks again: nothing changed
  const second = await pulled();
  assert.deepEqual(cloud.reads.sort(), ['api/3/issue/NOPE-1', 'api/3/myself', 'api/3/search/jql jql=key in (TEAM-12,TEAM-13) AND updated >= -61m'].sort());
  assert.deepEqual([told(second), second.issuesRead[SITE] > first.issuesRead[SITE]], [told(first), true]);
  // One changed: it comes with its pull requests as they are now
  Object.assign(cloud.issues.get('TEAM-12')!, {status: 'Done', category: 'done', changed: true});
  cloud.pulls.set('10012', []);
  const third = await pulled();
  assert.deepEqual([told(third)[1], third.issues[1].pulls], [`${at('TEAM-12')} Done`, [{url: 'https://github.com/apache/ozone/pull/1'}]]);
  assert.ok(cloud.reads.includes('api/2/issue/TEAM-12/remotelink') && !cloud.reads.includes('api/2/issue/TEAM-13/remotelink'));
  cloud.issues.get('TEAM-12')!.changed = false;

  // An issue that was read when less was asked of one than is now is asked for by itself again, though it didn't
  // change: it has the rest then
  issues.states.set(at('TEAM-13'), JSON.stringify({...JSON.parse(issues.states.get(at('TEAM-13'))!), assignee: undefined, asked: 'summary,status,resolution'}));
  cloud.issues.get('TEAM-13')!.assignee = 'Mona Lisa';
  const again = await pulled();
  assert.deepEqual(cloud.reads.filter((read) => /^api\/3\/(issue|search)/.test(read)).sort(), [
    'api/3/issue/NOPE-1',
    'api/3/issue/TEAM-13',
    'api/3/search/jql jql=key in (TEAM-12) AND updated >= -61m'
  ]);
  assert.deepEqual([again.issues[2].assignee, again.issues[2].asked], ['Mona Lisa', ASKED]);
  assert.equal((await pulled()).issues[2].assignee, 'Mona Lisa');
  assert.ok(cloud.reads.includes('api/3/search/jql jql=key in (TEAM-12,TEAM-13) AND updated >= -61m'));

  // An issue that is gone from the site makes it refuse the search: each is asked for by itself then
  cloud.issues.delete('TEAM-13');
  const fourth = await pulled();
  assert.deepEqual(cloud.reads.filter((read) => /^api\/3\/(issue|search)/.test(read)).sort(), [
    'api/3/issue/NOPE-1',
    'api/3/issue/TEAM-12',
    'api/3/issue/TEAM-13',
    'api/3/search/jql jql=key in (TEAM-12,TEAM-13) AND updated >= -61m'
  ]);
  assert.deepEqual(told(fourth), told(third));

  // Signed out again: its issues stay as they are, and how far it was read, while Apache's goes on
  cloud.signedIn = false;
  const fifth = await pulled();
  assert.deepEqual([told(fifth), fifth.issuesRead[SITE], fifth.issuesRead[''] > fourth.issuesRead[''], storage['treehub.jira_away']], [told(fourth), fourth.issuesRead[SITE], true, [SITE]]);
  // No link to the site anymore: its issues go, with how far it was read, and it isn't asked
  const sixth = await pulled(linking('HDDS-1'));
  assert.deepEqual([told(sixth), Object.keys(sixth.issuesRead), cloud.reads], [['HDDS-1 Open'], [''], []]);
  // Whether the user is signed in to it is as it was: another plan may link to it
  assert.deepEqual(storage['treehub.jira_away'], [SITE]);
});

test('what a sprint plan links to is read for its owner when the dashboard shows it, and saved for all browsers', async () => {
  assert.deepEqual(await hub.listSprints(), []);
  const made: SprintPlan = await hub.createSprint('Snapshots, Q1');
  assert.deepEqual([made.title, made.owner, made.issues, made.issuesVersion, made.issuesRead, made.sharedWith, made.progress], ['Snapshots, Q1', ME, [], 0, {}, [], undefined]);
  const other: SprintPlan = await hub.createSprint('Another');
  assert.deepEqual((await hub.listSprints()).map(({id, title, owner}) => [id, title, owner]), [[other.id, 'Another', ME], [made.id, 'Snapshots, Q1', ME]]);
  assert.equal((await hub.renameSprint(made.id, 'Snapshots')).title, 'Snapshots');
  assert.deepEqual((await hub.shareSprint(made.id, ['octocat'])).sharedWith, ['octocat']);

  // The dashboard has its list, and tells what it links to: in Jira, and on GitHub
  jiraAllowed = true;
  jiraAnswer = () => Response.json({issues: [{key: 'HDDS-1', fields: {summary: 'Upstream', status: {name: 'Open', statusCategory: {key: 'new'}}, subtasks: []}}]});
  jiraLinks.set('HDDS-1', ['https://github.com/apache/ozone/pull/2']);
  const linked: Linked = {refs: [{repo: 'apache/ozone-site', number: 608}], jira: ['HDDS-1']};
  const first: SprintPlan = await hub.refreshSprint(made.id, undefined, linked);
  assert.deepEqual(first.issues.map(({key, status, pulls}) => [key, status, pulls]), [['HDDS-1', 'Open', [{url: 'https://github.com/apache/ozone/pull/2'}]]]);
  assert.deepEqual(first.progress, {
    links: [
      {repo: 'apache/ozone-site', number: 608, title: 'A design', state: 'draft'},
      {repo: REPO, number: 2, title: 'Title of 2', state: 'merged'}
    ],
    linked: signOf(linked)
  });
  assert.deepEqual([first.issuesVersion, Object.keys(first.issuesRead), first.title, first.sharedWith], [1, [''], 'Snapshots', ['octocat']]);
  assert.deepEqual(await hub.getSprint(made.id), first);
  // The other plan has issues of its own: none
  assert.deepEqual((await hub.getSprint(other.id)).issues, []);
  // Nor are they those of the user's goals
  assert.deepEqual([goalReads, issues.version], [['links'], 0]);

  // Just read: the dashboard shows it without asking again, unless the user asks, or its list links to something else
  goalReads = [];
  jiraReads = [];
  assert.deepEqual(await hub.refreshSprint(made.id, 60 * 1000, linked), first);
  assert.deepEqual([goalReads, jiraReads], [[], []]);
  await settle();
  const second: SprintPlan = await hub.refreshSprint(made.id, undefined, {refs: [], jira: ['HDDS-1']});
  assert.deepEqual([goalReads, jiraReads.length, second.progress!.links.map(prKey), second.issuesVersion], [['links'], 1, ['apache/ozone#2'], 2]);
  assert.ok(Date.parse(second.checkedAt!) > Date.parse(first.checkedAt!));

  // Another browser pulled the issues meanwhile: this pull of them is refused, and GitHub is still told
  meanwhile.push({pattern: new RegExp(`^POST /api/sprints/${made.id}/issues`), change: () => sprints.get(made.id)!.issues.version++});
  await settle();
  assert.equal(((await hub.refreshSprint(made.id, undefined, linked)) as SprintPlan).issuesVersion, 3);

  // A plan that another user shares is theirs to read: it comes as it is
  const theirs = {id: 'f'.repeat(32), title: 'Theirs', owner: 'octocat', created_at: ago(DAY), shared_with: [ME], issues: noIssues()};
  sprints.set(theirs.id, theirs);
  goalReads = [];
  jiraReads = [];
  const shared: SprintPlan = await hub.refreshSprint(theirs.id, undefined, linked);
  assert.deepEqual([shared.owner, shared.issues, shared.checkedAt, shared.sharedWith, goalReads, jiraReads], ['octocat', [], undefined, [], [], []]);
  assert.deepEqual((await hub.listSprints()).map(({title}) => title), ['Theirs', 'Another', 'Snapshots']);
  await assert.rejects(hub.renameSprint(theirs.id, 'Mine now'), {code: 'not_found'});
  // ... and one that isn't shared is not there
  theirs.shared_with = [];
  await assert.rejects(hub.getSprint(theirs.id), {code: 'not_found'});

  await hub.deleteSprint(made.id);
  assert.deepEqual((await hub.listSprints()).map(({title}) => title), ['Theirs', 'Another']);
  await assert.rejects(hub.refreshSprint(made.id, undefined, linked), {code: 'not_found'});
});

test('a plan is shared with other users, and the plan of another is read by their login', async () => {
  // Without a plan, there is nothing to share
  await assert.rejects(hub.shareGoals(['octocat']), {code: 'not_found'});
  const made = plan();
  await hub.saveGoals(made, 0);
  assert.deepEqual((await hub.getGoals()).sharedWith, []);
  assert.deepEqual((await hub.shareGoals(['octocat', 'hubot'])).sharedWith, ['octocat', 'hubot']);
  // With these users, and no others
  const shared: Goals = await hub.shareGoals(['hubot']);
  assert.deepEqual([shared.sharedWith, shared.plan, shared.version], [['hubot'], made, 1]);
  assert.deepEqual((await hub.getGoals()).sharedWith, ['hubot']);
  assert.deepEqual((await hub.shareGoals([])).sharedWith, []);

  // What another user shares is told with the user's own goals, and read by their login
  const other = plan({title: 'The plan of octocat', repos: ['octocat/hello-world']});
  theirs.set('octocat', {
    plan: JSON.stringify(other),
    version: 3,
    issues: [{key: 'HDDS-1', state: JSON.stringify({title: 'Title of HDDS-1', status: 'Open', category: 'new'})}],
    issues_version: 2,
    shared_with: [ME]
  });
  assert.deepEqual((await hub.getGoals()).others, ['octocat']);
  const read: Goals = await hub.getGoals('octocat');
  assert.deepEqual([read.plan, read.version, read.issues.map(({key, status}) => `${key} ${status}`), read.issuesVersion], [other, 3, ['HDDS-1 Open'], 2]);
  // The user's own stay their own
  assert.deepEqual((await hub.getGoals()).plan, made);
  // One who doesn't share theirs
  await assert.rejects(hub.getGoals('hubot'), {code: 'not_found'});
});
