// Review queue status rules, checked against a real GitHub response (test/fixtures/queue-apache-ozone.json,
// queried as peterxcli for apache/ozone pull requests in different states).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  FIRST_LOG_PAGES,
  buildLogQuery,
  buildQueueQuery,
  computeStatuses,
  currentStatuses,
  knownOf,
  needsAttention,
  needsReviewAgain,
  prKey,
  readLogPages,
  readQueueResult,
  shouldRead,
  stateToSave,
  toPRState
} from '../app/src/lib/status.ts';
import type {LogQueryData, PRNode, PRRef, PRState, QueuedPR, QueueQueryResult, Status} from '../app/src/lib/status.ts';

const fixture: {refs: PRRef[]; result: QueueQueryResult} = JSON.parse(
  readFileSync(new URL('./fixtures/queue-apache-ozone.json', import.meta.url), 'utf8')
);
const nodes = readQueueResult(fixture.refs, fixture.result);
const pr = (number: number) => nodes[fixture.refs.findIndex((ref) => ref.number === number)] as PRNode;
const keys = (statuses: Status[]) => statuses.map((status) => status.key);
const me = 'peterxcli';

test('builds one aliased query for several pull requests', () => {
  const query = buildQueueQuery([{repo: 'apache/ozone', number: 1}, {repo: 'o/r.js', number: 22}]);
  assert.match(query, /pr0: repository\(owner: "apache", name: "ozone"\) {\s+pullRequest\(number: 1\)/);
  assert.match(query, /pr1: repository\(owner: "o", name: "r\.js"\) {\s+pullRequest\(number: 22\)/);
  assert.match(query, /fragment QueuePR on PullRequest/);
});

test('reports pull requests GitHub could not return', () => {
  const missing = nodes[fixture.refs.findIndex((ref) => ref.number === 99999999)];
  assert.ok('error' in missing);
  assert.match(missing.error, /Could not resolve/);
});

test('someone else\'s pull request: review requested, new commits, replies', () => {
  const statuses = computeStatuses(pr(11314), me);
  assert.deepEqual(keys(statuses), ['review_requested', 'new_commits', 'replies', 'reviewed', 'checks_passing', 'ready']);

  const commits = statuses.find((s) => s.key === 'new_commits')!;
  assert.equal(commits.label, '2 new commits since your review');
  assert.equal(commits.attention, true);

  const replies = statuses.find((s) => s.key === 'replies')!;
  assert.deepEqual(replies.users, ['taklwu']);
  assert.equal(replies.label, 'Replies from @taklwu');
  assert.match(replies.url || '', /^https:\/\/github\.com\/apache\/ozone\/pull\/11314#discussion_r\d+$/);

  assert.equal(statuses.find((s) => s.key === 'reviewed')!.label, 'You commented');
});

test('a review on the latest commit has no new commits', () => {
  assert.deepEqual(keys(computeStatuses(pr(11321), me)), ['reviewed', 'checks_passing', 'ready']);
});

test('own draft: mentioned, draft, yours; no review statuses on own pull requests', () => {
  const statuses = computeStatuses(pr(10183), me);
  assert.deepEqual(keys(statuses), ['mentioned', 'checks_passing', 'draft', 'yours']);
  assert.equal(statuses[0].at, '2026-09-24T03:59:44Z');
});

test('merged and closed pull requests', () => {
  // Approved by me before it was merged; the review decision only matters while open
  assert.deepEqual(keys(computeStatuses(pr(11325), me)), ['mentioned', 'approved_by_you', 'merged']);
  assert.equal(computeStatuses(pr(11325), me).find((s) => s.key === 'approved_by_you')!.label, 'Approved by you');
  // Closed before I reviewed it: the request is still mine to settle
  assert.deepEqual(keys(computeStatuses(pr(10765), me)), ['review_requested', 'closed']);
});

test('approved and approved by you are separate statuses', () => {
  const variant = (decision: PRNode['reviewDecision'], myReview: string, author = 'smengcl'): PRNode => {
    const node = pr(11321);
    return {
      ...node,
      author: {login: author},
      reviewDecision: decision,
      viewerLatestReview: {...node.viewerLatestReview!, state: myReview}
    };
  };
  const approvals = (node: PRNode) => keys(computeStatuses(node, me)).filter((k) => /approved|reviewed/.test(k));

  assert.deepEqual(approvals(variant('APPROVED', 'APPROVED')), ['approved', 'approved_by_you']);
  // Approved by someone else while I only commented
  assert.deepEqual(approvals(variant('APPROVED', 'COMMENTED')), ['approved', 'reviewed']);
  // My approval is not enough yet
  assert.deepEqual(approvals(variant('REVIEW_REQUIRED', 'APPROVED')), ['approved_by_you']);
  // No review statuses of mine on my own pull request
  assert.deepEqual(approvals(variant('APPROVED', 'APPROVED', 'peterxcli')), ['approved']);
});

test('the handle is compared case-insensitively', () => {
  assert.deepEqual(keys(computeStatuses(pr(11314), 'PeterXCLI')), keys(computeStatuses(pr(11314), me)));
});

const FETCHED = '2026-09-30T00:00:00Z';
const stateOfNode = (node: PRNode): PRState => toPRState(node, me, FETCHED);
/** A queued pull request with what was read of it. */
const queued = (node: PRNode, entry: Partial<QueuedPR> = {}): QueuedPR => ({
  repo: 'apache/ozone',
  number: node.number,
  title: node.title,
  state: stateOfNode(node),
  ...entry
});

test('replies and mentions older than the last visit do not need attention', () => {
  const lastSeenAt = '2026-09-29T12:00:00Z';
  const statuses = currentStatuses(queued(pr(11314), {lastSeenAt}));
  assert.equal(statuses.find((s) => s.key === 'replies')!.attention, false);
  assert.equal(currentStatuses(queued(pr(10183), {lastSeenAt})).find((s) => s.key === 'mentioned')!.attention, false);
  // Still listed, since each status is independent of the others
  assert.ok(keys(statuses).includes('replies'));
  assert.equal(currentStatuses(queued(pr(11314))).find((s) => s.key === 'replies')!.attention, true);
});

test('activity after the last visit is reported', () => {
  const node = pr(11321);
  assert.ok(!keys(currentStatuses(queued(node, {lastSeenAt: node.updatedAt}))).includes('updated'));
  assert.ok(!keys(currentStatuses(queued(node))).includes('updated'));
  const statuses = currentStatuses(queued(node, {lastSeenAt: '2026-09-26T10:00:00Z'}));
  assert.equal(statuses.find((s) => s.key === 'updated')!.attention, true);
  // In its place among the others, which what is saved keeps
  assert.deepEqual(keys(statuses), ['updated', 'reviewed', 'checks_passing', 'ready']);
  assert.deepEqual(keys(stateOfNode(node).statuses), ['reviewed', 'checks_passing', 'ready']);
});

test('attention depends on whether the user finished, not on whether it is merged', () => {
  assert.equal(needsAttention(queued(pr(11314))), true);
  assert.equal(needsAttention(queued(pr(11321))), false);
  assert.equal(needsAttention(queued(pr(11314), {state: undefined})), false);
  // Merged with an unseen mention
  assert.equal(needsAttention(queued(pr(11325))), true);
  // Finished: never, open or merged
  assert.equal(needsAttention(queued(pr(11314), {finishedAt: FETCHED})), false);
  assert.equal(needsAttention(queued(pr(11325), {finishedAt: FETCHED})), false);
});

test('merging a pull request keeps what asks for attention', () => {
  const merged: PRNode = {...pr(11314), state: 'MERGED', mergedAt: '2026-09-29T00:00:00Z'};
  const asking = (node: PRNode) =>
    keys(currentStatuses(queued(node, {lastSeenAt: '2026-09-01T00:00:00Z'})).filter((status) => status.attention));
  assert.deepEqual(asking(merged), ['review_requested', 'new_commits', 'replies', 'updated']);
  assert.deepEqual(asking(merged), asking(pr(11314)));
});

// ---------- Finished pull requests ----------

const requestedAt = (createdAt: string, to: {__typename: string; login?: string}) => ({
  __typename: 'ReviewRequestedEvent',
  createdAt,
  requestedReviewer: to
});

test('a review request is dated by the latest one to the user, or else to a team', () => {
  const node = pr(11314);
  const events = [
    requestedAt('2026-09-01T00:00:00Z', {__typename: 'User', login: 'PeterXCLI'}),
    requestedAt('2026-09-02T00:00:00Z', {__typename: 'Team'}),
    requestedAt('2026-09-03T00:00:00Z', {__typename: 'User', login: 'someone'})
  ];
  const at = (reviewers: PRNode['reviewRequests']) =>
    computeStatuses(
      {...node, reviewRequests: reviewers, viewerLatestReviewRequest: {id: 'x'}, timelineItems: {nodes: events}},
      me
    ).find((status) => status.key === 'review_requested')!.at;
  assert.equal(at({nodes: [{requestedReviewer: {__typename: 'User', login: me}}]}), '2026-09-01T00:00:00Z');
  assert.equal(at({nodes: [{requestedReviewer: {__typename: 'Team'}}]}), '2026-09-02T00:00:00Z');
});

test('a finished pull request goes back to review for what came after', () => {
  const node = pr(11314);
  const replyAt = computeStatuses(node, me).find((status) => status.key === 'replies')!.at!;
  const before = new Date(Date.parse(replyAt) - 1000).toISOString();
  const again = (entry: Partial<QueuedPR>) => needsReviewAgain(queued(node, {finishedHeadOid: node.headRefOid, ...entry}));

  // Finished knowing the reply, the review request and the new commits: they don't bring it back
  assert.equal(again({finishedAt: '2026-09-29T23:59:59Z'}), false);
  // The reply came after
  assert.equal(again({finishedAt: before}), true);
  // ... but the user saw it
  assert.equal(again({finishedAt: before, lastSeenAt: replyAt}), false);
  // To review already, not read, or read before it was finished (in another browser)
  assert.equal(again({}), false);
  assert.equal(again({finishedAt: before, state: undefined}), false);
  assert.equal(again({finishedAt: FETCHED, finishedHeadOid: 'older'}), false);
});

test('finishing covers what was read, and only that', () => {
  const node = pr(11314);
  assert.deepEqual(knownOf(queued(node), '2026-10-01T00:00:00Z'), {asOf: FETCHED, headOid: node.headRefOid});
  assert.deepEqual(knownOf(queued(node, {state: undefined}), '2026-10-01T00:00:00Z'), {asOf: '2026-10-01T00:00:00Z'});
});

test('what was read with a late clock is not news', () => {
  const node: PRNode = {...pr(11314), updatedAt: '2026-09-30T00:02:00Z'};
  const reply = {author: {login: 'taklwu'}, createdAt: node.updatedAt, url: 'https://github.com/apache/ozone/pull/11314#r1'};
  const mine = {author: {login: me}, createdAt: '2026-09-01T00:00:00Z', url: ''};
  node.reviewThreads = {nodes: [{comments: {nodes: [mine, reply]}}]};
  // The reply is two minutes ahead of the browser that read it
  const {asOf, headOid} = knownOf(queued(node), FETCHED);
  const later = (n: PRNode) =>
    queued(n, {finishedAt: asOf, finishedHeadOid: headOid, state: toPRState(n, me, '2026-09-30T00:01:00Z')});
  assert.equal(needsReviewAgain(later(node)), false);
  // A newer one is
  const newer = {...reply, createdAt: '2026-09-30T00:03:00Z'};
  const answered = {...node, updatedAt: newer.createdAt, reviewThreads: {nodes: [{comments: {nodes: [mine, reply, newer]}}]}};
  assert.equal(needsReviewAgain(later(answered)), true);
});

test('commits pushed after finishing bring it back, however old they are', () => {
  const finishedAt = '2026-09-29T23:59:59Z';
  const commits = stateOfNode(pr(11314)).statuses.find((status) => status.key === 'new_commits')!;
  assert.ok(Date.parse(commits.at!) < Date.parse(finishedAt));
  assert.equal(needsReviewAgain(queued(pr(11314), {finishedAt, finishedHeadOid: '0'.repeat(40)})), true);
  // Without the head commit, only their date tells
  assert.equal(needsReviewAgain(queued(pr(11314), {finishedAt})), false);
  // The user never reviewed it: commits don't concern them
  assert.equal(needsReviewAgain(queued(pr(10183), {finishedAt, finishedHeadOid: '0'.repeat(40)})), false);
});

test('other activity, like merging it, leaves it finished', () => {
  const at = '2026-09-28T00:00:00Z';
  const node: PRNode = {...pr(11321), state: 'MERGED', mergedAt: '2026-09-29T00:00:00Z', updatedAt: '2026-09-29T00:00:00Z'};
  const entry = queued(node, {lastSeenAt: at, finishedAt: at, finishedHeadOid: node.headRefOid});
  assert.ok(keys(currentStatuses(entry)).includes('updated'));
  assert.equal(needsReviewAgain(entry), false);
});

// ---------- What to read and to save ----------

const page = (nodes: Array<{url?: string; updatedAt?: string} | null>, endCursor?: string, issueCount = nodes.length) => ({
  issueCount,
  pageInfo: {hasNextPage: !!endCursor, endCursor},
  nodes
});

test('the log is read since a time, the latest change first, page after page', () => {
  const query = buildLogQuery('2026-12-16T09:45:30.123Z', FIRST_LOG_PAGES);
  for (const mine of ['involves', 'reviewed-by', 'review-requested']) {
    assert.ok(query.includes(`query: "is:pr ${mine}:@me updated:>=2026-12-16T09:45:30Z sort:updated-desc", first: 100)`), query);
  }
  const changes = new Map<string, string>();
  const data: LogQueryData = {
    involved: page([null, {}, {url: 'https://github.com/Apache/Ozone/pull/1', updatedAt: 'a'}], 'cursor:100'),
    reviewed: page([{url: 'https://github.com/o/r/pull/2', updatedAt: 'b'}]),
    requested: page([])
  };
  const left = readLogPages(data, changes)!;
  assert.deepEqual(left, [{log: 'involved', after: 'cursor:100'}]);
  assert.deepEqual([...changes], [['https://github.com/apache/ozone/pull/1', 'a'], ['https://github.com/o/r/pull/2', 'b']]);
  const next = buildLogQuery('2026-12-16T09:45:30.123Z', left);
  assert.ok(next.includes('first: 100, after: "cursor:100")') && !next.includes('reviewed-by'), next);
  // Longer than what GitHub returns
  assert.equal(readLogPages({involved: page([], 'cursor:100', 1001)}, changes), undefined);
});

test('finished and idle pull requests are only read when the log has them', () => {
  const log = (updatedAt: string) => new Map([['https://github.com/apache/ozone/pull/11321', updatedAt]]);
  const none = new Map<string, string>();
  const soon = Date.parse(FETCHED);
  const idle = Date.parse(pr(11321).updatedAt) + 91 * 24 * 60 * 60 * 1000;
  const toReview = queued(pr(11321));
  const finished = queued(pr(11321), {finishedAt: FETCHED});
  const {updatedAt} = toReview.state!;

  // Those to review always, as checks and conflicts change by themselves, until 3 months without updates
  assert.equal(shouldRead(toReview, none, soon), true);
  assert.equal(shouldRead(toReview, none, idle - 2 * 24 * 60 * 60 * 1000), true);
  assert.equal(shouldRead(toReview, none, idle), false);
  assert.equal(shouldRead(finished, none, soon), false);
  for (const [entry, time] of [[toReview, idle], [finished, soon]] as const) {
    assert.equal(shouldRead(entry, log('2026-09-30T01:00:00Z'), time), true);
    // Found again because the pulls overlap
    assert.equal(shouldRead(entry, log(updatedAt), time), false);
    // Read seconds after it changed: GitHub may have added a mention since
    const state = {...entry.state!, fetchedAt: new Date(Date.parse(updatedAt) + 2000).toISOString()};
    assert.equal(shouldRead({...entry, state}, log(updatedAt), time), true);
    // Never read, or GitHub failed
    assert.equal(shouldRead({...entry, state: undefined}, none, time), true);
    assert.equal(shouldRead({...entry, state: {...state, error: 'Timeout'}}, none, time), true);
  }
  // Without a log, all but the idle ones
  assert.equal(shouldRead(finished, undefined, soon), true);
  assert.equal(shouldRead(finished, undefined, idle), false);
  assert.equal(shouldRead(toReview, undefined, idle), false);
});

test('only what changed is saved', () => {
  const node = pr(11321);
  const entry = queued(node);
  const read = (n: PRNode, at: string) => ({at, state: toPRState(n, me, at), title: n.title});
  const later = '2026-09-30T01:00:00Z';

  assert.equal(stateToSave(entry, read(node, later)), undefined);
  assert.deepEqual(stateToSave({...entry, state: undefined}, read(node, later)), {state: toPRState(node, me, later), title: undefined});
  assert.equal(stateToSave(entry, read({...node, title: 'Renamed'}, later))!.title, 'Renamed');
  // Some changes don't update it, e.g. conflicts with what was merged into its base branch
  assert.ok(stateToSave(entry, read({...node, mergeable: 'CONFLICTING'} as PRNode, later)));
});

test('a failure keeps what was known', () => {
  const entry = queued(pr(11314));
  const failed = {at: '2026-09-30T01:00:00Z', error: 'Timeout'};
  const saved = stateToSave(entry, failed)!.state;
  assert.deepEqual(saved, {...entry.state, error: 'Timeout'});
  // Once is enough
  assert.equal(stateToSave({...entry, state: saved}, failed), undefined);
  // Works again
  assert.equal(stateToSave({...entry, state: saved}, {at: FETCHED, state: entry.state!, title: entry.title!})!.state.error, undefined);
  // Never read
  const unread = stateToSave({...entry, state: undefined}, {...failed, error: 'x'.repeat(9000)})!.state;
  assert.equal(unread.error!.length, 500);
});

test('cache keys ignore the case of the repository', () => {
  assert.equal(prKey({repo: 'Apache/Ozone', number: 7}), prKey({repo: 'apache/ozone', number: 7}));
});
