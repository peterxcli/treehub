// Fetching the review queue from GitHub: batching, and resilience to queries GitHub fails to run.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fetchLog, fetchPullRequests} from '../app/src/lib/github.ts';
import {prKey, type PRNode, type PRRef, type QueueQueryResult} from '../app/src/lib/status.ts';

const fixture: {refs: PRRef[]; result: QueueQueryResult} = JSON.parse(
  readFileSync(new URL('./fixtures/queue-apache-ozone.json', import.meta.url), 'utf8')
);
const nodes = new Map<number, PRNode>();
fixture.refs.forEach((ref, index) => {
  const found = fixture.result.data && fixture.result.data[`pr${index}`];
  if (found && found.pullRequest) nodes.set(ref.number, found.pullRequest);
});

const TIMEOUT = 'Something went wrong while executing your query. This may be the result of a timeout.';

/**
 * Answers GraphQL requests from the fixture. `failing` numbers make any query that includes them fail the way
 * GitHub does on timeouts, and `status` replaces the whole response.
 */
function mockGitHub(options: {failing?: number[]; status?: number; body?: unknown} = {}) {
  const queries: number[][] = [];
  globalThis.fetch = (async (_url: string, init: {body: string}) => {
    const {query} = JSON.parse(init.body);
    const numbers = Array.from(query.matchAll(/pullRequest\(number: (\d+)\)/g), (m: RegExpMatchArray) => Number(m[1]));
    queries.push(numbers);
    if (options.status) return new Response(JSON.stringify(options.body), {status: options.status});
    if (numbers.some((n) => (options.failing || []).includes(n))) {
      return Response.json({data: null, errors: [{message: TIMEOUT}]});
    }
    const data = Object.fromEntries(numbers.map((n, index) => [`pr${index}`, {pullRequest: nodes.get(n) || null}]));
    return Response.json({data});
  }) as typeof fetch;
  return queries;
}

const entry = (number: number) => ({repo: 'apache/ozone', number, addedAt: '2026-09-29T00:00:00Z'});
const entries = [11314, 11321, 10183, 11325, 10765].map(entry);

test('fetches the queue in one aliased query and computes statuses for the handle', async () => {
  const queries = mockGitHub();
  const states = await fetchPullRequests('token', entries, 'peterxcli');
  assert.deepEqual(queries, [[11314, 11321, 10183, 11325, 10765]]);
  const read = states.get(prKey(entry(11314)))!;
  assert.ok('state' in read);
  assert.equal(read.title, nodes.get(11314)!.title);
  assert.equal(read.state.statuses[0].key, 'review_requested');
});

test('reads all the pages of the log, only of the searches that have more', async () => {
  const queries: string[] = [];
  const url = (n: number) => `https://github.com/apache/ozone/pull/${n}`;
  const log = (from: number, count: number, total = count) => ({
    issueCount: total,
    pageInfo: {hasNextPage: from + count < total, endCursor: `cursor:${from + count}`},
    nodes: Array.from({length: count}, (_, i) => ({url: url(from + i), updatedAt: '2026-12-16T10:00:00Z'}))
  });
  let answers: object[] = [
    {data: {involved: log(0, 100, 250), reviewed: log(0, 3), requested: log(900, 1)}},
    {data: {involved: log(100, 100, 250)}},
    // An organization doesn't allow TreeHub: the token can't read its pull request, the rest is there
    {data: {involved: {...log(200, 50, 250), nodes: [null, ...log(201, 49).nodes]}}, errors: [{message: 'No access'}]}
  ];
  globalThis.fetch = (async (_url: string, init: {body: string}) => {
    queries.push(JSON.parse(init.body).query);
    return Response.json(answers.shift());
  }) as typeof fetch;
  const changes = (await fetchLog('token', '2026-12-16T09:00:00.000Z'))!;
  assert.equal(changes.size, 250);
  assert.ok(changes.has(url(0)) && !changes.has(url(200)) && changes.has(url(249)) && changes.has(url(900)));
  assert.deepEqual(queries.map((q) => [...q.matchAll(/(\w+): search/g)].map((m) => m[1]).join()), [
    'involved,reviewed,requested',
    'involved',
    'involved'
  ]);
  assert.match(queries[2], /after: "cursor:200"/);

  answers = [{data: {involved: log(0, 100, 1001), reviewed: log(0, 0), requested: log(0, 0)}}];
  assert.equal(await fetchLog('token', '2026-12-16T09:00:00.000Z'), undefined);
  // A search failed: moving on would miss its changes
  answers = [{data: {involved: log(0, 1), reviewed: null, requested: log(0, 0)}, errors: [{message: 'Timeout'}]}];
  await assert.rejects(fetchLog('token', '2026-12-16T09:00:00.000Z'), /which pull requests changed/);
});

