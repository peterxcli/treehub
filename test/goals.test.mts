// The user's goals: what a plan means, what GitHub is asked for it, and how its lists are read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASKED,
  FIRST_GOALS_PAGES,
  MAX_COUNTED,
  MAX_ISSUES,
  MAX_LINKS,
  NO_GOALS,
  buildGoalsQuery,
  buildLinksQuery,
  checkPlan,
  cloudIssue,
  cloudSearch,
  countByPhase,
  devKinds,
  devPulls,
  devSummary,
  hasAll,
  isOver,
  issueOf,
  issueUrl,
  issuesFor,
  jiraOf,
  jiraSearch,
  keyOf,
  linkedOf,
  linksOf,
  newPlan,
  nextPhase,
  paceAt,
  phaseAt,
  progressOf,
  pullNumber,
  pullOf,
  pullRefs,
  pullsDue,
  pullsOf,
  readDevPulls,
  readGoalsPages,
  readItems,
  readJira,
  readLinks,
  readParts,
  readRemoteLinks,
  readRepos,
  readTyped,
  refsFor,
  remoteLinks,
  scopeOf,
  signOf,
  siteOf,
  spansOf,
  subtasksOf,
  writeParts,
  type GoalsData,
  type JiraIssue,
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
    {id: 'p1', title: '30 days', end: '2027-01-06'},
    {id: 'p2', title: '', end: '2027-02-06'},
    {id: 'p3', title: '90 days', end: '2027-03-06'}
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

test('a new plan is 30 days from today, and a phase more is 30 days more, each with a list of its own', () => {
  const now = new Date(2026, 11, 7, 10).getTime();
  const made = newPlan(now);
  assert.deepEqual([made.start, made.phases.map((phase) => phase.end)], ['2026-12-07', ['2027-01-05']]);
  assert.equal(made.utcOffset, 0 - new Date(now).getTimezoneOffset());
  assert.equal(checkPlan(made), undefined);
  assert.equal(nextPhase(made).end, '2027-02-04');
  assert.equal(nextPhase({...made, phases: []}).end, '2027-01-05');
  assert.equal(spansOf(made)[0].days, 30);

  // A phase names its list, which isn't in the plan: no two the same, in this plan or another
  const ids = [made.phases[0], nextPhase(made), nextPhase(made), newPlan(now).phases[0]].map((phase) => phase.id);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}$/);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(Object.keys(made.phases[0]).sort(), ['end', 'id', 'title']);
  assert.deepEqual(Object.keys(nextPhase(made)).sort(), ['end', 'id', 'title']);
});

test('a plan that makes no sense is not saved', () => {
  assert.equal(checkPlan(plan()), undefined);
  const phases = (...ends: string[]) => ({phases: ends.map((end, index) => ({id: `p${index + 1}`, title: '', end}))});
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
    [{phases: [{id: 'p1', title: 'é'.repeat(20000), end: '2027-01-06'}]}, /too long to save\. Please shorten its names/],
    // ... with the list of a plan from before the lists were a document
    [{phases: [{id: 'p1', title: '', end: '2027-01-06', text: 'é'.repeat(20000)}]}, /too long/]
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
  assert.equal(progressOf({...NO_GOALS, plan: made, version: 1, progress}), progress);
  // Another goal or another name keeps it
  assert.equal(progressOf({...NO_GOALS, plan: plan({merged: 20, title: 'Q1'}), version: 2, progress}), progress);
  for (const changes of [{start: '2026-12-08'}, {repos: ['apache/ozone']}, {utcOffset: 0}, {phases: [{id: 'p1', title: '', end: '2027-03-07'}]}]) {
    assert.equal(progressOf({...NO_GOALS, plan: plan(changes), version: 2, progress}), undefined, JSON.stringify(changes));
  }
  assert.equal(progressOf(NO_GOALS), undefined);

  // Nothing more can count once it was read after the plan, late enough for GitHub's search
  const goals = (checkedAt?: string) => ({...NO_GOALS, plan: made, version: 1, progress, checkedAt});
  assert.equal(isOver(goals('2027-03-06T16:30:00Z')), false);
  assert.equal(isOver(goals('2027-03-06T17:00:01Z')), true);
  assert.equal(isOver(goals()), false);
  assert.equal(isOver({...goals('2027-06-01T00:00:00Z'), plan: plan({start: '2026-12-08'})}), false);
});

