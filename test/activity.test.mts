// The user's activity: from GitHub's events to what the dashboard shows of each day.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyDetails,
  buildAskedQuery,
  buildDetailsQuery,
  detailRequests,
  fitEntry,
  groupSubjects,
  labelOf,
  ownCommits,
  readAskedPages,
  readDetails,
  readEvents,
  summarize,
  type ActivityEntry,
  type AskedData,
  type CommitNode,
  type DetailNode,
  type GitHubEvent
} from '../app/src/lib/activity.ts';

const ME = 'octocat';
const FORK = 'octocat/tools';
const MAIN = 'octo-org/tools';

let lastId = 100;
/** An event of the user, at an hour and minute of a day. */
function event(type: string, clock: string, payload: object, repo = MAIN): GitHubEvent {
  return {id: String(++lastId), type, created_at: `2026-12-17T${clock}:00Z`, repo: {name: repo}, payload};
}
const push = (clock: string, branch: string, before: string, head: string, repo = FORK) =>
  event('PushEvent', clock, {ref: `refs/heads/${branch}`, before, head}, repo);
const pullRequest = (clock: string, action: string, number: number, head?: object) =>
  event('PullRequestEvent', clock, {action, number, pull_request: {number, head}});
const review = (clock: string, id: number, state: string, number = 7) =>
  event('PullRequestReviewEvent', clock, {
    action: 'created',
    review: {id, state, html_url: `https://github.com/${MAIN}/pull/${number}#pullrequestreview-${id}`},
    pull_request: {number}
  });
const codeComment = (clock: string, id: number, reviewId: number | null, replyTo?: number, number = 7) =>
  event('PullRequestReviewCommentEvent', clock, {
    action: 'created',
    comment: {id, pull_request_review_id: reviewId, in_reply_to_id: replyTo, html_url: `https://github.com/${MAIN}/pull/${number}#discussion_r${id}`},
    pull_request: {number}
  });

const commit = (oid: string, title: string, committer: string | null = ME, author: string | null = committer, clock = '08:00'): CommitNode => ({
  oid,
  messageHeadline: title,
  committedDate: `2026-12-17T${clock}:00Z`,
  author: {user: author ? {login: author} : null},
  committer: {user: committer ? {login: committer} : null}
});

const entriesOf = (events: GitHubEvent[], details = new Map<string, DetailNode>()) =>
  applyDetails(readEvents(events, new Set(), 0), details, ME);
