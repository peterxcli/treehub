// The user's goals: what a plan means, what GitHub is asked for it, and how its lists are read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRST_GOALS_PAGES,
  MAX_COUNTED,
  NO_GOALS,
  buildGoalsQuery,
  buildLinksQuery,
  checkPlan,
  countByPhase,
  isOver,
  jiraOf,
  jiraSearch,
  linksOf,
  newPlan,
  nextPhase,
  paceAt,
  phaseAt,
  progressOf,
  readGoalsPages,
  readItems,
  readJira,
  readLinks,
  readRepos,
  scopeOf,
  spansOf,
  tickItem,
  type GoalsData,
  type Plan,
  type Progress
} from '../app/src/lib/goals.ts';

/** 90 days from December 7, in Taipei (8 hours ahead of UTC). */
const plan = (changes: Partial<Plan> = {}): Plan => ({
  title: 'First 90 days',
  start: '2026-12-07',
  utcOffset: 480,
  repos: ['apache/ozone', 'apache/ratis'],
  merged: 15,
  reviewed: 30,
  phases: [
    {title: '30 days', end: '2027-01-06', text: ''},
    {title: '', end: '2027-02-06', text: ''},
    {title: '90 days', end: '2027-03-06', text: ''}
  ],
  ...changes
});
const at = (iso: string) => Date.parse(iso);

test('the phases follow each other, on the days of where the plan was made', () => {
  const spans = spansOf(plan());
  assert.deepEqual(
    spans.map(({title, from, to, days}) => [title, new Date(from).toISOString(), new Date(to).toISOString(), days]),
    [
      ['30 days', '2026-12-06T16:00:00.000Z', '2027-01-06T16:00:00.000Z', 31],
      ['Phase 2', '2027-01-06T16:00:00.000Z', '2027-02-06T16:00:00.000Z', 31],
      ['90 days', '2027-02-06T16:00:00.000Z', '2027-03-06T16:00:00.000Z', 28]
    ]
  );
  assert.deepEqual(
    ['2026-12-06T15:59:59Z', '2026-12-06T16:00:00Z', '2027-01-06T16:00:00Z', '2027-03-06T15:59:59Z', '2027-03-06T16:00:00Z'].map((time) =>
      phaseAt(spans, at(time))
    ),
    [-1, 0, 1, 2, -1]
  );

  // What counts in each: the day ends where the plan was made
  const counted = ['2026-12-06T15:00:00Z', '2026-12-18T03:00:00Z', '2027-01-06T15:59:59Z', '2027-01-06T16:00:00Z', '2027-03-07T00:00:00Z'].map(
    (time, index) => ({repo: 'apache/ozone', number: index + 1, title: '', at: time})
  );
  assert.deepEqual(countByPhase(counted, spans), [2, 1, 0]);

  // The pace: every goal by the end of its phase, evenly
  const pace = (time: string) => Math.round(paceAt(spans, 15, at(time)) * 10) / 10;
  assert.deepEqual(
    ['2026-12-01T00:00:00Z', '2026-12-06T16:00:00Z', '2026-12-22T04:00:00Z', '2027-01-06T16:00:00Z', '2027-02-20T16:00:00Z', '2027-06-01T00:00:00Z'].map(pace),
    [0, 0, 7.5, 15, 37.5, 45]
  );
});

test('a new plan is 30 days from today, and a phase more is 30 days more', () => {
  const now = new Date(2026, 11, 7, 10).getTime();
  const made = newPlan(now);
  assert.deepEqual([made.start, made.phases.map((phase) => phase.end)], ['2026-12-07', ['2027-01-05']]);
  assert.equal(made.utcOffset, 0 - new Date(now).getTimezoneOffset());
  assert.equal(checkPlan(made), undefined);
  assert.equal(nextPhase(made).end, '2027-02-04');
  assert.equal(nextPhase({...made, phases: []}).end, '2027-01-05');
  assert.equal(spansOf(made)[0].days, 30);
});