const TEXT = `A remark: December is short. See https://example.com/plan.
* [ ] Set up the tools (first week)
* [ ] [TEAM-12: \\[sync\\] Close the gaps](https://example.atlassian.net/browse/TEAM-12) with a colleague
  * [x] Wrap up the conditional requests
    * [ ] [https\\://issues.apache.org/jira/browse/HDDS-15638](https://issues.apache.org/jira/browse/HDDS-15638)
    * [ ] [https\\://github.com/apache/ozone/pull/10572](https://github.com/apache/ozone/pull/10572)
  * Other small gaps

1. [ ] Push the [design](https://github.com/apache/ozone-site/pull/608%20) scope, or https://github.com/apache/ozone/issues/7.
not a list`;

test('what to get done reads from text as a list of items and remarks, with links', () => {
  const items = readItems(TEXT);
  assert.deepEqual(
    items.map(({depth, done, parts}) => [depth, done, parts.map((part) => (part.url ? `<${part.text}>` : part.text)).join('')]),
    [
      [0, undefined, 'A remark: December is short. See <example.com/plan>.'],
      [0, false, 'Set up the tools (first week)'],
      [0, false, '<TEAM-12: [sync] Close the gaps> with a colleague'],
      [1, true, 'Wrap up the conditional requests'],
      [2, false, '<HDDS-15638>'],
      [2, false, '<apache/ozone#10572>'],
      // Without a checkbox: a bullet of the list, not something to tick
      [1, undefined, 'Other small gaps'],
      [0, false, 'Push the <design> scope, or <apache/ozone#7>.'],
      [0, undefined, 'not a list']
    ]
  );
  assert.deepEqual(items.map(({kind}) => kind || '').join(), ',,,,,,bullet,,');
  // What a link is to: a pull request or an issue on GitHub, an issue in Jira, or neither
  const told = ({repo, number}: {repo: string; number: number}) => `${repo}#${number}`;
  const links = items.flatMap((item) => item.parts.flatMap(({url}) => (url ? [[url, pullOf(url) && told(pullOf(url)!), issueOf(url)]] : [])));
  assert.deepEqual(links, [
    ['https://example.com/plan', undefined, undefined],
    ['https://example.atlassian.net/browse/TEAM-12', undefined, 'example.atlassian.net/TEAM-12'],
    ['https://issues.apache.org/jira/browse/HDDS-15638', undefined, 'HDDS-15638'],
    ['https://github.com/apache/ozone/pull/10572', 'apache/ozone#10572', undefined],
    ['https://github.com/apache/ozone-site/pull/608%20', 'apache/ozone-site#608', undefined],
    ['https://github.com/apache/ozone/issues/7', 'apache/ozone#7', undefined]
  ]);
  // A part is its text, and its address when it is a link: nothing else
  assert.deepEqual(items[4], {depth: 2, done: false, parts: [{text: 'HDDS-15638', url: 'https://issues.apache.org/jira/browse/HDDS-15638'}]});
  assert.deepEqual([pullOf(undefined), pullOf(''), issueOf(undefined), issueOf('HDDS-15638')], [undefined, undefined, undefined, undefined]);
  assert.equal(issueOf(issueUrl('HDDS-15638')), 'HDDS-15638');
  // An issue is named by its key in Apache's Jira, and after its site in Jira Cloud: the same however the site is written
  const cloud = issueOf('https://Example.atlassian.net/browse/TEAM-12?focusedCommentId=1')!;
  assert.deepEqual([cloud, siteOf(cloud), keyOf(cloud), issueUrl(cloud)], ['example.atlassian.net/TEAM-12', 'example.atlassian.net', 'TEAM-12', 'https://example.atlassian.net/browse/TEAM-12']);
  assert.deepEqual([siteOf('HDDS-15638'), keyOf('HDDS-15638')], ['', 'HDDS-15638']);
  for (const not of ['http://example.atlassian.net/browse/TEAM-12', 'https://example.atlassian.net/browse/team-12', 'https://example.atlassian.net.evil.example/browse/TEAM-12', 'https://jira.example.com/browse/TEAM-12', 'https://example.atlassian.net/browse/TEAM-12a']) {
    assert.equal(issueOf(not), undefined, not);
  }

  // The text of a link may have brackets of its own
  assert.deepEqual(readItems('- [TEAM-12: [sync] Close the gaps](https://example.com/browse/TEAM-12), [a] [b](https://example.com/b)')[0].parts, [
    {text: 'TEAM-12: [sync] Close the gaps', url: 'https://example.com/browse/TEAM-12'},
    {text: ', [a] '},
    {text: 'b', url: 'https://example.com/b'}
  ]);
  assert.deepEqual(readItems(''), []);
});