/** Entries in a line each: the time, where, and what the dashboard says. */
const told = (entries: ActivityEntry[]) =>
  entries.map((entry) => `${entry.at.slice(11, 16)} ${entry.repo}${entry.number ? `#${entry.number}` : ''} ${labelOf(entry)}`);

test('the events of a user become entries, the oldest first', () => {
  const events = [
    event('ReleaseEvent', '09:30', {action: 'published', release: {name: '', tag_name: 'v2.0', html_url: 'https://github.com/octo-org/tools/releases/v2.0'}}),
    event('IssuesEvent', '09:20', {action: 'opened', issue: {number: 3, title: 'It breaks', html_url: 'https://github.com/octo-org/tools/issues/3'}}),
    event('IssueCommentEvent', '09:10', {action: 'created', issue: {number: 3, title: 'It breaks'}, comment: {html_url: 'c1'}}),
    event('IssueCommentEvent', '09:05', {action: 'created', issue: {number: 7, title: 'Fix it', pull_request: {}}, comment: {html_url: 'c2'}}),
    pullRequest('09:04', 'closed', 8),
    pullRequest('09:03', 'merged', 7),
    pullRequest('09:02', 'labeled', 7),
    pullRequest('09:01', 'opened', 7),
    event('CreateEvent', '09:00', {ref: 'v2.0', ref_type: 'tag'}),
    event('DeleteEvent', '08:59', {ref: 'old', ref_type: 'branch'}),
    event('WatchEvent', '08:58', {action: 'started'}),
    event('ForkEvent', '08:57', {forkee: {full_name: FORK, html_url: `https://github.com/${FORK}`}}),
    event('PushEvent', '08:56', {ref: 'refs/tags/v2.0', before: 'a', head: 'b'}),
    // Not as GitHub documents it: left out, without losing the others
    event('PullRequestReviewEvent', '08:55', {action: 'created'})
  ];
  assert.deepEqual(told(entriesOf(events)), [
    '08:57 octo-org/tools Forked it to octocat/tools',
    '09:00 octo-org/tools Created the tag v2.0',
    '09:01 octo-org/tools#7 Opened the pull request',
    '09:03 octo-org/tools#7 Merged it',
    '09:04 octo-org/tools#8 Closed it',
    '09:05 octo-org/tools#7 Commented',
    '09:10 octo-org/tools#3 Commented',
    '09:20 octo-org/tools#3 Opened the issue',
    '09:30 octo-org/tools Published the release v2.0'
  ]);
  const [, , , , , onPull, onIssue] = entriesOf(events);
  assert.deepEqual([onPull.issue, onPull.title, onIssue.issue], [undefined, 'Fix it', true]);
  assert.deepEqual(groupSubjects([onPull, onIssue]).map((subject) => subject.url), [
    'https://github.com/octo-org/tools/pull/7',
    'https://github.com/octo-org/tools/issues/3'
  ]);
});

test('events read before, or from before the activity was cleared, are left out', () => {
  const events = [pullRequest('09:02', 'opened', 2), pullRequest('09:01', 'opened', 1), pullRequest('09:00', 'opened', 3)];
  const seen = new Set([`event:${events[0].id}`]);
  const from = Date.parse('2026-12-17T09:01:00Z');
  // GitHub may list an event twice, on two pages
  const lookups = readEvents([...events, events[1]], seen, from);
  assert.deepEqual(lookups.map(({entry}) => entry.number), [1]);
  assert.equal(lookups[0].entry.id, `event:${events[1].id}`);
});

test('comments on the code count with their review', () => {
  const events = [
    review('10:00', 1, 'commented'),
    // Written before the review was submitted: GitHub dates them then
    codeComment('09:10', 11, 1),
    codeComment('09:20', 12, 1, 5),
    review('10:05', 2, 'approved'),
    review('10:10', 3, 'changes_requested', 8),
    codeComment('10:10', 31, 3, undefined, 8),
    // Each answer is a review of its own
    review('10:20', 4, 'commented'),
    codeComment('10:20', 41, 4, 11),
    // Not a review GitHub tells of: an edit of one
    event('PullRequestReviewEvent', '10:21', {action: 'updated', review: {id: 4, state: 'commented'}, pull_request: {number: 7}}),
    // Without their review, e.g. it was read before: together
    codeComment('10:30', 51, 5),
    codeComment('10:31', 52, 5),
    codeComment('10:40', 61, null, 51)
  ];
  const entries = entriesOf(events);
  assert.deepEqual(told(entries), [
    '10:00 octo-org/tools#7 Reviewed with 2 comments',
    '10:05 octo-org/tools#7 Approved',
    '10:10 octo-org/tools#8 Requested changes with 1 comment',
    '10:20 octo-org/tools#7 Replied to 1 comment',
    '10:31 octo-org/tools#7 Commented on the code 2 times',
    '10:40 octo-org/tools#7 Replied to 1 comment'
  ]);
  // One comment is where to look; else the review
  assert.match(entries[0].url, /#pullrequestreview-1$/);
  assert.match(entries[2].url, /#discussion_r31$/);
  assert.match(entries[4].url, /#discussion_r52$/);
  assert.equal(entries[4].id, `event:${events[9].id}`);
  assert.deepEqual(summarize(entries), ['3 reviews', '7 comments']);

  // The comments read with their review aren't counted again once it was read
  const seen = new Set(events.slice(0, 2).map(({id}) => `event:${id}`));
  assert.deepEqual(told(applyDetails(readEvents(events.slice(0, 3), seen, 0), new Map(), ME)), [
    '09:20 octo-org/tools#7 Replied to 1 comment'
  ]);
});

test('the commits of a push are those of the user since the branch was', () => {
  const pushed = push('11:00', 'fix', 'c1', 'c3');
  const [lookup] = readEvents([pushed], new Set(), 0);
  const requests = detailRequests([lookup, lookup]);
  assert.deepEqual(requests, [{type: 'push', key: 'push:octocat/tools@c3', repo: FORK, head: 'c3'}]);
  const pulls = {nodes: [{number: 7, title: 'Fix it', headRefName: 'fix', repository: {nameWithOwner: MAIN}}]};
  const read = (nodes: CommitNode[], ofPulls = pulls) => {
    const details = new Map<string, DetailNode>();
    readDetails(requests, {d0: {object: {associatedPullRequests: ofPulls, history: {nodes}}}}, details);
    return applyDetails([lookup], details, ME);
  };

  // Of the pull request of the branch, in the repository it was forked from
  const [entry] = read([commit('c3', 'Third'), commit('c2', 'Second'), commit('c1', 'First'), commit('c0', 'Before')]);
  assert.deepEqual(told([entry]), ['11:00 octo-org/tools#7 Pushed 2 commits']);
  assert.deepEqual(entry.commits, [{oid: 'c3', title: 'Third'}, {oid: 'c2', title: 'Second'}]);
  assert.deepEqual([entry.title, entry.branch, entry.url], ['Fix it', 'fix', 'https://github.com/octocat/tools/compare/c1...c3']);

  // Merging the main branch brings the commits of others along, and buries where the branch was
  const merged = read([commit('c3', 'Merge main into fix'), commit('m2', 'Theirs', 'hubot'), commit('m1', 'Merged on GitHub', null, 'hubot')]);
  assert.deepEqual(told(merged), ['11:00 octo-org/tools#7 Pushed 1 commit']);
  // Written by the user and committed by GitHub: a change made there
  assert.equal(read([commit('c3', 'Apply a suggestion', null, ME), commit('m1', 'Theirs', null, 'hubot')])[0].commitCount, 1);
  // Nobody GitHub knows: the user's email may not be of their account
  assert.equal(read([commit('c3', 'Mine?', null), commit('c1', 'First')])[0].commitCount, 1);
  // Only commits of others, e.g. a fork brought up to date: not something the user did
  assert.deepEqual(read([commit('c3', 'Theirs', 'hubot'), commit('c1', 'First')]), []);
  // More of them than were read
  const many = read(Array.from({length: 30}, (_, index) => commit(`n${index}`, `Commit ${index}`)));
  assert.deepEqual(told(many), ['11:00 octo-org/tools#7 Pushed 30+ commits']);
  assert.equal(many[0].commits!.length, 20);

  // A commit that was merged with another pull request doesn't make the branch part of it
  const [own] = read([commit('c3', 'Third'), commit('c1', 'First')], {nodes: [{...pulls.nodes[0], headRefName: 'other'}]});
  assert.deepEqual(told([own]), ['11:00 octocat/tools Pushed 1 commit to fix']);
  // GitHub doesn't have the commit anymore: the push stays, without its commits
  assert.deepEqual(told(applyDetails([lookup], new Map(), ME)), ['11:00 octocat/tools Pushed commits to fix']);
  assert.deepEqual(ownCommits([], ME), []);
});

test('the commits of a new branch are those it has more than the default one', () => {
  const created = (clock: string, branch: string) => event('CreateEvent', clock, {ref: branch, ref_type: 'branch'}, FORK);
  const head = (branch: string, sha: string) => ({ref: branch, sha, repo: {url: 'https://api.github.com/repos/Octocat/Tools'}});
  const events = [
    created('12:00', 'one'),
    // From where it was before the user's next push, rather than from the head of its pull request, which is as it is now
    pullRequest('12:10', 'opened', 8, head('one', 'a3')),
    push('12:30', 'one', 'a1', 'a2'),
    push('12:40', 'one', 'a2', 'a3'),
    created('12:00', 'two'),
    // Else from the head of its pull request
    pullRequest('12:10', 'opened', 9, head('two', 'b1')),
    pullRequest('12:11', 'opened', 10, head('other', 'x')),
    // Else from where it is now
    created('12:00', 'three'),
    push('11:00', 'three', 'old', 'older'),
    event('CreateEvent', '12:00', {ref: null, ref_type: 'repository'}, FORK)
  ];
  const lookups = readEvents(events, new Set(), 0).filter(({created: branch}) => branch);
  assert.deepEqual(lookups.map(({created: branch}) => branch!.head), ['a1', 'b1', 'three']);

  const requests = detailRequests(lookups);
  const details = new Map<string, DetailNode>();
  readDetails(
    requests,
    {
      // The oldest first
      d0: {object: {}, defaultBranchRef: {compare: {commits: {totalCount: 40, nodes: [commit('u1', 'Theirs', 'hubot'), commit('a0', 'Mine'), commit('a1', 'Mine too')]}}}},
      d1: {
        object: {associatedPullRequests: {nodes: [{number: 9, title: 'Two', headRefName: 'two', repository: {nameWithOwner: MAIN}}]}},
        // Only what it had when it was created: someone else pushed the rest to it since, or GitHub doesn't list the push yet
        defaultBranchRef: {compare: {commits: {totalCount: 3, nodes: [commit('b0', 'Then', ME, ME, '11:59'), commit('b1', 'Later', ME, ME, '12:05'), commit('b2', 'Much later', ME, ME, '14:00')]}}}
      },
      // The branch is gone
      d2: null
    },
    details
  );
  const entries = applyDetails(lookups, details, ME);
  assert.deepEqual(told(entries), [
    '12:00 octocat/tools Created the branch one with 2 commits',
    '12:00 octo-org/tools#9 Created the branch two with 1 commit',
    '12:00 octocat/tools Created the branch three'
  ]);
  assert.deepEqual(entries.map(({commits}) => commits && commits.map(({oid}) => oid)), [['a1', 'a0'], ['b0'], undefined]);
  assert.deepEqual(told(entriesOf([events[9]])), ['12:00 octocat/tools Created the repository']);
});

test('one query reads what several entries miss', () => {
  const lookups = readEvents(
    [push('11:00', 'fix', 'c1', 'c3'), pullRequest('11:01', 'opened', 7), review('11:02', 1, 'approved'), event('CreateEvent', '11:03', {ref: 'a"b', ref_type: 'branch'})],
    new Set(),
    0
  );
  const requests = detailRequests(lookups);
  // The pull request once, for both of its entries
  assert.deepEqual(requests.map(({type}) => type), ['push', 'pull', 'created']);
  const query = buildDetailsQuery(requests);
  assert.match(query, /d0: repository\(owner: "octocat", name: "tools"\) \{ object\(expression: "c3"\)/);
  assert.match(query, /d1: repository\(owner: "octo-org", name: "tools"\) \{ pullRequest\(number: 7\) \{ title \} \}/);
  assert.match(query, /compare\(headRef: "a\\"b"\) \{ commits\(last: 30\)/);
  assert.equal(query.match(/^fragment /gm)!.length, 2);
  // GitHub refuses a fragment that isn't used
  assert.doesNotMatch(buildDetailsQuery([requests[1]]), /fragment/);

  const details = new Map<string, DetailNode>();
  readDetails(requests, {d1: {pullRequest: {title: 'Fix it'}}}, details);
  assert.deepEqual(applyDetails(lookups, details, ME).map(({title}) => title), [undefined, 'Fix it', 'Fix it', undefined]);
});

test('reviews asked of the user by others', () => {
  const since = Date.parse('2026-12-17T08:00:00Z');
  const query = buildAskedQuery(since, [{search: 'requested'}, {search: 'reviewed', after: 'cursor'}]);
  assert.match(query, /requested: search\(type: ISSUE, query: "is:pr review-requested:@me updated:>=2026-12-17T08:00:00Z sort:updated-desc", first: 50\)/);
  assert.match(query, /reviewed: search\(.*reviewed-by:@me.*, after: "cursor"\)/);

  const asked = (id: string, clock: string, by: string | null, of = ME) => ({
    id,
    createdAt: `2026-12-17T${clock}:00Z`,
    actor: by ? {login: by} : null,
    requestedReviewer: {login: of}
  });
  const pr = {number: 7, title: 'Fix it', url: 'https://github.com/octo-org/tools/pull/7', repository: {nameWithOwner: MAIN}};
  const data: AskedData = {
    requested: {
      pageInfo: {hasNextPage: true, endCursor: 'next'},
      nodes: [
        {
          ...pr,
          timelineItems: {
            nodes: [
              asked('RRE_1', '07:00', 'hubot'),
              asked('RRE_2', '09:00', 'hubot'),
              asked('RRE_3', '09:01', 'hubot', 'monalisa'),
              // The user took the review on themselves
              asked('RRE_4', '09:02', 'Octocat'),
              // A team
              {id: 'RRE_5', createdAt: '2026-12-17T09:03:00Z', actor: {login: 'hubot'}, requestedReviewer: {}},
              asked('RRE_6', '09:04', null),
              null
            ]
          }
        },
        null,
        {}
      ]
    },
    // Reviewed since: the same request, found again
    reviewed: {pageInfo: {hasNextPage: false}, nodes: [{...pr, timelineItems: {nodes: [asked('RRE_2', '09:00', 'hubot')]}}]}
  };
  const entries = new Map<string, ActivityEntry>();
  assert.deepEqual(readAskedPages(data, ME, since, entries), [{search: 'requested', after: 'next'}]);
  assert.deepEqual([...entries.keys()], ['asked:RRE_2', 'asked:RRE_6']);
  assert.deepEqual(told([...entries.values()]), [
    '09:00 octo-org/tools#7 hubot asked for your review',
    '09:04 octo-org/tools#7 Your review was asked for'
  ]);
});

test('a day is shown by pull request, with a summary', () => {
  const entry = (kind: ActivityEntry['kind'], more: Partial<ActivityEntry> = {}): ActivityEntry => ({
    id: `event:${++lastId}`,
    at: '2026-12-17T09:00:00Z',
    kind,
    repo: MAIN,
    url: 'https://github.com/',
    ...more
  });
  const reply = () => entry('review', {number: 7, state: 'commented', comments: 1, replies: 1});
  // The latest first, as listed
  const day = [
    reply(),
    entry('push', {repo: 'Octo-Org/Tools', number: 7, title: 'Fix it', commitCount: 2}),
    reply(),
    reply(),
    entry('review_comment', {number: 7, comments: 2, replies: 2}),
    entry('review', {number: 7, state: 'commented', comments: 3, replies: 1}),
    entry('push', {branch: 'main', commitCount: 1}),
    entry('pr_opened', {number: 8}),
    entry('issue_closed', {number: 3, issue: true, title: 'It breaks'}),
    entry('commit_comment', {name: 'abc1234'}),
    entry('review_requested', {number: 9, by: 'hubot'})
  ];
  const subjects = groupSubjects(day);
  assert.deepEqual(subjects.map(({repo, number, title}) => `${repo}#${number || ''} ${title || ''}`), [
    'octo-org/tools#7 Fix it',
    'octo-org/tools# ',
    'octo-org/tools#8 ',
    'octo-org/tools#3 It breaks',
    'octo-org/tools#9 '
  ]);
  // Answers one after the other are one line
  assert.deepEqual(subjects[0].entries.map(labelOf), ['Replied to 1 comment', 'Pushed 2 commits', 'Replied to 4 comments', 'Reviewed with 3 comments']);
  assert.equal(subjects[0].entries[2].id, day[2].id);
  assert.deepEqual(subjects[1].entries.map(labelOf), ['Pushed 1 commit to main', 'Commented on the commit abc1234']);
  assert.deepEqual(summarize(day), ['3 commits', '1 pull request opened', '1 review', '9 comments', '1 review request']);
  assert.deepEqual(summarize([]), []);
});

test('an entry fits in what the server keeps of it', () => {
  const commits = Array.from({length: 20}, (_, index) => ({oid: String(index).repeat(40).slice(0, 40), title: '測'.repeat(100)}));
  const fitted = fitEntry({id: 'event:1', at: '2026-12-17T09:00:00Z', kind: 'push', repo: MAIN, url: 'u', title: ` ${'t'.repeat(300)} `, commits, commitCount: 20});
  assert.ok(new TextEncoder().encode(JSON.stringify(fitted)).length <= 3800);
  assert.ok(fitted.commits!.length > 5 && fitted.commits!.length < 20);
  assert.deepEqual([fitted.title!.length, fitted.commitCount], [200, 20]);
});