test('a query GitHub fails to run is split until the failing pull request is alone', async () => {
  const queries = mockGitHub({failing: [10183]});
  const states = await fetchPullRequests('token', entries, 'peterxcli');
  const failed = states.get(prKey(entry(10183)))!;
  assert.equal('error' in failed && failed.error, TIMEOUT);
  for (const number of [11314, 11321, 11325, 10765]) {
    const read = states.get(prKey(entry(number)))!;
    assert.ok('state' in read && read.state.statuses.length, `#${number}`);
  }
  // 5 -> 3 + 2 -> (2 + 1) + 2
  assert.deepEqual(queries, [
    [11314, 11321, 10183, 11325, 10765],
    [11314, 11321, 10183],
    [11314, 11321],
    [10183],
    [11325, 10765]
  ]);
});

test('rate limits and rejected tokens stop the refresh instead of splitting', async () => {
  let queries = mockGitHub({status: 403, body: {message: 'API rate limit exceeded for user ID 1.'}});
  await assert.rejects(fetchPullRequests('token', entries, 'peterxcli'), /rate limit/);
  assert.equal(queries.length, 1);

  queries = mockGitHub({status: 401, body: {message: 'Bad credentials'}});
  await assert.rejects(fetchPullRequests('token', entries, 'peterxcli'), /sign in again/);
  assert.equal(queries.length, 1);
});

test('the last time the user commented: comments and submitted reviews, not pending ones or others\'', async () => {
  const {lastCommentedAt} = await import('../app/src/lib/github.ts');
  const node = (comments: Array<[boolean, string]>, reviews: Array<[boolean, string, string | null]>) => ({
    title: 'T',
    comments: {nodes: comments.map(([viewerDidAuthor, createdAt]) => ({viewerDidAuthor, createdAt}))},
    reviews: {nodes: reviews.map(([viewerDidAuthor, state, submittedAt]) => ({viewerDidAuthor, state, submittedAt}))}
  });
  assert.equal(lastCommentedAt(node([], [])), undefined);
  assert.equal(lastCommentedAt(node([[false, '2026-10-01T10:00:00Z']], [[false, 'APPROVED', '2026-10-01T11:00:00Z']])), undefined);
  // A reply or an inline comment is a review of its own
  assert.equal(
    lastCommentedAt(
      node(
        [[true, '2026-09-30T08:00:00Z'], [false, '2026-10-01T09:00:00Z']],
        [[true, 'COMMENTED', '2026-10-01T08:30:00Z'], [true, 'PENDING', null], [false, 'COMMENTED', '2026-10-01T12:00:00Z']]
      )
    ),
    '2026-10-01T08:30:00Z'
  );
  assert.equal(lastCommentedAt(node([[true, '2026-10-01T09:15:00Z']], [[true, 'APPROVED', '2026-10-01T09:14:59Z']])),
    '2026-10-01T09:15:00Z');
  // A review started long ago counts when submitted
  assert.equal(lastCommentedAt(node([], [[true, 'CHANGES_REQUESTED', '2026-10-01T13:00:00Z']])), '2026-10-01T13:00:00Z');
});

test('asks GitHub about one pull request, quoting its names', async () => {
  const {fetchViewerActivity} = await import('../app/src/lib/github.ts');
  let query = '';
  globalThis.fetch = (async (_url: string, init: {body: string}) => {
    query = JSON.parse(init.body).query;
    return Response.json({data: {repository: {pullRequest: {
      title: 'HDDS-1. A fix',
      comments: {nodes: [{viewerDidAuthor: true, createdAt: '2026-10-01T09:00:00Z'}]},
      reviews: {nodes: []}
    }}}});
  }) as typeof fetch;
  assert.deepEqual(await fetchViewerActivity('token', {repo: 'o-1/r.js', number: 7}), {
    title: 'HDDS-1. A fix',
    lastCommentedAt: '2026-10-01T09:00:00Z'
  });
  assert.match(query, /repository\(owner: "o-1", name: "r\.js"\)/);
  assert.match(query, /pullRequest\(number: 7\)/);

  globalThis.fetch = (async () => Response.json({data: {repository: {pullRequest: null}}})) as typeof fetch;
  assert.equal(await fetchViewerActivity('token', {repo: 'o/r', number: 1}), null);
});