test('a link says something of its address after it, which is kept with it', () => {
  const url = 'https://github.com/apache/ozone/blob/3792efc/hadoop-ozone/src/test/java/TestUpload.java#L116';
  const text = `Link the PR and its [unit test](${url} "TestUpload.testIfMatchMissingKey").`;
  assert.deepEqual(readParts(text), [{text: 'Link the PR and its '}, {text: 'unit test', url, title: 'TestUpload.testIfMatchMissingKey'}, {text: '.'}]);
  assert.equal(writeParts(readParts(text)), text);
  // Between quotes of either kind, or brackets; with spaces around, and none of it when it says nothing
  for (const [written, title] of [
    [`[a](${url} 'one two')`, 'one two'],
    [`[a](${url} (one two))`, 'one two'],
    [`[a]( <${url}>   "  one two "  )`, 'one two'],
    [`[a](${url} "")`, undefined],
    [`[a](${url})`, undefined]
  ] as const) {
    assert.deepEqual(readParts(written), [{text: 'a', url, ...(title ? {title} : {})}], written);
  }
  // What would end it is escaped, and comes back
  const quoted = readParts(String.raw`[a](${url} "say \"hi\" to C:\\tmp")`);
  assert.deepEqual(quoted, [{text: 'a', url, title: String.raw`say "hi" to C:\tmp`}]);
  assert.deepEqual(readParts(writeParts(quoted)), quoted);
  // With the text of the link as it shows: all of it has the title, and a link without text shows as its address does
  assert.deepEqual(readParts(`**[the \x60test\x60](${url} "T.t")**`), [
    {text: 'the ', url, title: 'T.t', bold: true},
    {text: 'test', url, title: 'T.t', bold: true, code: true}
  ]);
  assert.deepEqual(readParts('[](https://github.com/apache/ozone/pull/7 "The fix")'), [{text: 'apache/ozone#7', url: 'https://github.com/apache/ozone/pull/7', title: 'The fix'}]);
  // As typed in the editor too, where nothing is escaped
  assert.deepEqual(readTyped(`see [a](${url} "T.t")`), [{text: 'see '}, {text: 'a', url, title: 'T.t'}]);
  // Not a title: the address is a link by itself, and the rest is text
  assert.deepEqual(readParts('[a](https://example.com/b "no end)'), [{text: '[a]('}, {text: 'example.com/b', url: 'https://example.com/b'}, {text: ' "no end)'}]);
  // In a list, with the rest of the line
  assert.deepEqual(readItems(`- [ ] Its [test](${url} "T.t") passes`)[0], {depth: 0, done: false, parts: [{text: 'Its '}, {text: 'test', url, title: 'T.t'}, {text: ' passes'}]});
});

test('the pull requests and issues that lists link to are read on GitHub, each once', () => {
  const lists = [TEXT, '- https://github.com/Apache/Ozone/pull/10572/files and https://github.com/apache/ozone/pulls'];
  const refs = linksOf(lists.flatMap(readItems));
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
  assert.deepEqual(linksOf([]), []);
  assert.deepEqual(linksOf(readItems('- Nothing to read: https://example.com/plan')), []);
  // No more than GitHub is asked about for a plan
  const many = readItems(Array.from({length: MAX_LINKS + 10}, (_, index) => `- https://github.com/apache/ozone/pull/${index + 1}`).join('\n'));
  assert.deepEqual(linksOf(many).map(({number}) => number), Array.from({length: MAX_LINKS}, (_, index) => index + 1));
});

