// What shows next to a link in the lists of the goals: what it is to, and whether that is being read. And on the card
// of an issue in Jira, with the pointer on a link to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {issueUrl, type JiraIssue, type LinkState} from '../app/src/lib/goals.ts';
import {cardOf} from '../app/src/dashboard/card.ts';
import {toldOf, type Known} from '../app/src/dashboard/chips.ts';

const PULL: LinkState = {repo: 'apache/ozone', number: 7, title: 'Fix the reader', state: 'merged', issue: false};
const ISSUE: JiraIssue = {key: 'HDDS-1', title: 'Read faster', status: 'In Progress', category: 'indeterminate', resolution: '', parent: '', subtasks: []};
const PULL_URL = 'https://github.com/apache/ozone/pull/7';

const known = (reading: string[] = [], empty = false): Known => ({
  links: new Map(empty ? [] : [['apache/ozone#7', PULL]]),
  issues: new Map(empty ? [] : [['HDDS-1', ISSUE]]),
  reading: new Set(reading)
});

test('a link shows the state of what it is to, and its title when it shows as its address does', () => {
  assert.deepEqual(toldOf(known(), {text: 'apache/ozone#7', url: PULL_URL}), {
    chip: {label: 'Merged', tone: 'tone-done', icon: 'git-merge'},
    title: 'Fix the reader',
    reading: false
  });
  assert.deepEqual(toldOf(known(), {text: 'the fix', url: PULL_URL}), {chip: {label: 'Merged', tone: 'tone-done', icon: 'git-merge'}, title: undefined, reading: false});
  assert.deepEqual(toldOf(known(), {text: 'HDDS-1', url: issueUrl('HDDS-1')}), {
    chip: {label: 'In Progress', tone: 'tone-accent', icon: 'dot-fill'},
    title: 'Read faster',
    reading: false
  });
  // Not known, and not asked: nothing; nor of a link to anything else, or of text
  assert.equal(toldOf(known([], true), {text: 'the fix', url: PULL_URL}), undefined);
  assert.equal(toldOf(known(['apache/ozone#7']), {text: 'a page', url: 'https://example.com/apache/ozone'}), undefined);
  assert.equal(toldOf(known(), {text: 'HDDS-1'}), undefined);
});

test('a link shows that what it is to is being read: for the first time, or again', () => {
  const reading = ['apache/ozone#7', 'HDDS-1'];
  assert.deepEqual(toldOf(known(reading, true), {text: 'the fix', url: PULL_URL}), {reading: true});
  assert.deepEqual(toldOf(known(reading, true), {text: 'HDDS-1', url: issueUrl('HDDS-1')}), {reading: true});
  // Again: its state stays, as it was last
  assert.equal(toldOf(known(reading), {text: 'the fix', url: PULL_URL})!.reading, true);
  assert.equal(toldOf(known(reading), {text: 'the fix', url: PULL_URL})!.chip!.label, 'Merged');
  assert.equal(toldOf(known(reading), {text: 'HDDS-1', url: issueUrl('HDDS-1')})!.reading, true);
  // Only what is being read
  assert.equal(toldOf(known(['HDDS-1']), {text: 'the fix', url: PULL_URL})!.reading, false);
});

test('an issue in Jira shows the pull requests that Jira links it to, each with its state when one is known', () => {
  const pulls = [
    // GitHub told of it: it knows better than Jira
    {url: PULL_URL, state: 'open' as const},
    // Only Jira did, of one on another host
    {url: 'https://ghe.example.com/team/tools/pull/9', state: 'closed' as const},
    // No one did
    {url: 'https://github.com/apache/ozone/pull/8'}
  ];
  const all: Known = {...known(), issues: new Map([['example.atlassian.net/TEAM-12', {...ISSUE, key: 'example.atlassian.net/TEAM-12', pulls}]])};
  // An issue of a site of Jira Cloud shows as its key does
  assert.deepEqual(toldOf(all, {text: 'TEAM-12', url: issueUrl('example.atlassian.net/TEAM-12')}), {
    chip: {label: 'In Progress', tone: 'tone-accent', icon: 'dot-fill'},
    title: 'Read faster',
    reading: false,
    pulls: [
      {label: '#7 Merged', tone: 'tone-done', icon: 'git-merge', url: PULL_URL},
      {label: '#9 Closed', tone: 'tone-danger', icon: 'git-pull-request-closed', url: 'https://ghe.example.com/team/tools/pull/9'},
      {label: '#8', tone: '', icon: 'git-pull-request', url: 'https://github.com/apache/ozone/pull/8'}
    ]
  });
  // None: nothing more than its state
  assert.equal('pulls' in toldOf({...known(), issues: new Map([['HDDS-1', {...ISSUE, pulls: []}]])}, {text: 'HDDS-1', url: issueUrl('HDDS-1')})!, false);
});

test('the card of an issue in Jira tells what is known of it, a line each: its status, who it is assigned to, its pull requests', () => {
  const of = (issue: Partial<JiraIssue>, key = 'HDDS-1') => cardOf({...known(), issues: new Map([[key, {...ISSUE, key, ...issue}]])}, key)!;
  const status = {label: 'Status', chips: [{label: 'In Progress', tone: 'tone-accent', icon: 'dot-fill'}]};
  // Read before more was asked of an issue: only what there is
  assert.deepEqual(cardOf(known(), 'HDDS-1'), {key: 'HDDS-1', host: 'issues.apache.org', url: issueUrl('HDDS-1'), title: 'Read faster', lines: [status]});
  // An issue of a site of Jira Cloud is named as it is there, and says where that is
  const site = 'example.atlassian.net/TEAM-12';
  const pulls = [{url: PULL_URL, state: 'open' as const}, {url: 'https://ghe.example.com/team/tools/pull/9'}];
  assert.deepEqual(of({assignee: 'Mona Lisa', resolution: 'Duplicate', status: 'Closed', category: 'done', pulls}, site), {
    key: 'TEAM-12',
    host: 'example.atlassian.net',
    url: 'https://example.atlassian.net/browse/TEAM-12',
    title: 'Read faster',
    lines: [
      {label: 'Status', chips: [{label: 'Closed: Duplicate', tone: 'tone-done', icon: 'check-circle'}]},
      {label: 'Assignee', text: 'Mona Lisa'},
      // As next to the link: GitHub knows the state of its own, and each opens
      {label: 'Pull requests', chips: [
        {label: '#7 Merged', tone: 'tone-done', icon: 'git-merge', url: PULL_URL},
        {label: '#9', tone: '', icon: 'git-pull-request', url: 'https://ghe.example.com/team/tools/pull/9'}
      ]}
    ]
  });
  // Assigned to no one, and linked to no pull request: it says so
  assert.deepEqual(of({assignee: '', pulls: []}).lines.slice(1), [
    {label: 'Assignee', text: 'Unassigned', faint: true},
    {label: 'Pull requests', text: 'None linked', faint: true}
  ]);
  // No card for what isn't known
  assert.equal(cardOf(known([], true), 'HDDS-1'), undefined);
  assert.equal(cardOf(known(), 'HDDS-2'), undefined);
});