test('a plan that makes no sense is not saved', () => {
  assert.equal(checkPlan(plan()), undefined);
  const phases = (...ends: string[]) => ({phases: ends.map((end) => ({title: '', end, text: ''}))});
  const problems: Array<[Partial<Plan>, RegExp]> = [
    [{start: ''}, /day the plan starts/],
    [{start: '2026-02-30'}, /day the plan starts/],
    [{phases: []}, /at least one phase/],
    [phases(...Array.from({length: 13}, (_, index) => `2027-01-${String(index + 1).padStart(2, '0')}`)), /at most 12 phases/],
    [phases('2026-12-06'), /"Phase 1" must end on the first day of the plan or later/],
    [phases('2026-12-07', '2026-12-07'), /"Phase 2" must end after the phase before it/],
    [phases('2026-12-31', 'soon'), /last day of "Phase 2"/],
    [{merged: -1}, /number from 0 to 999/],
    [{reviewed: 1.5}, /number from 0 to 999/],
    [{repos: ['apache/ozone', 'https://github.com/apache/ratis']}, /"https:\/\/github.com\/apache\/ratis" isn't a repository/],
    [{phases: [{title: '', end: '2027-01-06', text: 'é'.repeat(20000)}]}, /too long/]
  ];
  for (const [changes, problem] of problems) assert.match(checkPlan(plan(changes)) || '', problem, JSON.stringify(changes).slice(0, 80));
  // One day is a plan
  assert.equal(checkPlan(plan(phases('2026-12-07'))), undefined);
  assert.deepEqual(readRepos(' apache/ozone,apache/ratis\napache  apache/ozone '), ['apache/ozone', 'apache/ratis', 'apache']);
});

test('GitHub is asked for what was merged and reviewed during the plan, where it counts', () => {
  const query = buildGoalsQuery(plan({repos: ['apache/ozone', 'apache']}), 'octocat', FIRST_GOALS_PAGES);
  assert.ok(
    query.includes(
      'merged: search(type: ISSUE, query: "is:pr is:merged author:@me merged:2026-12-06T16:00:00Z..2027-03-06T16:00:00Z repo:apache/ozone user:apache sort:created-asc", first: 100)'
    ),
    query
  );
  assert.ok(
    query.includes(
      'reviewed: search(type: ISSUE, query: "is:pr reviewed-by:@me -author:@me updated:>=2026-12-06T16:00:00Z repo:apache/ozone user:apache sort:created-asc", first: 100)'
    ),
    query
  );
  assert.ok(query.includes('reviews(author: "octocat", last: 30)'), query);
  // Everywhere, and a page more of one of them
  const more = buildGoalsQuery(plan({repos: []}), 'octocat', [{search: 'reviewed', after: 'cursor'}]);
  assert.ok(more.includes('updated:>=2026-12-06T16:00:00Z sort:created-asc", first: 100, after: "cursor")'), more);
  assert.ok(!more.includes('merged: search'), more);
});

test('a pull request counts once, when it was merged, or first reviewed during the plan', () => {
  const pr = (number: number, fields: object) => ({number, title: `Title of ${number}`, repository: {nameWithOwner: 'apache/ozone'}, ...fields});
  const reviews = (...times: Array<string | null>) => ({reviews: {nodes: times.map((submittedAt) => ({submittedAt}))}});
  const data: GoalsData = {
    merged: {
      pageInfo: {hasNextPage: false},
      nodes: [pr(1, {mergedAt: '2026-12-18T03:00:00Z'}), pr(2, {mergedAt: '2026-12-06T15:59:59Z'}), null, {}]
    },
    reviewed: {
      pageInfo: {hasNextPage: true, endCursor: 'next'},
      nodes: [
        // Reviewed before the plan, and twice during it
        pr(3, reviews('2026-11-30T00:00:00Z', '2027-01-10T00:00:00Z', '2026-12-09T08:00:00Z')),
        // Only before it, though it changed since; only after it; and a review that isn't submitted
        pr(4, reviews('2026-12-01T00:00:00Z')),
        pr(5, reviews('2027-03-06T16:00:00Z')),
        pr(6, reviews(null)),
        pr(7, {title: `  ${'long '.repeat(40)}`, ...reviews('2026-12-07T00:00:00Z')})
      ]
    }
  };
  const progress: Progress = {scope: '', merged: [], reviewed: [], links: []};
  assert.deepEqual(readGoalsPages(data, plan(), progress), [{search: 'reviewed', after: 'next'}]);
  assert.deepEqual(progress.merged, [{repo: 'apache/ozone', number: 1, title: 'Title of 1', at: '2026-12-18T03:00:00Z'}]);
  assert.deepEqual(
    progress.reviewed.map(({number, at: time}) => [number, time]),
    [
      [3, '2026-12-09T08:00:00Z'],
      [7, '2026-12-07T00:00:00Z']
    ]
  );
  assert.equal(progress.reviewed[1].title.length, 80);
  assert.ok(progress.reviewed[1].title.endsWith('long…'));

  // No more than fits on the server
  const many: GoalsData = {
    merged: {
      pageInfo: {hasNextPage: false},
      nodes: Array.from({length: MAX_COUNTED + 5}, (_, index) => pr(index + 10, {mergedAt: '2026-12-18T03:00:00Z'}))
    }
  };
  readGoalsPages(many, plan(), progress);
  assert.equal(progress.merged.length, MAX_COUNTED);
});

test('the progress of a plan with other days or repositories is not its own', () => {
  const made = plan();
  const progress: Progress = {scope: scopeOf(made), merged: [], reviewed: [], links: []};
  assert.equal(scopeOf(made), '2026-12-07 2027-03-06 480 apache/ozone apache/ratis');
  assert.equal(scopeOf(plan({repos: ['Apache/Ratis', 'apache/ozone']})), scopeOf(made));
  assert.equal(progressOf({plan: made, version: 1, progress}), progress);
  // Ticking an item, or another goal, keeps it
  assert.equal(progressOf({plan: plan({merged: 20, title: 'Q1'}), version: 2, progress}), progress);
  for (const changes of [{start: '2026-12-08'}, {repos: ['apache/ozone']}, {utcOffset: 0}, {phases: [{title: '', end: '2027-03-07', text: ''}]}]) {
    assert.equal(progressOf({plan: plan(changes), version: 2, progress}), undefined, JSON.stringify(changes));
  }
  assert.equal(progressOf(NO_GOALS), undefined);

  // Nothing more can count once it was read after the plan, late enough for GitHub's search
  const goals = (checkedAt?: string) => ({plan: made, version: 1, progress, checkedAt});
  assert.equal(isOver(goals('2027-03-06T16:30:00Z')), false);
  assert.equal(isOver(goals('2027-03-06T17:00:01Z')), true);
  assert.equal(isOver(goals()), false);
  assert.equal(isOver({...goals('2027-06-01T00:00:00Z'), plan: plan({start: '2026-12-08'})}), false);
});

const TEXT = `A remark: December is short. See https://example.com/plan.
* Set up the tools (first week)
* [TEAM-12: \\[sync\\] Close the gaps](https://example.atlassian.net/browse/TEAM-12) with a colleague
  * [x] Wrap up the conditional requests
    * [https\\://issues.apache.org/jira/browse/HDDS-15638](https://issues.apache.org/jira/browse/HDDS-15638)
    * [https\\://github.com/apache/ozone/pull/10572](https://github.com/apache/ozone/pull/10572)
  * Other small gaps

1. [ ] Push the [design](https://github.com/apache/ozone-site/pull/608%20) scope, or https://github.com/apache/ozone/issues/7.
not a list`;

test('what to get done is a list whose items are ticked, with links', () => {
  const items = readItems(TEXT);
  assert.deepEqual(
    items.map(({line, depth, done, parts}) => [line, depth, done, parts.map((part) => (part.url ? `<${part.text}>` : part.text)).join('')]),
    [
      [0, 0, undefined, 'A remark: December is short. See <example.com/plan>.'],
      [1, 0, false, 'Set up the tools (first week)'],
      [2, 0, false, '<TEAM-12: [sync] Close the gaps> with a colleague'],
      [3, 1, true, 'Wrap up the conditional requests'],
      [4, 2, false, '<HDDS-15638>'],
      [5, 2, false, '<apache/ozone#10572>'],
      [6, 1, false, 'Other small gaps'],
      [8, 0, false, 'Push the <design> scope, or <apache/ozone#7>.'],
      [9, 0, undefined, 'not a list']
    ]
  );
  const links = items.flatMap((item) => item.parts.filter((part) => part.url).map((part) => [part.url, part.ref && `${part.ref.repo}#${part.ref.number}`]));
  assert.deepEqual(links, [
    ['https://example.com/plan', undefined],
    ['https://example.atlassian.net/browse/TEAM-12', undefined],
    ['https://issues.apache.org/jira/browse/HDDS-15638', undefined],
    ['https://github.com/apache/ozone/pull/10572', 'apache/ozone#10572'],
    ['https://github.com/apache/ozone-site/pull/608%20', 'apache/ozone-site#608'],
    ['https://github.com/apache/ozone/issues/7', 'apache/ozone#7']
  ]);

  // The text of a link may have brackets of its own
  assert.deepEqual(readItems('- [TEAM-12: [sync] Close the gaps](https://example.com/browse/TEAM-12), [a] [b](https://example.com/b)')[0].parts, [
    {text: 'TEAM-12: [sync] Close the gaps', url: 'https://example.com/browse/TEAM-12'},
    {text: ', [a] '},
    {text: 'b', url: 'https://example.com/b'}
  ]);

  // Ticking writes "[x]" in the text, and only there
  const lines = (text: string) => text.split('\n');
  const ticked = tickItem(TEXT, 1, true);
  assert.equal(lines(ticked)[1], '* [x] Set up the tools (first week)');
  assert.deepEqual(lines(ticked).filter((_, line) => line !== 1), lines(TEXT).filter((_, line) => line !== 1));
  assert.equal(lines(tickItem(TEXT, 3, false))[3], '  * [ ] Wrap up the conditional requests');
  assert.equal(lines(tickItem(TEXT, 8, true))[8].slice(0, 16), '1. [x] Push the ');
  assert.equal(tickItem(tickItem(TEXT, 6, true), 6, false), TEXT.replace('* Other small gaps', '* [ ] Other small gaps'));
  // Not an item
  assert.equal(tickItem(TEXT, 0, true), TEXT);
  assert.equal(tickItem(TEXT, 99, true), TEXT);
  assert.deepEqual(readItems(''), []);
});

test('the pull requests and issues a plan links to are read on GitHub, each once', () => {
  const made = plan({
    phases: [
      {title: '', end: '2027-01-06', text: TEXT},
      {title: '', end: '2027-02-06', text: '- https://github.com/Apache/Ozone/pull/10572/files and https://github.com/apache/ozone/pulls'}
    ]
  });
  const refs = linksOf(made);
  assert.deepEqual(refs.map(({repo, number}) => `${repo}#${number}`), ['Apache/Ozone#10572', 'apache/ozone-site#608', 'apache/ozone#7']);
  const query = buildLinksQuery(refs);
  assert.ok(query.includes('l1: repository(owner: "apache", name: "ozone-site") { issueOrPullRequest(number: 608) { ...Linked } }'), query);
  const found = (typename: string, state: string, isDraft?: boolean) => ({issueOrPullRequest: {__typename: typename, title: ' A title ', state, isDraft}});
  assert.deepEqual(readLinks(refs, {l0: found('PullRequest', 'MERGED', false), l1: found('PullRequest', 'OPEN', true), l2: found('Issue', 'CLOSED')}), [
    {repo: 'Apache/Ozone', number: 10572, title: 'A title', state: 'merged'},
    {repo: 'apache/ozone-site', number: 608, title: 'A title', state: 'draft'},
    {repo: 'apache/ozone', number: 7, title: 'A title', state: 'closed', issue: true}
  ]);
  // What GitHub can't read is left out
  assert.deepEqual(readLinks(refs, {l0: null, l1: {issueOrPullRequest: null}, l2: found('PullRequest', 'OPEN', false)}), [
    {repo: 'apache/ozone', number: 7, title: 'A title', state: 'open'}
  ]);
  assert.deepEqual(readLinks(refs, null), []);
  assert.deepEqual(linksOf(plan()), []);
});

test("the issues a plan links to in Apache's Jira are asked for at once: those not read yet, and those that changed", () => {
  const made = plan({
    phases: [
      {title: '', end: '2027-01-06', text: '- https://issues.apache.org/jira/browse/HDDS-15638, [the design](https://issues.apache.org/jira/browse/HDDS-15945)'},
      // Another Jira isn't read, nor what isn't an issue
      {title: '', end: '2027-02-06', text: '- https://issues.apache.org/jira/browse/HDDS-15638 https://example.atlassian.net/browse/TEAM-12\n- https://issues.apache.org/jira/projects/HDDS'}
    ]
  });
  assert.deepEqual(readItems(made.phases[0].text)[0].parts, [
    {text: 'HDDS-15638', url: 'https://issues.apache.org/jira/browse/HDDS-15638', jira: 'HDDS-15638'},
    {text: ', '},
    {text: 'the design', url: 'https://issues.apache.org/jira/browse/HDDS-15945', jira: 'HDDS-15945'}
  ]);
  const keys = jiraOf(made);
  assert.deepEqual(keys, ['HDDS-15638', 'HDDS-15945']);
  // Nothing was read yet: all of them
  const noon = Date.parse('2026-12-19T12:00:00Z');
  assert.equal(
    jiraSearch(keys, NO_GOALS, noon),
    '/rest/api/2/search?jql=key+in+%28HDDS-15638%2CHDDS-15945%29&fields=summary%2Cstatus%2Cresolution&maxResults=2&validateQuery=false'
  );
  // Read half an hour ago: what changed since, and during the hour before
  const known = (key: string) => ({key, title: '', status: 'Open', category: 'new'});
  const jql = (read: string[], checkedAt: string) =>
    new URLSearchParams(jiraSearch(keys, {...NO_GOALS, issues: read.map(known), issuesCheckedAt: checkedAt}, noon).split('?')[1]).get('jql');
  assert.equal(jql(keys, '2026-12-19T11:30:00Z'), '(key in (HDDS-15638,HDDS-15945) AND updated >= -90m)');
  // ... to the minute before; and with a clock behind the one of the browser that read them last
  assert.equal(jql(keys, '2026-12-19T11:30:20Z'), '(key in (HDDS-15638,HDDS-15945) AND updated >= -90m)');
  assert.equal(jql(keys, '2026-12-19T14:00:00Z'), '(key in (HDDS-15638,HDDS-15945) AND updated >= -1m)');
  // One of them wasn't read yet; one that was read isn't linked to anymore
  assert.equal(jql(['HDDS-15638', 'HDDS-7'], '2026-12-19T11:30:00Z'), 'key in (HDDS-15945) OR (key in (HDDS-15638) AND updated >= -90m)');
  const status = (name: string, key: string) => ({name, statusCategory: {key}});
  assert.deepEqual(
    readJira({
      issues: [
        {key: 'HDDS-15945', fields: {summary: ' Support S3 Object Lock ', status: status('Patch Available', 'indeterminate'), resolution: null}},
        {key: 'HDDS-15638', fields: {summary: 'Conditional DeleteObjects', status: status('Resolved', 'done'), resolution: {name: 'Fixed'}}}
      ]
    }),
    [
      {key: 'HDDS-15945', title: 'Support S3 Object Lock', status: 'Patch Available', category: 'indeterminate'},
      {key: 'HDDS-15638', title: 'Conditional DeleteObjects', status: 'Resolved', category: 'done', resolution: 'Fixed'}
    ]
  );
  assert.deepEqual(readJira({}), []);
  assert.deepEqual(jiraOf(plan()), []);
});