test('what lists link to has one name, whatever the order of the links', () => {
  const refs = [{repo: 'apache/ozone', number: 10572}, {repo: 'apache/ozone-site', number: 608}];
  const sign = signOf({refs, jira: ['HDDS-15638', 'HDDS-15945']});
  assert.equal(sign, 'HDDS-15638 HDDS-15945 apache/ozone#10572 apache/ozone-site#608');
  assert.equal(signOf({refs: [{repo: 'Apache/Ozone-Site', number: 608}, refs[0]], jira: ['HDDS-15945', 'HDDS-15638']}), sign);
  // Another link, or one less: another name
  assert.notEqual(signOf({refs, jira: ['HDDS-15638']}), sign);
  assert.notEqual(signOf({refs: [...refs, {repo: 'apache/ozone', number: 7}], jira: ['HDDS-15638', 'HDDS-15945']}), sign);
  assert.equal(signOf({refs: [], jira: []}), '');
  // ... which is the one of the lists themselves
  const items = readItems(TEXT);
  const linked = {refs: linksOf(items), jira: jiraOf(items)};
  assert.equal(signOf(linked), 'HDDS-15638 apache/ozone#10572 apache/ozone#7 apache/ozone-site#608 example.atlassian.net/TEAM-12');
  // ... and tells what they linked to
  assert.deepEqual(linkedOf(signOf(linked)), {
    refs: [{repo: 'apache/ozone', number: 10572}, {repo: 'apache/ozone', number: 7}, {repo: 'apache/ozone-site', number: 608}],
    jira: ['HDDS-15638', 'example.atlassian.net/TEAM-12']
  });
  assert.deepEqual(linkedOf(''), {refs: [], jira: []});
});

