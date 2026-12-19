// The user's goals: what a plan means, what GitHub is asked for it, and how its lists are read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRST_GOALS_PAGES,
  MAX_COUNTED,
  MAX_ISSUES,
  NO_GOALS,
  buildGoalsQuery,
  buildLinksQuery,
  checkPlan,
  countByPhase,
  isOver,
  issueOf,
  issueUrl,
  issuesFor,
  jiraOf,
  jiraSearch,
  linksOf,
  newPlan,
  nextPhase,
  paceAt,
  phaseAt,
  progressOf,
  pullOf,
  readGoalsPages,
  readItems,
  readJira,
  readLinks,
  readRepos,
  scopeOf,
  signOf,
  spansOf,
  subtasksOf,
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
* Set up the tools (first week)
* [TEAM-12: \\[sync\\] Close the gaps](https://example.atlassian.net/browse/TEAM-12) with a colleague
  * [x] Wrap up the conditional requests
    * [https\\://issues.apache.org/jira/browse/HDDS-15638](https://issues.apache.org/jira/browse/HDDS-15638)
    * [https\\://github.com/apache/ozone/pull/10572](https://github.com/apache/ozone/pull/10572)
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
      [1, false, 'Other small gaps'],
      [0, false, 'Push the <design> scope, or <apache/ozone#7>.'],
      [0, undefined, 'not a list']
    ]
  );
  // What a link is to: a pull request or an issue on GitHub, an issue in Apache's Jira, or neither
  const told = ({repo, number}: {repo: string; number: number}) => `${repo}#${number}`;
  const links = items.flatMap((item) => item.parts.flatMap(({url}) => (url ? [[url, pullOf(url) && told(pullOf(url)!), issueOf(url)]] : [])));
  assert.deepEqual(links, [
    ['https://example.com/plan', undefined, undefined],
    ['https://example.atlassian.net/browse/TEAM-12', undefined, undefined],
    ['https://issues.apache.org/jira/browse/HDDS-15638', undefined, 'HDDS-15638'],
    ['https://github.com/apache/ozone/pull/10572', 'apache/ozone#10572', undefined],
    ['https://github.com/apache/ozone-site/pull/608%20', 'apache/ozone-site#608', undefined],
    ['https://github.com/apache/ozone/issues/7', 'apache/ozone#7', undefined]
  ]);
  // A part is its text, and its address when it is a link: nothing else
  assert.deepEqual(items[4], {depth: 2, done: false, parts: [{text: 'HDDS-15638', url: 'https://issues.apache.org/jira/browse/HDDS-15638'}]});
  assert.deepEqual([pullOf(undefined), pullOf(''), issueOf(undefined), issueOf('HDDS-15638')], [undefined, undefined, undefined, undefined]);
  assert.equal(issueOf(issueUrl('HDDS-15638')), 'HDDS-15638');

  // The text of a link may have brackets of its own
  assert.deepEqual(readItems('- [TEAM-12: [sync] Close the gaps](https://example.com/browse/TEAM-12), [a] [b](https://example.com/b)')[0].parts, [
    {text: 'TEAM-12: [sync] Close the gaps', url: 'https://example.com/browse/TEAM-12'},
    {text: ', [a] '},
    {text: 'b', url: 'https://example.com/b'}
  ]);
  assert.deepEqual(readItems(''), []);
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
  // No more than GitHub is asked for at once
  const many = readItems(Array.from({length: 60}, (_, index) => `- https://github.com/apache/ozone/pull/${index + 1}`).join('\n'));
  assert.deepEqual(linksOf(many).map(({number}) => number), Array.from({length: 50}, (_, index) => index + 1));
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
  assert.equal(signOf({refs: linksOf(items), jira: jiraOf(items)}), 'HDDS-15638 apache/ozone#10572 apache/ozone#7 apache/ozone-site#608');
});

