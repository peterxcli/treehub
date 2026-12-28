// Sprint plans: the days that a heading says its sprint goes over, and how far each heading is with what is under it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readItems} from '../app/src/lib/goals.ts';
import {countOf, daysIn, isFreshSprint, sectionsOf, type SprintPlan} from '../app/src/lib/sprints.ts';

const TODAY = '2026-12-28';
const days = (text: string, today = TODAY) => {
  const found = daysIn(text, today);
  return found && `${found.first} ${found.last}`;
};

test('a heading says which days its sprint goes over, in the ways they are written', () => {
  assert.equal(days('R4-27H1 — December 30, 2026 – January 13, 2027'), '2026-12-30 2027-01-13');
  // The last day alone, in the same month
  assert.equal(days('R5-27H1 — January 13–27, 2027'), '2027-01-13 2027-01-27');
  assert.equal(days('Sprint 3: 2027-01-13 – 2027-01-27 (two weeks)'), '2027-01-13 2027-01-27');
  assert.equal(days('From March 3rd through March 17th, 2027'), '2027-03-03 2027-03-17');
  assert.equal(days('sept. 1 until Sept 14 2027'), '2027-09-01 2027-09-14');
  assert.equal(days('Feb 22 to Mar 7, 2028'), '2028-02-22 2028-03-07');

  // A year that only one of the days has is that of the other, or the one next to it over New Year
  assert.equal(days('Dec 30 – Jan 13, 2027'), '2026-12-30 2027-01-13');
  assert.equal(days('December 30, 2026 - January 13'), '2026-12-30 2027-01-13');
  assert.equal(days('Jan 13, 2027 - Jan 27'), '2027-01-13 2027-01-27');
  // Without a year: the nearest such days to today, which may have started last year
  assert.equal(days('Jan 13 - Jan 27'), '2027-01-13 2027-01-27');
  assert.equal(days('Dec 30 to Jan 13'), '2026-12-30 2027-01-13');
  assert.equal(days('Dec 30 to Jan 13', '2027-01-05'), '2026-12-30 2027-01-13');
  assert.equal(days('Dec 30 to Jan 13', '2027-11-20'), '2027-12-30 2028-01-13');
  assert.equal(days('May 1-14'), '2027-05-01 2027-05-14');
  assert.equal(days('Dec 1-14'), '2026-12-01 2026-12-14');

  // What the text says besides is the name of the sprint
  const rest = (text: string) => daysIn(text, TODAY)!.rest;
  assert.deepEqual(
    ['R4-27H1 — December 30, 2026 – January 13, 2027', 'Sprint 3: 2027-01-13 – 2027-01-27 (two weeks)', 'Jan 13 - Jan 27', '(Jan 13 - Jan 27) Hardening'].map(rest),
    ['R4-27H1', 'Sprint 3 · two weeks', '', 'Hardening']
  );

  // Not days: no such day, the wrong way around, numbers that aren't of a month, and no days at all
  for (const not of ['Feb 30 - Mar 2, 2027', '2027-01-13 – 2027-01-12', 'January 27, 2027 – January 13, 2027', 'Items 12-14', 'R4-27H1', 'Stretch goals', 'May the 4th', '']) {
    assert.equal(days(not), undefined, not);
  }
});

const PLAN = `- [ ] Before any heading
- [x] Done before

# S7 — December 20, 2026 – January 3, 2027

- [x] One
  - [ ] Under it
  - A note, which isn't to tick
    - [x] But this is
- [ ]

## Stretch

**Not a heading**

- [ ] Maybe

# S1 — January 4–17, 2027

- [x] Planned
- [x] And done

# S6 — Dec 1-14, 2026

### Notes

# Later`;

test('each heading is a section, with the items under it up to the next heading that is as large', () => {
  const rows = readItems(PLAN);
  const told = sectionsOf(rows, TODAY).map(({row, title, level, days, state, left, done, total}) => [
    `${'#'.repeat(level)} ${title.split(' — ')[0]}`,
    rows[row].kind,
    `${done}/${total}`,
    days ? `${days.first}..${days.last}` : '',
    state ? `${state}${left === undefined ? '' : ` ${left}`}` : ''
  ]);
  assert.deepEqual(told, [
    // Under way: seven days are left of it, with today. What is under a smaller heading is of it too
    ['# S7', 'h1', '2/4', '2026-12-20..2027-01-03', 'now 7'],
    ['## Stretch', 'h2', '0/1', '', ''],
    // Starts in a week
    ['# S1', 'h1', '2/2', '2027-01-04..2027-01-17', 'later 7'],
    ['# S6', 'h1', '0/0', '2026-12-01..2026-12-14', 'past'],
    ['### Notes', 'h3', '0/0', '', ''],
    ['# Later', 'h1', '0/0', '', '']
  ]);
  // On its first and its last day, and the days around them
  const state = (today: string) => sectionsOf(rows, today).slice(0, 1).map(({state, left}) => `${state} ${left}`)[0];
  assert.deepEqual(['2026-12-19', '2026-12-20', '2027-01-03', '2027-01-04'].map(state), ['later 1', 'now 15', 'now 1', 'past undefined']);

  // All of the plan: what is before the first heading counts too, and an item without text doesn't
  assert.deepEqual(countOf(rows), {total: 8, done: 5});
  assert.deepEqual([sectionsOf([], TODAY), countOf([])], [[], {total: 0, done: 0}]);
  assert.deepEqual(sectionsOf(readItems('- [ ] No headings\n\nJust a list'), TODAY), []);
});

test('a sprint plan that was read on GitHub not long ago is not read again', () => {
  const plan = (checkedAt?: string): SprintPlan => ({id: '1', title: '', owner: 'octocat', createdAt: '', issues: [], issuesVersion: 0, issuesRead: {}, sharedWith: [], checkedAt});
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  assert.deepEqual([isFreshSprint(plan(), 60000), isFreshSprint(plan(ago(30000)), 60000), isFreshSprint(plan(ago(90000)), 60000)], [false, true, false]);
});