test("the issues that lists link to in Apache's Jira are asked for at once, with their subtasks: those not read yet, and those that changed", () => {
  const lists = [
    '- https://issues.apache.org/jira/browse/HDDS-15638, [the design](https://issues.apache.org/jira/browse/HDDS-15945)',
    // Each once, in Apache's Jira or in a site of Jira Cloud; not what isn't an issue, nor what is in another Jira
    '- https://issues.apache.org/jira/browse/HDDS-15638 https://example.atlassian.net/browse/TEAM-12\n- https://issues.apache.org/jira/projects/HDDS https://jira.example.com/browse/TEAM-12'
  ];
  assert.deepEqual(readItems(lists[0])[0].parts, [
    {text: 'HDDS-15638', url: 'https://issues.apache.org/jira/browse/HDDS-15638'},
    {text: ', '},
    {text: 'the design', url: 'https://issues.apache.org/jira/browse/HDDS-15945'}
  ]);
  const all = jiraOf(lists.flatMap(readItems));
  assert.deepEqual(all, ['HDDS-15638', 'HDDS-15945', 'example.atlassian.net/TEAM-12']);
  const keys = all.filter((key) => !siteOf(key));
  assert.deepEqual(jiraOf([]), []);
  // However many there are
  const many = Array.from({length: 60}, (_, index) => `HDDS-${index + 1}`);
  assert.deepEqual(jiraOf(readItems(many.map((key) => `- ${issueUrl(key)}`).join('\n'))), many);

  // Nothing was read yet: all of them, and what is a subtask of one of them
  const noon = Date.parse('2026-12-19T12:00:00Z');
  assert.equal(
    jiraSearch(keys, [], undefined, noon),
    '/rest/api/2/search?jql=key+in+%28HDDS-15638%2CHDDS-15945%29+OR+parent+in+%28HDDS-15638%2CHDDS-15945%29' +
      `&fields=summary%2Cstatus%2Cresolution%2Cassignee%2Cparent%2Csubtasks&maxResults=${MAX_ISSUES}&validateQuery=false`
  );
  assert.equal(MAX_ISSUES, 200);
  // Read half an hour ago: what changed since, and during the hour before
  const known = (key: string, subtasks: string[] = []): JiraIssue => ({key, title: '', status: 'Open', category: 'new', subtasks, asked: ASKED});
  const search = (issues: JiraIssue[], checkedAt: string) =>
    new URLSearchParams(jiraSearch(keys, issues, checkedAt, noon).split('?')[1]).get('jql');
  const jql = (read: string[], checkedAt: string) => search(read.map((key) => known(key)), checkedAt);
  const both = '(key in (HDDS-15638,HDDS-15945) OR parent in (HDDS-15638,HDDS-15945))';
  assert.equal(jql(keys, '2026-12-19T11:30:00Z'), `(${both} AND updated >= -90m)`);
  // ... to the minute before; and with a clock behind the one of the browser that read them last
  assert.equal(jql(keys, '2026-12-19T11:30:20Z'), `(${both} AND updated >= -90m)`);
  assert.equal(jql(keys, '2026-12-19T14:00:00Z'), `(${both} AND updated >= -1m)`);
  // One of them wasn't read yet; one that was read isn't linked to anymore; a subtask that was read isn't asked for by itself
  assert.equal(
    jql(['HDDS-15638', 'HDDS-7', 'HDDS-15639'], '2026-12-19T11:30:00Z'),
    'key in (HDDS-15945) OR parent in (HDDS-15945) OR ((key in (HDDS-15638) OR parent in (HDDS-15638)) AND updated >= -90m)'
  );
  // An issue that was read without its subtasks is read again, all of it: from before they were read, or when Jira
  // didn't tell of one of them. What didn't change since isn't told otherwise
  const one = 'key in (HDDS-15638) OR parent in (HDDS-15638) OR ((key in (HDDS-15945) OR parent in (HDDS-15945)) AND updated >= -90m)';
  const before = {key: 'HDDS-15638', title: '', status: 'Open', category: 'new', asked: ASKED};
  assert.equal(search([before, known('HDDS-15945')], '2026-12-19T11:30:00Z'), one);
  assert.equal(search([known('HDDS-15638', ['HDDS-15640', 'HDDS-15641']), known('HDDS-15640'), known('HDDS-15945')], '2026-12-19T11:30:00Z'), one);
  assert.equal(
    search([known('HDDS-15638', ['HDDS-15640', 'HDDS-15641']), known('HDDS-15640'), known('HDDS-15641'), known('HDDS-15945')], '2026-12-19T11:30:00Z'),
    `(${both} AND updated >= -90m)`
  );
  // So is one that was read when less was asked of an issue than is now, or one with such a subtask: Jira doesn't
  // tell the rest of what didn't change
  const less = (key: string, subtasks: string[] = []): JiraIssue => ({...known(key, subtasks), asked: 'summary,status,resolution'});
  assert.deepEqual([hasAll(known('HDDS-1')), hasAll(less('HDDS-1')), hasAll(before), hasAll({...before, asked: undefined})], [true, false, true, false]);
  assert.equal(search([less('HDDS-15638'), known('HDDS-15945')], '2026-12-19T11:30:00Z'), one);
  assert.equal(search([known('HDDS-15638', ['HDDS-15640']), less('HDDS-15640'), known('HDDS-15945')], '2026-12-19T11:30:00Z'), one);
  assert.equal(search([less('HDDS-15638'), less('HDDS-15945')], '2026-12-19T11:30:00Z'), 'key in (HDDS-15638,HDDS-15945) OR parent in (HDDS-15638,HDDS-15945)');

  const status = (name: string, key: string) => ({name, statusCategory: {key}});
  assert.deepEqual(
    readJira({
      issues: [
        {
          key: 'HDDS-15945',
          fields: {
            summary: ' Support S3 Object Lock ',
            status: status('Patch Available', 'indeterminate'),
            resolution: null,
            // As Apache's Jira tells who it is assigned to: only their name is kept
            assignee: {name: 'octocat', key: 'JIRAUSER1', displayName: ' Mona Lisa ', emailAddress: 'mona at example dot com', avatarUrls: {}},
            parent: null,
            subtasks: [{key: 'HDDS-15947'}, {key: 'HDDS-15946'}]
          }
        },
        {key: 'HDDS-15638', fields: {summary: 'Conditional DeleteObjects', status: status('Resolved', 'done'), resolution: {name: 'Fixed'}, assignee: null, subtasks: []}},
        {key: 'HDDS-15946', fields: {summary: 'Legal hold', status: status('Open', 'new'), parent: {key: 'HDDS-15945'}, subtasks: null}}
      ]
    }),
    [
      {key: 'HDDS-15945', title: 'Support S3 Object Lock', status: 'Patch Available', category: 'indeterminate', assignee: 'Mona Lisa', asked: ASKED, subtasks: ['HDDS-15947', 'HDDS-15946']},
      // Without subtasks: that was read too. Assigned to no one: so was that
      {key: 'HDDS-15638', title: 'Conditional DeleteObjects', status: 'Resolved', category: 'done', resolution: 'Fixed', assignee: '', asked: ASKED, subtasks: []},
      {key: 'HDDS-15946', title: 'Legal hold', status: 'Open', category: 'new', assignee: '', asked: ASKED, parent: 'HDDS-15945', subtasks: []}
    ]
  );
  assert.deepEqual(readJira({}), []);
});