test("the issues that lists link to in Apache's Jira are asked for at once, with their subtasks: those not read yet, and those that changed", () => {
  const lists = [
    '- https://issues.apache.org/jira/browse/HDDS-15638, [the design](https://issues.apache.org/jira/browse/HDDS-15945)',
    // Another Jira isn't read, nor what isn't an issue
    '- https://issues.apache.org/jira/browse/HDDS-15638 https://example.atlassian.net/browse/TEAM-12\n- https://issues.apache.org/jira/projects/HDDS'
  ];
  assert.deepEqual(readItems(lists[0])[0].parts, [
    {text: 'HDDS-15638', url: 'https://issues.apache.org/jira/browse/HDDS-15638'},
    {text: ', '},
    {text: 'the design', url: 'https://issues.apache.org/jira/browse/HDDS-15945'}
  ]);
  const keys = jiraOf(lists.flatMap(readItems));
  assert.deepEqual(keys, ['HDDS-15638', 'HDDS-15945']);
  assert.deepEqual(jiraOf([]), []);
  // However many there are
  const many = Array.from({length: 60}, (_, index) => `HDDS-${index + 1}`);
  assert.deepEqual(jiraOf(readItems(many.map((key) => `- ${issueUrl(key)}`).join('\n'))), many);

  // Nothing was read yet: all of them, and what is a subtask of one of them
  const noon = Date.parse('2026-12-19T12:00:00Z');
  assert.equal(
    jiraSearch(keys, NO_GOALS, noon),
    '/rest/api/2/search?jql=key+in+%28HDDS-15638%2CHDDS-15945%29+OR+parent+in+%28HDDS-15638%2CHDDS-15945%29' +
      `&fields=summary%2Cstatus%2Cresolution%2Cparent%2Csubtasks&maxResults=${MAX_ISSUES}&validateQuery=false`
  );
  assert.equal(MAX_ISSUES, 200);
  // Read half an hour ago: what changed since, and during the hour before
  const known = (key: string, subtasks: string[] = []): JiraIssue => ({key, title: '', status: 'Open', category: 'new', subtasks});
  const search = (issues: JiraIssue[], checkedAt: string) =>
    new URLSearchParams(jiraSearch(keys, {...NO_GOALS, issues, issuesCheckedAt: checkedAt}, noon).split('?')[1]).get('jql');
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
  const before = {key: 'HDDS-15638', title: '', status: 'Open', category: 'new'};
  assert.equal(search([before, known('HDDS-15945')], '2026-12-19T11:30:00Z'), one);
  assert.equal(search([known('HDDS-15638', ['HDDS-15640', 'HDDS-15641']), known('HDDS-15640'), known('HDDS-15945')], '2026-12-19T11:30:00Z'), one);
  assert.equal(
    search([known('HDDS-15638', ['HDDS-15640', 'HDDS-15641']), known('HDDS-15640'), known('HDDS-15641'), known('HDDS-15945')], '2026-12-19T11:30:00Z'),
    `(${both} AND updated >= -90m)`
  );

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
            parent: null,
            subtasks: [{key: 'HDDS-15947'}, {key: 'HDDS-15946'}]
          }
        },
        {key: 'HDDS-15638', fields: {summary: 'Conditional DeleteObjects', status: status('Resolved', 'done'), resolution: {name: 'Fixed'}, subtasks: []}},
        {key: 'HDDS-15946', fields: {summary: 'Legal hold', status: status('Open', 'new'), parent: {key: 'HDDS-15945'}, subtasks: null}}
      ]
    }),
    [
      {key: 'HDDS-15945', title: 'Support S3 Object Lock', status: 'Patch Available', category: 'indeterminate', subtasks: ['HDDS-15947', 'HDDS-15946']},
      // Without subtasks: that was read too
      {key: 'HDDS-15638', title: 'Conditional DeleteObjects', status: 'Resolved', category: 'done', resolution: 'Fixed', subtasks: []},
      {key: 'HDDS-15946', title: 'Legal hold', status: 'Open', category: 'new', parent: 'HDDS-15945', subtasks: []}
    ]
  );
  assert.deepEqual(readJira({}), []);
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