test('a site of Jira Cloud is asked for each issue it lacks, and for those that changed since it was read', () => {
  const keys = ['example.atlassian.net/TEAM-12', 'example.atlassian.net/OPS_2-7'];
  const noon = Date.parse('2026-12-19T12:00:00Z');
  // Without the site: that is where it is asked
  assert.equal(cloudIssue(keys[0]), `/rest/api/3/issue/TEAM-12?fields=${ASKED}`);
  assert.equal(ASKED, 'summary,status,resolution,assignee');
  const search = new URL(cloudSearch(keys, '2026-12-19T11:30:00Z', noon), 'https://example.atlassian.net');
  assert.equal(search.pathname, '/rest/api/3/search/jql');
  assert.deepEqual(Object.fromEntries(search.searchParams), {jql: 'key in (TEAM-12,OPS_2-7) AND updated >= -90m', fields: ASKED, maxResults: '100'});
  // ... and the page after one
  assert.equal(new URL(cloudSearch(keys, '2026-12-19T11:30:00Z', noon, 'next=1&2'), 'https://example.atlassian.net').searchParams.get('nextPageToken'), 'next=1&2');

  // An issue of a site is named after it, comes with its number there, and without subtasks
  const assignee = {accountId: '5b10', displayName: 'Hubot', active: true, avatarUrls: {}};
  const found = {id: '10042', key: 'TEAM-12', fields: {summary: 'Ship it', status: {name: 'In Review', statusCategory: {key: 'indeterminate'}}, resolution: null, assignee, subtasks: [{key: 'TEAM-13'}]}};
  assert.deepEqual(readJira({issues: [found]}, 'example.atlassian.net'), [
    {key: 'example.atlassian.net/TEAM-12', title: 'Ship it', status: 'In Review', category: 'indeterminate', assignee: 'Hubot', asked: ASKED, id: '10042', subtasks: []}
  ]);
  assert.deepEqual(issuesFor(keys, readJira({issues: [found]}, 'example.atlassian.net')), keys);
});

test('the pull requests of an issue are those Jira links it to, each once, with the state Jira says if it does', () => {
  assert.equal(remoteLinks('example.atlassian.net/TEAM-12'), '/rest/api/2/issue/TEAM-12/remotelink');
  assert.equal(remoteLinks('HDDS-9904'), '/rest/api/2/issue/HDDS-9904/remotelink');
  const link = (url: unknown, title = 'A link') => ({id: 1, object: {url, title}});
  // What Apache's Jira has for an issue with a pull request on GitHub, next to other links
  const remote = [
    {id: 2, globalId: 'github=https://github.com/apache/ozone/pull/10743', application: {}, object: {url: 'https://github.com/apache/ozone/pull/10743', title: 'GitHub Pull Request #10743'}},
    link('https://example.com/design.pdf'),
    link('https://github.com/apache/ozone/pull/10743/files'),
    link('https://ghe.example.com/team/tools/pull/7'),
    link('https://bitbucket.org/team/tools/pull-requests/8'),
    link('https://gitlab.com/team/sub/tools/-/merge_requests/9'),
    link('https://github.com/apache/ozone/issues/5'),
    link('https://github.com/apache/ozone/pulls'),
    link(42),
    null,
    {}
  ];
  assert.deepEqual(readRemoteLinks(remote).map(({url}) => url), [
    'https://github.com/apache/ozone/pull/10743',
    'https://github.com/apache/ozone/pull/10743/files',
    'https://ghe.example.com/team/tools/pull/7',
    'https://bitbucket.org/team/tools/pull-requests/8',
    'https://gitlab.com/team/sub/tools/-/merge_requests/9'
  ]);
  assert.deepEqual([readRemoteLinks(undefined), readRemoteLinks({errorMessages: ['No']}), readRemoteLinks([])], [[], [], []]);
  assert.deepEqual(['https://github.com/apache/ozone/pull/10743', 'https://gitlab.com/a/b/-/merge_requests/9#note_1', 'https://github.com/apache/ozone/pull/7a'].map(pullNumber), ['10743', '9', undefined]);

  // What Jira Cloud tells of its development panel: which kinds of code hosts have pull requests, then those of each
  assert.equal(devSummary('10042'), '/rest/dev-status/latest/issue/summary?issueId=10042');
  assert.equal(devPulls('10042', 'GitHub Enterprise'), '/rest/dev-status/latest/issue/detail?issueId=10042&applicationType=GitHub+Enterprise&dataType=pullrequest');
  const summary = {summary: {pullrequest: {overall: {count: 2}, byInstanceType: {GitHub: {count: 1, name: 'GitHub'}, githube: {count: 1, name: 'GitHub Enterprise'}}}, repository: {byInstanceType: {}}}};
  assert.deepEqual(devKinds(summary), ['GitHub', 'githube']);
  assert.deepEqual([devKinds({summary: {pullrequest: {overall: {count: 0}, byInstanceType: {}}}}), devKinds({summary: {}}), devKinds(undefined), devKinds('no')], [[], [], [], []]);
  const detail = {
    detail: [
      {
        pullRequests: [
          {id: '#7', name: 'Fix it', url: 'https://ghe.example.com/team/tools/pull/7', status: 'MERGED'},
          {id: '#8', name: 'Try it', url: 'https://ghe.example.com/team/tools/pull/8', status: 'open'},
          {id: '#9', name: 'Drop it', url: 'https://ghe.example.com/team/tools/pull/9', status: 'DECLINED'},
          {id: '#10', name: 'Odd', url: 'https://ghe.example.com/team/tools/pull/10', status: 'DRAFT'},
          {id: '#11', name: 'No address', status: 'OPEN'},
          null
        ]
      },
      {branches: []},
      null
    ]
  };
  assert.deepEqual(readDevPulls(detail), [
    {url: 'https://ghe.example.com/team/tools/pull/7', state: 'merged'},
    {url: 'https://ghe.example.com/team/tools/pull/8', state: 'open'},
    {url: 'https://ghe.example.com/team/tools/pull/9', state: 'closed'},
    {url: 'https://ghe.example.com/team/tools/pull/10'}
  ]);
  assert.deepEqual([readDevPulls({}), readDevPulls(null), readDevPulls({detail: 'no'})], [[], [], []]);

  // Each once, with its state if one of them says; no more than are kept, and none with an address that is too long
  const told = [...readRemoteLinks(remote), ...readDevPulls(detail), {url: `https://github.com/apache/ozone/pull/1?${'a'.repeat(300)}`}];
  assert.deepEqual(pullsOf(told), [
    {url: 'https://github.com/apache/ozone/pull/10743'},
    {url: 'https://github.com/apache/ozone/pull/10743/files'},
    {url: 'https://ghe.example.com/team/tools/pull/7', state: 'merged'},
    {url: 'https://bitbucket.org/team/tools/pull-requests/8'},
    {url: 'https://gitlab.com/team/sub/tools/-/merge_requests/9'}
  ]);
  assert.deepEqual(pullsOf([]), []);

  // They are read once for an issue that is done, and again after an hour for one that isn't
  const issue = (more: Partial<JiraIssue>): JiraIssue => ({key: 'HDDS-1', title: '', status: 'Open', category: 'new', ...more});
  const noon = Date.parse('2026-12-19T12:00:00Z');
  const hour = 60 * 60 * 1000;
  assert.deepEqual(
    [issue({}), issue({pulls: [], pullsAt: noon - hour}), issue({pulls: [], pullsAt: noon - hour - 1}), issue({category: 'done'}), issue({category: 'done', pulls: [], pullsAt: 0})].map((each) => pullsDue(each, noon)),
    [true, false, true, true, false]
  );

  // GitHub is asked about those it has, of the issues that the lists link to, next to what the lists link to themselves
  const issues = [
    issue({key: 'HDDS-1', pulls: pullsOf(told)}),
    issue({key: 'HDDS-2', pulls: [{url: 'https://github.com/apache/ratis/pull/3'}, {url: 'https://github.com/Apache/Ozone/pull/10743'}]}),
    issue({key: 'HDDS-3', pulls: [{url: 'https://github.com/apache/ozone/pull/99'}]}),
    issue({key: 'HDDS-4'})
  ];
  const told2 = ({repo, number}: {repo: string; number: number}) => `${repo}#${number}`;
  assert.deepEqual(pullRefs(['HDDS-1', 'HDDS-2', 'HDDS-4', 'HDDS-5'], issues).map(told2), ['Apache/Ozone#10743', 'apache/ratis#3']);
  assert.deepEqual(refsFor({refs: [{repo: 'apache/ozone', number: 7}, {repo: 'apache/ratis', number: 3}], jira: ['HDDS-2']}, issues).map(told2), ['apache/ozone#7', 'apache/ratis#3', 'Apache/Ozone#10743']);
  assert.deepEqual(refsFor({refs: [], jira: []}, issues), []);
});

test('the subtasks of an issue come with it, in the order Jira has them in, and go with it', () => {
  const issue = (key: string, more: Partial<JiraIssue> = {}): JiraIssue => ({key, title: `Title of ${key}`, status: 'Open', category: 'new', ...more});
  const read = [
    // Not read yet: HDDS-13. Not told by its parent yet: HDDS-14
    issue('HDDS-1', {subtasks: ['HDDS-12', 'HDDS-11', 'HDDS-13']}),
    issue('HDDS-14', {parent: 'HDDS-1'}),
    issue('HDDS-11', {parent: 'HDDS-1', status: 'Resolved', category: 'done', resolution: 'Fixed'}),
    issue('HDDS-12', {parent: 'HDDS-1'}),
    issue('RATIS-2'),
    issue('RATIS-21', {parent: 'RATIS-20'})
  ];
  const issues = new Map(read.map((each) => [each.key, each]));
  assert.deepEqual(subtasksOf(issues, 'HDDS-1').map(({key}) => key), ['HDDS-12', 'HDDS-11', 'HDDS-14']);
  assert.equal(subtasksOf(issues, 'HDDS-1')[1], read[2]);
  // An issue without, a subtask, and an issue that isn't known
  assert.deepEqual([subtasksOf(issues, 'RATIS-2'), subtasksOf(issues, 'HDDS-11'), subtasksOf(issues, 'NOPE-9'), subtasksOf(new Map(), 'HDDS-1')], [[], [], [], []]);
  // Its parent is known by its subtask alone
  assert.deepEqual(subtasksOf(issues, 'RATIS-20').map(({key}) => key), ['RATIS-21']);

  // What to keep: what the lists link to, and the subtasks of that, read or not
  assert.deepEqual(issuesFor(['RATIS-2', 'HDDS-1'], read), ['RATIS-2', 'HDDS-1', 'HDDS-12', 'HDDS-11', 'HDDS-13', 'HDDS-14']);
  // A subtask the lists link to themselves is kept once, and without its parent, alone
  assert.deepEqual(issuesFor(['HDDS-11', 'HDDS-1'], read), ['HDDS-11', 'HDDS-1', 'HDDS-12', 'HDDS-13', 'HDDS-14']);
  assert.deepEqual(issuesFor(['HDDS-11'], read), ['HDDS-11']);
  // No link to the issue anymore: its subtasks go with it
  assert.deepEqual(issuesFor(['RATIS-2'], read), ['RATIS-2']);
  assert.deepEqual(issuesFor([], read), []);
  // One that wasn't read is kept to ask for
  assert.deepEqual(issuesFor(['NOPE-9'], []), ['NOPE-9']);
  // No more than the server keeps: those the lists link to first
  const many = Array.from({length: MAX_ISSUES - 1}, (_, index) => `HDDS-${index + 100}`);
  const kept = issuesFor(['HDDS-1', ...many], read);
  assert.deepEqual([kept.length, kept.slice(0, 2), kept[MAX_ISSUES - 1]], [MAX_ISSUES, ['HDDS-1', 'HDDS-100'], 'HDDS-298']);
});
