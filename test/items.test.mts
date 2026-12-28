// What to get done, written as it shows: what the editor makes of its rows, and the text they are kept as.
import test from 'node:test';
import assert from 'node:assert/strict';
import {issueUrl, pullOf, readItems, readParts, writeItems, writeParts} from '../app/src/lib/goals.ts';
import {
  atSeam,
  box,
  bullet,
  closed,
  copied,
  cut,
  hasSubtask,
  head,
  insert,
  joinNext,
  lift,
  link,
  linkAll,
  linkAt,
  linkBefore,
  mark,
  move,
  place,
  readPasted,
  readRows,
  setSubtask,
  shift,
  spaced,
  split,
  spots,
  styleAt,
  tick,
  tidy,
  typeText,
  withSubtasks,
  type Edit,
  type Row,
  type Selected,
  type Subtask
} from '../app/src/lib/items.ts';

const rowsOf = (text: string): Row[] => tidy(readRows(text));
const at = (row: number, offset: number): Selected => ({from: {row, offset}, to: {row, offset}});
const over = (fromRow: number, fromOffset: number, toRow: number, toOffset: number): Selected => ({
  from: {row: fromRow, offset: fromOffset},
  to: {row: toRow, offset: toOffset}
});

const KINDS = {bullet: '• ', h1: '# ', h2: '## ', h3: '### '};
/** What a row is, as it shows before its text: "[ ]" or "[x]" for an item, "•" for a bullet, "#" for a heading. */
const startOf = ({done, kind}: Row): string => (done === undefined ? (kind ? KINDS[kind] : '') : done ? '[x] ' : '[ ] ');
/** A part as it shows: what is bold between "*", code between "`". */
const said = ({text, bold, code}: Row['parts'][number]): string => {
  const shown = code ? `\`${text}\`` : text;
  return bold ? `*${shown}*` : shown;
};

/** Rows as they show: moved in by two spaces each time, with what they are, and links as "<text|address>". */
const shown = (rows: Row[]): string[] =>
  rows.map((row) => `${'  '.repeat(row.depth)}${startOf(row)}${row.parts.map((part) => (part.url ? `<${said(part)}|${part.url}>` : said(part))).join('')}`);

/** ... with the caret after them, as "row:offset". */
const made = ({rows, selected}: Edit): string[] => [...shown(rows), `${selected.to.row}:${selected.to.offset}`];

const LIST = `- [ ] Set up the tools
  - [x] The laptop
  - [ ] The accounts
    - [ ] VPN
- [ ] Read the design
Ask around first`;

test('the rows are kept as text that reads back the same', () => {
  const rows = rowsOf(LIST);
  assert.deepEqual(shown(rows), ['[ ] Set up the tools', '  [x] The laptop', '  [ ] The accounts', '    [ ] VPN', '[ ] Read the design', 'Ask around first']);
  assert.equal(writeItems(rows), '- [ ] Set up the tools\n  - [x] The laptop\n  - [ ] The accounts\n    - [ ] VPN\n- [ ] Read the design\n\nAsk around first');
  assert.deepEqual(rowsOf(writeItems(rows)), rows);

  // A text written by hand reads the same once the rows are kept, in the one way they are written
  const byHand = '* [ ] a\n  * [X] b\n    * [https\\://github.com/apache/ozone/pull/1](https://github.com/apache/ozone/pull/1)\n\n1. [ ] c, or https://github.com/apache/ozone/issues/7.\nnot a list';
  const kept = '- [ ] a\n  - [x] b\n    - [apache/ozone#1](https://github.com/apache/ozone/pull/1)\n- [ ] c, or [apache/ozone#7](https://github.com/apache/ozone/issues/7).\n\nnot a list';
  assert.equal(writeItems(rowsOf(byHand)), kept);
  assert.deepEqual(rowsOf(kept), rowsOf(byHand));

  // Text that would mean something else is kept from it: a link's own brackets, an address that would end it, "\"
  const odd: Row[] = [
    {depth: 0, done: false, parts: [{text: 'See [a] (b) C:\\[x] '}, {text: 'KEY-1: [draft] A \\ title', url: 'https://example.com/a_(b)?q=<1 2>'}]},
    {depth: 0, parts: [{text: '- not an item'}]},
    {depth: 0, parts: [{text: '12. nor this, '}, {text: 'apache/ozone#7', url: 'https://github.com/apache/ozone/issues/7'}, {text: '.'}]},
    {depth: 0, parts: [{text: '-'}]},
    {depth: 0, parts: [{text: '# not a heading, nor **bold** or `code`'}]},
    {depth: 0, parts: [{text: '---'}]},
    {depth: 0, kind: 'bullet', parts: [{text: '[ ] not an item'}]},
    {depth: 0, kind: 'h2', parts: [{text: 'A heading #'}]}
  ];
  const text = writeItems(odd);
  // A remark and a heading are apart from the lines around them
  assert.deepEqual(text.split('\n\n'), [
    '- [ ] See [a] (b) C:\\\\[x] [KEY-1: \\[draft\\] A \\\\ title](https://example.com/a_%28b%29?q=%3C1%202%3E)',
    '\\- not an item',
    '12\\. nor this, [apache/ozone#7](https://github.com/apache/ozone/issues/7).',
    '-',
    '\\# not a heading, nor \\*\\*bold\\*\\* or \\`code\\`',
    '\\---',
    '- \\[ ] not an item',
    '## A heading \\#'
  ]);
  assert.deepEqual(shown(rowsOf(text)), [
    '[ ] See [a] (b) C:\\[x] <KEY-1: [draft] A \\ title|https://example.com/a_%28b%29?q=%3C1%202%3E>',
    '- not an item',
    '12. nor this, <apache/ozone#7|https://github.com/apache/ozone/issues/7>.',
    '-',
    '# not a heading, nor **bold** or `code`',
    '---',
    '• [ ] not an item',
    '## A heading #'
  ]);
  // ... and reads back as a pull request or an issue all the same
  assert.deepEqual(pullOf(readItems(text)[2].parts[1].url), {repo: 'apache/ozone', number: 7});

  // A row without text isn't kept, and the rows under it are under the one above
  assert.equal(writeItems([{depth: 0, done: false, parts: [{text: 'a'}]}, {depth: 1, done: false, parts: []}, {depth: 2, done: true, parts: [{text: ' b '}]}]), '- [ ] a\n    - [x] b');
  assert.deepEqual(shown(rowsOf('- [ ] a\n    - [x] b')), ['[ ] a', '  [x] b']);
  assert.equal(writeItems([]), '');
});

test('the rows are tidy: an item is at most one further in than the item above', () => {
  const rows: Row[] = [
    {depth: 2, done: false, parts: [{text: 'a'}, {text: 'b'}, {text: ''}]},
    {depth: 3, done: true, parts: [{text: 'c', url: 'https://example.com'}, {text: 'd', url: 'https://example.com'}]},
    {depth: 1, parts: [{text: 'remark'}]},
    {depth: 1, done: false, parts: []}
  ];
  assert.deepEqual(tidy(rows), [
    {depth: 0, done: false, parts: [{text: 'ab'}]},
    {depth: 1, done: true, parts: [{text: 'cd', url: 'https://example.com'}]},
    {depth: 0, parts: [{text: 'remark'}]},
    {depth: 0, done: false, parts: []}
  ]);
  // What was put under an item for its links stays told with it, and a remark has nothing under it to tell of
  assert.deepEqual(
    tidy([
      {depth: 1, done: true, parts: [{text: 'a'}], subs: 'HDDS-12 HDDS-11'},
      {depth: 0, parts: [{text: 'b'}], subs: 'HDDS-12'},
      {depth: 0, done: false, parts: [], subs: ''}
    ]),
    [
      {depth: 0, done: true, parts: [{text: 'a'}], subs: 'HDDS-12 HDDS-11'},
      {depth: 0, parts: [{text: 'b'}]},
      {depth: 0, done: false, parts: []}
    ]
  );
  // There is always a row to write in
  assert.deepEqual(tidy([]), [{depth: 0, done: false, parts: []}]);
  assert.deepEqual(rowsOf(''), [{depth: 0, done: false, parts: []}]);
});

test('Enter starts a row, and ends the list from an item without text', () => {
  const rows = rowsOf(LIST);
  // In the middle: the rest goes down, not done
  assert.deepEqual(made(split(rows, {row: 1, offset: 4})).slice(1, 3), ['  [x] The ', '  [ ] laptop']);
  assert.deepEqual(made(split(rows, {row: 1, offset: 4})).pop(), '2:0');
  // At the end: an empty item of the same kind
  assert.deepEqual(made(split(rows, {row: 3, offset: 3})).slice(3), ['    [ ] VPN', '    [ ] ', '[ ] Read the design', 'Ask around first', '4:0']);
  // ... which is the first of the items under the row, when there are: they stay under it
  assert.deepEqual(made(split(rows, {row: 2, offset: 12})).slice(2, 5), ['  [ ] The accounts', '    [ ] ', '    [ ] VPN']);
  assert.deepEqual(made(split(rows, {row: 0, offset: 16})).slice(0, 3), ['[ ] Set up the tools', '  [ ] ', '  [x] The laptop']);
  // At the start: the row goes down as it is
  assert.deepEqual(made(split(rows, {row: 1, offset: 0})).slice(1, 3), ['  [ ] ', '  [x] The laptop']);
  // A remark goes on as a remark
  assert.deepEqual(made(split(rows, {row: 5, offset: 3})).slice(5), ['Ask', ' around first', '6:0']);

  // An item without text moves out, and then loses its checkbox
  const empty = split(rows, {row: 3, offset: 3});
  assert.deepEqual(made(empty).slice(3, 5), ['    [ ] VPN', '    [ ] ']);
  const out = split(empty.rows, {row: 4, offset: 0});
  assert.deepEqual(made(out).slice(4, 5), ['  [ ] ']);
  const edge = split(split(out.rows, {row: 4, offset: 0}).rows, {row: 4, offset: 0});
  assert.deepEqual(made(edge).slice(4, 6), ['', '[ ] Read the design']);
  // ... and a remark without text stays
  assert.deepEqual(split(edge.rows, {row: 4, offset: 0}), {rows: edge.rows, selected: at(4, 0)});
});

test('Backspace at the start of a row moves an item out, takes its checkbox, and joins a remark to the row above', () => {
  const rows = rowsOf(LIST);
  // With the items under it
  assert.deepEqual(made(lift(rows, 2)), ['[ ] Set up the tools', '  [x] The laptop', '[ ] The accounts', '  [ ] VPN', '[ ] Read the design', 'Ask around first', '2:0']);
  // At the edge: a remark, which the items under it aren't under
  assert.deepEqual(made(lift(rows, 0)).slice(0, 3), ['Set up the tools', '[x] The laptop', '[ ] The accounts']);
  assert.deepEqual(made(lift(rows, 5)).slice(4), ['[ ] Read the designAsk around first', '4:15']);
  const first = rowsOf('A remark\n- [ ] An item');
  assert.deepEqual(lift(first, 0), {rows: first, selected: at(0, 0)});
});

test('what is selected is cut, typed over, and copied as text that reads back', () => {
  const rows = rowsOf(LIST);
  assert.deepEqual(made(cut(rows, over(0, 7, 3, 1))), ['[ ] Set up PN', '[ ] Read the design', 'Ask around first', '0:7']);
  assert.deepEqual(made(cut(rows, over(4, 0, 4, 5))).slice(4), ['[ ] the design', 'Ask around first', '4:0']);
  // Delete at the end of a row: the next goes on it, and what was under that is under what is above
  assert.deepEqual(made(joinNext(rows, 1)), ['[ ] Set up the tools', '  [x] The laptopThe accounts', '    [ ] VPN', '[ ] Read the design', 'Ask around first', '1:10']);
  assert.deepEqual(joinNext(rows, 5), {rows, selected: at(5, 16)});
  // ... but a row without text just goes
  const gap = split(rows, {row: 4, offset: 0}).rows;
  assert.deepEqual(shown(gap).slice(3), ['    [ ] VPN', '[ ] ', '[ ] Read the design', 'Ask around first']);
  assert.deepEqual(made(joinNext(gap, 4)), [...shown(rows), '4:0']);
  // Everything: a row is left to write in
  assert.deepEqual(made(cut(rows, over(0, 0, 5, 16))), ['[ ] ', '0:0']);

  assert.deepEqual(made(typeText(rows, over(1, 4, 2, 4), 'big ')).slice(0, 3), ['[ ] Set up the tools', '  [x] The big accounts', '    [ ] VPN']);
  assert.deepEqual(made(typeText(rows, at(5, 3), '!')).slice(5), ['Ask! around first', '5:4']);

  assert.equal(copied(rows, over(0, 6, 0, 11)), ' the ');
  assert.equal(copied(rows, over(1, 4, 3, 2)), '  - [x] laptop\n  - [ ] The accounts\n    - [ ] VP');
  // What was copied reads back as it was
  assert.deepEqual(shown(tidy(readRows(copied(rows, over(1, 0, 3, 3))))), ['[x] The laptop', '[ ] The accounts', '  [ ] VPN']);
  const linked = rowsOf('- [ ] See [the plan](https://example.com/plan) first');
  assert.equal(copied(linked, over(0, 2, 0, 9)), 'e [the p](https://example.com/plan)');
});

test('what is pasted goes in as rows: a list keeps its shape, and lines are of the kind of the row', () => {
  const rows = rowsOf(LIST);
  // On a line: in the row, with the spaces around it
  assert.deepEqual(made(insert(rows, {row: 4, offset: 5}, readPasted('all of '))).slice(4), ['[ ] Read all of the design', 'Ask around first', '4:12']);
  assert.deepEqual(made(insert(rows, {row: 5, offset: 16}, readPasted(': https://github.com/apache/ozone/pull/10572\r\n'))).slice(5), [
    'Ask around first: <apache/ozone#10572|https://github.com/apache/ozone/pull/10572>',
    '5:36'
  ]);
  // Lines: items in an item, each where that row is, and remarks in a remark
  assert.deepEqual(made(insert(rows, {row: 3, offset: 3}, readPasted('first\r\n\r\nthen the wiki\r\nand the chat\r\n'))).slice(3, 7), [
    '    [ ] VPNfirst',
    '    [ ] then the wiki',
    '    [ ] and the chat',
    '[ ] Read the design'
  ]);
  assert.deepEqual(made(insert(rows, {row: 5, offset: 3}, readPasted('one\ntwo'))).slice(5), ['Askone', 'two around first', '6:3']);
  assert.deepEqual(readPasted(' \n'), []);
  // A list: under the row, as it was, and the row itself stays what it is
  const list = readPasted('- [x] one\n  - [ ] two\nand a remark\n- [ ] three');
  assert.deepEqual(made(insert(rows, {row: 2, offset: 12}, list)).slice(2, 7), ['  [ ] The accountsone', '    [ ] two', 'and a remark', '[ ] three', '  [ ] VPN']);
  // ... unless it is empty: then it is the first of the list
  const empty = split(rows, {row: 2, offset: 12}).rows;
  assert.deepEqual(made(insert(empty, {row: 3, offset: 0}, list)).slice(2, 7), ['  [ ] The accounts', '    [x] one', '      [ ] two', 'and a remark', '[ ] three']);
  assert.deepEqual(made(insert(rowsOf(''), {row: 0, offset: 0}, list)), ['[x] one', '  [ ] two', 'and a remark', '[ ] three', '3:5']);
});

test('Tab moves items in and out, with what is under them', () => {
  const rows = rowsOf(LIST);
  assert.deepEqual(shown(shift(rows, at(4, 0), 1).rows).slice(3, 5), ['    [ ] VPN', '  [ ] Read the design']);
  assert.deepEqual(shown(shift(rows, at(2, 0), -1).rows).slice(1, 4), ['  [x] The laptop', '[ ] The accounts', '  [ ] VPN']);
  assert.deepEqual(shown(shift(rows, over(1, 2, 2, 2), -1).rows).slice(0, 4), ['[ ] Set up the tools', '[x] The laptop', '[ ] The accounts', '  [ ] VPN']);
  // What is selected stays selected
  assert.deepEqual(shift(rows, over(1, 2, 2, 2), -1).selected, over(1, 2, 2, 2));
  // No further in than under the item above, and no further out than the edge: the items under it stay under it
  assert.deepEqual(shift(rows, at(1, 0), 1).rows, rows);
  assert.deepEqual(shift(rows, at(0, 0), 1).rows, rows);
  assert.deepEqual(shift(rows, at(0, 0), -1).rows, rows);
  // A remark doesn't move
  assert.deepEqual(shift(rows, at(5, 0), 1).rows, rows);
});

test('a row gets a checkbox or loses it, and an item is ticked', () => {
  const rows = rowsOf(LIST);
  assert.deepEqual(shown(box(rows, at(5, 2)).rows).slice(4), ['[ ] Read the design', '[ ] Ask around first']);
  assert.deepEqual(shown(box(rows, at(1, 0)).rows).slice(0, 3), ['[ ] Set up the tools', 'The laptop', '[ ] The accounts']);
  // Of several rows, those without one get one first
  const mixed = box(rows, over(3, 0, 5, 1));
  assert.deepEqual(shown(mixed.rows).slice(3), ['    [ ] VPN', '[ ] Read the design', '[ ] Ask around first']);
  assert.deepEqual(shown(box(mixed.rows, over(3, 0, 5, 1)).rows).slice(3), ['VPN', 'Read the design', 'Ask around first']);

  assert.deepEqual(shown(tick(rows, 0)).slice(0, 2), ['[x] Set up the tools', '  [x] The laptop']);
  assert.deepEqual(shown(tick(rows, 1)).slice(0, 2), ['[ ] Set up the tools', '  [ ] The laptop']);
  assert.deepEqual(tick(rows, 5), rows);
});

test('what is selected is linked to an address, and a link is changed or removed where the caret is', () => {
  const rows = rowsOf('- [ ] Read the design\n- [ ] Then https://issues.apache.org/jira/browse/HDDS-15638 and more');
  const url = 'https://github.com/apache/ozone/pull/10572';
  assert.deepEqual(made(link(rows, over(0, 5, 0, 15), url)), [
    `[ ] Read <the design|${url}>`,
    '[ ] Then <HDDS-15638|https://issues.apache.org/jira/browse/HDDS-15638> and more',
    '0:15'
  ]);
  // The caret alone: a link that shows as its address does
  assert.deepEqual(made(link(rows, at(0, 5), url))[0], `[ ] Read <apache/ozone#10572|${url}>the design`);
  assert.deepEqual(made(link(rows, at(0, 5), url))[2], '0:23');

  // In a link, or at an end of it: that link
  assert.deepEqual(linkAt(rows, {row: 1, offset: 9}), {from: 5, to: 15, url: 'https://issues.apache.org/jira/browse/HDDS-15638'});
  assert.equal(linkAt(rows, {row: 1, offset: 4}), undefined);
  assert.equal(linkAt(rows, {row: 0, offset: 4}), undefined);
  assert.deepEqual([4, 5, 9, 15, 16].map((offset) => atSeam(rows, {row: 1, offset})), [false, true, false, true, false]);
  // Its address changes, and what it shows as when that was its address
  assert.deepEqual(made(link(rows, at(1, 9), url)).slice(1), [`[ ] Then <apache/ozone#10572|${url}> and more`, '1:23']);
  const named = link(rows, over(0, 0, 0, 4), url).rows;
  assert.deepEqual(made(link(named, at(0, 2), 'https://example.com/read'))[0], '[ ] <Read|https://example.com/read> the design');
  // Without an address, it is text again
  assert.deepEqual(made(link(rows, at(1, 15))).slice(1), ['[ ] Then HDDS-15638 and more', '1:15']);
  // What a link says of its address stays with it when the address changes, and goes with the link
  const titled = rowsOf('- [ ] See [the test](https://example.com/old "Test.itWorks") there');
  assert.deepEqual(titled[0].parts[1], {text: 'the test', url: 'https://example.com/old', title: 'Test.itWorks'});
  assert.deepEqual(link(titled, at(0, 6), 'https://example.com/new').rows[0].parts[1], {text: 'the test', url: 'https://example.com/new', title: 'Test.itWorks'});
  assert.deepEqual(link(titled, at(0, 6)).rows[0].parts, [{text: 'See the test there'}]);
  // ... and with each half of it, and what is copied of it
  assert.deepEqual(split(titled, {row: 0, offset: 7}).rows.map(({parts}) => parts.find(({url}) => url)), [
    {text: 'the', url: 'https://example.com/old', title: 'Test.itWorks'},
    {text: ' test', url: 'https://example.com/old', title: 'Test.itWorks'}
  ]);
  assert.equal(copied(titled, over(0, 4, 0, 7)), '[the](https://example.com/old "Test.itWorks")');
  assert.deepEqual(link(rows, at(0, 3)), {rows, selected: at(0, 3)});
  // Over rows: each
  assert.deepEqual(made(link(rows, over(0, 9, 1, 4), url)).slice(0, 2), [
    `[ ] Read the <design|${url}>`,
    `[ ] <Then|${url}> <HDDS-15638|https://issues.apache.org/jira/browse/HDDS-15638> and more`
  ]);

  // What is typed next to a link isn't part of it
  assert.deepEqual(made(typeText(rows, at(1, 15), '!')).slice(1), ['[ ] Then <HDDS-15638|https://issues.apache.org/jira/browse/HDDS-15638>! and more', '1:16']);
  assert.deepEqual(made(typeText(rows, at(1, 5), 'in '))[1], '[ ] Then in <HDDS-15638|https://issues.apache.org/jira/browse/HDDS-15638> and more');
});

test('an address that is typed is a link after a space, and what starts a row in Markdown makes it that', () => {
  const text = 'See https://github.com/apache/ozone/pull/10572, or [the plan](https://example.com/plan) and C:\\[x] more';
  const typed: Row[] = [{depth: 0, done: false, parts: [{text}]}];
  const after = (written: string) => ({row: 0, offset: text.indexOf(written) + written.length});
  // Before the caret only
  assert.deepEqual(made(spaced(typed, after('10572, '))!), [
    '[ ] See <apache/ozone#10572|https://github.com/apache/ozone/pull/10572>, or [the plan](https://example.com/plan) and C:\\[x] more',
    `0:${'See apache/ozone#10572, '.length}`
  ]);
  assert.deepEqual(made(linkBefore(typed, after(' and C:\\[x]'))!), [
    '[ ] See <apache/ozone#10572|https://github.com/apache/ozone/pull/10572>, or <the plan|https://example.com/plan> and C:\\[x] more',
    `0:${'See apache/ozone#10572, or the plan and C:\\[x]'.length}`
  ]);
  assert.equal(spaced(typed, {row: 0, offset: 4}), undefined);
  assert.equal(linkBefore(rowsOf(LIST), {row: 0, offset: 5}), undefined);
  // ... and everywhere when the user leaves
  assert.deepEqual(shown(linkAll([...typed, {depth: 0, parts: [{text: 'https://example.com/a'}]}])!), [
    '[ ] See <apache/ozone#10572|https://github.com/apache/ozone/pull/10572>, or <the plan|https://example.com/plan> and C:\\[x] more',
    '<example.com/a|https://example.com/a>'
  ]);
  assert.equal(linkAll(rowsOf(LIST)), undefined);

  const remark = (text: string): Row[] => [{depth: 0, parts: [{text}]}];
  assert.deepEqual(made(spaced(remark('- '), {row: 0, offset: 2})!), ['• ', '0:0']);
  assert.deepEqual(made(spaced(remark('* later'), {row: 0, offset: 2})!), ['• later', '0:0']);
  assert.deepEqual(made(spaced(remark('[] '), {row: 0, offset: 3})!), ['[ ] ', '0:0']);
  assert.deepEqual(made(spaced(remark('[x] done'), {row: 0, offset: 4})!), ['[x] done', '0:0']);
  assert.deepEqual(made(spaced(remark('# Sprint 1'), {row: 0, offset: 2})!), ['# Sprint 1', '0:0']);
  assert.deepEqual(made(spaced(remark('### '), {row: 0, offset: 4})!), ['### ', '0:0']);
  // A bullet gets a checkbox where it is, and a heading is one of another size
  const under: Row[] = [{depth: 0, done: false, parts: [{text: 'a'}]}, {depth: 1, kind: 'bullet', parts: [{text: '[ ] b'}]}];
  assert.deepEqual(made(spaced(under, {row: 1, offset: 4})!), ['[ ] a', '  [ ] b', '1:0']);
  assert.deepEqual(made(spaced([{depth: 0, kind: 'h1', parts: [{text: '## Smaller'}]}], {row: 0, offset: 3})!), ['## Smaller', '0:0']);
  // Not further on in the row, not a number, not what is bold, and not in a row that is more already
  assert.equal(spaced(remark('a - '), {row: 0, offset: 4}), undefined);
  assert.equal(spaced(remark('1. '), {row: 0, offset: 3}), undefined);
  assert.equal(spaced(remark('#### '), {row: 0, offset: 5}), undefined);
  assert.equal(spaced([{depth: 0, parts: [{text: '- ', code: true}]}], {row: 0, offset: 2}), undefined);
  // ... but bold, as it is when typed before text that is
  assert.deepEqual(made(spaced([{depth: 0, parts: [{text: '- Guidance', bold: true}]}], {row: 0, offset: 2})!), ['• *Guidance*', '0:0']);
  assert.equal(spaced([{depth: 0, done: false, parts: [{text: '- '}]}], {row: 0, offset: 2}), undefined);
  assert.equal(spaced([{depth: 0, done: false, parts: [{text: '# '}]}], {row: 0, offset: 2}), undefined);
  assert.equal(spaced([{depth: 0, kind: 'bullet', parts: [{text: '- '}]}], {row: 0, offset: 2}), undefined);
  assert.equal(spaced([{depth: 0, kind: 'bullet', parts: [{text: '# '}]}], {row: 0, offset: 2}), undefined);
});

const PLAN = `# Sprint 1 — January 13–27, 2027

**Goal** — ship \`ozone admin\` with **[the design](https://example.com/design) done**

- [ ] Write it
  - Notes, not work:
    - [x] but this is
  - **S1** — started
- Parent: [HDDS-1](https://issues.apache.org/jira/browse/HDDS-1)

## Stretch

- [ ] More`;

test('a list has bullets and headings, and text that is bold or code', () => {
  const rows = rowsOf(PLAN);
  assert.deepEqual(shown(rows), [
    '# Sprint 1 — January 13–27, 2027',
    '*Goal* — ship `ozone admin` with <*the design*|https://example.com/design>* done*',
    '[ ] Write it',
    '  • Notes, not work:',
    '    [x] but this is',
    '  • *S1* — started',
    '• Parent: <HDDS-1|https://issues.apache.org/jira/browse/HDDS-1>',
    '## Stretch',
    '[ ] More'
  ]);
  // As text, it reads back the same, and is what was written
  assert.equal(writeItems(rows), PLAN);
  assert.deepEqual(rowsOf(writeItems(rows)), rows);
  // A bullet without a checkbox is a bullet whatever it starts with, and a heading is no smaller than the smallest
  assert.deepEqual(shown(rowsOf('* a\n+ b\n3) c\n  1. [X] d\n###### e ##\n---\n#f')), ['• a', '• b', '• c', '  [x] d', '### e', '#f']);
  // A checkbox without text is one still, and a bullet that says "[ ]" stays a bullet
  assert.deepEqual(shown(rowsOf('- [ ]\n- [x]\n- \\[ ]')), ['[ ] ', '[x] ', '• [ ]']);
  assert.equal(writeItems([{depth: 0, kind: 'bullet', parts: [{text: '[x]'}]}]), '- \\[x]');

  // What is bold is written at once, without the spaces around it, and what would end it early is kept from that
  const parts = [{text: ' a ', bold: true}, {text: 'b*c', bold: true, code: true}, {text: ' d**e` ', bold: true}, {text: 'f'}, {text: 'g', url: 'https://example.com/g', code: true}];
  assert.equal(writeParts(parts), ' **a `b*c` d\\*\\*e\\`** f[`g`](https://example.com/g)');
  assert.deepEqual(readParts(writeParts(parts)), [
    {text: ' '},
    {text: 'a ', bold: true},
    {text: 'b*c', bold: true, code: true},
    {text: ' d**e`', bold: true},
    {text: ' f'},
    {text: 'g', url: 'https://example.com/g', code: true}
  ]);
  assert.deepEqual(readParts('** not bold ** nor **this **, nor *this*, but `**code**` is code and 2 * 3 ** 4 is math'), [
    {text: '** not bold ** nor **this **, nor *this*, but '},
    {text: '**code**', code: true},
    {text: ' is code and 2 * 3 ** 4 is math'}
  ]);

  // Enter goes on with a bullet after a bullet, and with a remark after a heading; without text, each is a remark
  assert.deepEqual(made(split(rows, {row: 5, offset: 12})).slice(5, 7), ['  • *S1* — started', '  • ']);
  assert.deepEqual(made(split(rows, {row: 3, offset: 16})).slice(3, 6), ['  • Notes, not work:', '    • ', '    [x] but this is']);
  assert.deepEqual(made(split(rows, {row: 7, offset: 7})).slice(7, 10), ['## Stretch', '', '[ ] More']);
  assert.deepEqual(made(split(rows, {row: 7, offset: 2})).slice(7, 9), ['## St', 'retch']);
  const ended = split(split(rows, {row: 6, offset: 14}).rows, {row: 7, offset: 0});
  assert.deepEqual(made(ended).slice(6, 9), ['• Parent: <HDDS-1|https://issues.apache.org/jira/browse/HDDS-1>', '', '## Stretch']);
  assert.deepEqual(made(split([{depth: 0, kind: 'h1', parts: []}], {row: 0, offset: 0})), ['', '0:0']);
  // Backspace at its start: a bullet moves out, then is a remark, as a heading is at once
  assert.deepEqual(made(lift(rows, 3)).slice(2, 5), ['[ ] Write it', '• Notes, not work:', '  [x] but this is']);
  assert.deepEqual(made(lift(rows, 6))[6], 'Parent: <HDDS-1|https://issues.apache.org/jira/browse/HDDS-1>');
  assert.deepEqual(made(lift(rows, 0))[0], 'Sprint 1 — January 13–27, 2027');

  // Tab moves a bullet as it does an item, with what is under it; a heading stays at the edge, with nothing under it
  assert.deepEqual(shown(shift(rows, at(3, 0), -1).rows).slice(2, 6), ['[ ] Write it', '• Notes, not work:', '  [x] but this is', '  • *S1* — started']);
  assert.deepEqual(shift(rows, at(7, 0), 1).rows, rows);
  assert.deepEqual(shift(rows, at(8, 0), 1).rows, rows);
  assert.deepEqual(spots(rows, 7).map(({to, max}) => [to, max]), [[0, 0], [1, 0], [2, 0], [6, 0], [7, 0], [9, 0]]);
  // An item under a bullet: as far in as under it, as it is under an item
  assert.deepEqual(spots(rows, 4).find(({to}) => to === 4), {to: 4, min: 1, max: 2});
  assert.deepEqual(made(move(rows, at(7, 1), 1)).slice(6), ['• Parent: <HDDS-1|https://issues.apache.org/jira/browse/HDDS-1>', '[ ] More', '## Stretch', '8:1']);

  // The buttons: a checkbox or none, a bullet or none, and a heading from the largest to none
  const kinds = (edit: Edit) => edit.rows.slice(2, 5).map(startOf);
  assert.deepEqual(kinds(box(rows, over(2, 0, 4, 1))), ['[ ] ', '[ ] ', '[x] ']);
  assert.deepEqual(kinds(box(rows, at(4, 0))), ['[ ] ', '• ', '']);
  assert.deepEqual(kinds(bullet(rows, over(2, 0, 4, 1))), ['• ', '• ', '• ']);
  assert.deepEqual(kinds(bullet(rows, at(3, 0))), ['[ ] ', '', '[x] ']);
  // ... and a bullet that gets a checkbox, or loses its dot, is where it was only as long as it is of the list
  assert.deepEqual(shown(box(rows, at(3, 0)).rows).slice(2, 5), ['[ ] Write it', '  [ ] Notes, not work:', '    [x] but this is']);
  assert.deepEqual(shown(bullet(rows, at(3, 0)).rows).slice(2, 5), ['[ ] Write it', 'Notes, not work:', '[x] but this is']);
  let heading = rows;
  const sizes = [1, 2, 3, 4].map(() => startOf((heading = head(heading, at(8, 2)).rows)[8]));
  assert.deepEqual(sizes, ['# ', '## ', '### ', '']);
  assert.deepEqual(head(rows, over(7, 0, 8, 1)).rows.slice(7).map(startOf), ['### ', '### ']);
  // What was put under an item for its links isn't told with a row that isn't one
  assert.equal(bullet([{depth: 0, done: false, parts: [{text: 'a'}], subs: 'HDDS-12'}], at(0, 0)).rows[0].subs, undefined);
  assert.deepEqual(tick(rows, 3), rows);

  // What is pasted keeps what it is, under the row it is put in
  const pasted = insert(rowsOf('- [ ] a\n  - [ ] '), {row: 1, offset: 0}, readPasted('- one\n  - [x] two\n# Three\nfour'));
  assert.deepEqual(made(pasted), ['[ ] a', '  • one', '    [x] two', '# Three', 'four', '4:4']);
  assert.deepEqual(readPasted('# Only a heading'), [{depth: 0, kind: 'h1', parts: [{text: 'Only a heading'}]}]);
  assert.deepEqual(made(insert(rows, {row: 7, offset: 7}, readPasted(' **goals**'))).slice(7, 8), ['## Stretch *goals*']);
  // ... and what is copied reads back
  assert.equal(copied(rows, over(0, 0, 2, 5)), PLAN.split('\n').slice(0, 5).join('\n').replace('Write it', 'Write'));
  assert.equal(copied(rows, over(1, 0, 1, 6)), '**Goal** —');
});

test('what is selected is bold or code, and "**" and "`" make it that as they are typed', () => {
  const rows = rowsOf('- [ ] Read the design\n- [ ] Then [the plan](https://example.com/plan) and more');
  const bold = mark(rows, over(0, 5, 1, 8), 'bold');
  assert.deepEqual(made(bold), ['[ ] Read *the design*', '[ ] *Then *<*the*|https://example.com/plan>< plan|https://example.com/plan> and more', '1:8']);
  // All of it is: it is not anymore. Some of it is: all of it is
  assert.deepEqual(shown(mark(bold.rows, over(0, 9, 1, 5), 'bold').rows), ['[ ] Read *the *design', '[ ] Then <*the*|https://example.com/plan>< plan|https://example.com/plan> and more']);
  assert.deepEqual(shown(mark(bold.rows, over(0, 0, 0, 8), 'bold').rows)[0], '[ ] *Read the design*');
  assert.deepEqual(shown(mark(bold.rows, over(0, 0, 1, 23), 'bold').rows), ['[ ] *Read the design*', '[ ] *Then *<*the plan*|https://example.com/plan>* and more*']);
  // Code, of what is bold too; a link stays a link
  assert.deepEqual(shown(mark(bold.rows, over(1, 2, 1, 7), 'code').rows)[1], '[ ] *Th**`en `*<*`th`*|https://example.com/plan><*e*|https://example.com/plan>< plan|https://example.com/plan> and more');
  assert.deepEqual(mark(rows, at(0, 3), 'bold'), {rows, selected: at(0, 3)});

  // What is typed where a part ends is as what is before it, and at the start of a row as what follows
  assert.deepEqual([0, 5, 6, 15].map((offset) => styleAt(bold.rows, {row: 0, offset})), [{}, {}, {bold: true}, {bold: true}]);
  assert.deepEqual([0, 5, 8].map((offset) => styleAt(bold.rows, {row: 1, offset})), [{bold: true}, {bold: true}, {bold: true}]);
  assert.deepEqual(made(typeText(bold.rows, at(0, 15), '!', {bold: true}))[0], '[ ] Read *the design!*');
  assert.deepEqual(made(typeText(bold.rows, at(0, 15), '!'))[0], '[ ] Read *the design*!');
  // ... but never part of a link
  assert.deepEqual(made(typeText(bold.rows, at(1, 8), '!', styleAt(bold.rows, {row: 1, offset: 8})))[1], '[ ] *Then *<*the*|https://example.com/plan>*!*< plan|https://example.com/plan> and more');
  assert.deepEqual([4, 5, 8, 13, 14].map((offset) => atSeam(bold.rows, {row: 1, offset})), [false, true, true, true, false]);
  assert.deepEqual([4, 5, 15].map((offset) => atSeam(bold.rows, {row: 0, offset})), [false, true, true]);

  // The last "*" of "**bold**" and the last "`" of "`code`": what is between them is that, and the caret is after it
  const typed = (text: string, offset = text.length) => closed([{depth: 0, parts: [{text}]}], {row: 0, offset});
  assert.deepEqual(made(typed('see **the plan**')!), ['see *the plan*', '0:12']);
  assert.deepEqual(made(typed('run `mvn test` now', 14)!), ['run `mvn test` now', '0:12']);
  assert.deepEqual(made(typed('a `b` and `c`')!), ['a `b` and `c`', '0:11']);
  for (const not of ['see **the plan*', '** the plan**', '**the plan **', '****', '``', 'a*b**', 'no `code']) assert.equal(typed(not), undefined, not);
  // In a link and in what is bold, it stays those; in code, "**" is what it says
  const inLink = closed([{depth: 0, parts: [{text: 'see `it`', url: 'https://example.com/it', bold: true}]}], {row: 0, offset: 8})!;
  assert.deepEqual(made(inLink), ['<*see *|https://example.com/it><*`it`*|https://example.com/it>', '0:6']);
  assert.equal(closed([{depth: 0, parts: [{text: 'a **b**', code: true}]}], {row: 0, offset: 7}), undefined);
  // An address in code is what it says, and one in what is bold is a bold link
  assert.deepEqual(shown(linkAll([{depth: 0, parts: [{text: 'https://example.com/a', code: true}, {text: ' https://example.com/b', bold: true}]}])!), [
    '`https://example.com/a`* *<*example.com/b*|https://example.com/b>'
  ]);
});

test('rows move up and down with what is under them, past the row before or after that is as far in', () => {
  const rows = rowsOf(LIST);
  const [tools, laptop, accounts, vpn, design, remark] = shown(rows);
  // Down and up again, with what is under it; the caret stays in its text
  const down = move(rows, at(0, 3), 1);
  assert.deepEqual(made(down), [design, tools, laptop, accounts, vpn, remark, '1:3']);
  assert.deepEqual(made(move(down.rows, down.selected, -1)), [...shown(rows), '0:3']);
  assert.deepEqual(made(move(rows, at(4, 2), -1)), [design, tools, laptop, accounts, vpn, remark, '0:2']);
  // Under an item: among the items under it
  assert.deepEqual(made(move(rows, at(2, 5), -1)), [tools, accounts, vpn, laptop, design, remark, '1:5']);
  assert.deepEqual(made(move(rows, at(1, 0), 1)), [tools, accounts, vpn, laptop, design, remark, '3:0']);
  // ... and not past it, nor out of it
  for (const [row, by] of [[1, -1], [2, 1], [3, -1], [3, 1]] as Array<[number, 1 | -1]>) {
    assert.deepEqual(move(rows, at(row, 1), by), {rows, selected: at(row, 1)}, `row ${row} by ${by}`);
  }
  // Nor past the first row or the last
  assert.deepEqual(move(rows, at(0, 0), -1), {rows, selected: at(0, 0)});
  assert.deepEqual(move(rows, at(5, 0), 1), {rows, selected: at(5, 0)});

  // A remark among items: it passes an item with what is under it, and an item passes it
  const up = move(rows, at(5, 3), -1);
  assert.deepEqual(made(up), [tools, laptop, accounts, vpn, remark, design, '4:3']);
  assert.deepEqual(made(move(up.rows, up.selected, -1)), [remark, tools, laptop, accounts, vpn, design, '0:3']);
  assert.deepEqual(made(move(rows, at(4, 0), 1)), [tools, laptop, accounts, vpn, remark, design, '5:0']);
  assert.deepEqual(made(move(up.rows, at(0, 0), 1)), [remark, tools, laptop, accounts, vpn, design, '1:0']);
  // ... but an item under another doesn't leave it for a remark
  assert.deepEqual(move(up.rows, at(3, 0), 1).rows, up.rows);

  // Several rows: together, and they stay selected
  const more = rowsOf('- [ ] a\n- [ ] b\n  - [ ] c\n- [ ] d\n- [ ] e');
  const together = move(more, over(0, 1, 1, 0), 1);
  assert.deepEqual([shown(together.rows), together.selected], [['[ ] d', '[ ] a', '[ ] b', '  [ ] c', '[ ] e'], over(1, 1, 2, 0)]);
  const back = move(more, over(3, 0, 4, 1), -1);
  assert.deepEqual([shown(back.rows), back.selected], [['[ ] a', '[ ] d', '[ ] e', '[ ] b', '  [ ] c'], over(1, 0, 2, 1)]);
  // What is under the last of them goes along, selected or not
  const under = move(more, over(0, 0, 1, 1), 1);
  assert.deepEqual(shown(under.rows), ['[ ] d', '[ ] a', '[ ] b', '  [ ] c', '[ ] e']);
  // All the items under one can't move among themselves
  assert.deepEqual(move(rows, over(1, 2, 3, 1), -1), {rows, selected: over(1, 2, 3, 1)});
  assert.deepEqual(move(rows, over(1, 2, 3, 1), 1), {rows, selected: over(1, 2, 3, 1)});
});

test('a row is put anywhere that keeps the other rows under what they are under, with what is under it', () => {
  const rows = rowsOf(LIST);
  const [tools, laptop, accounts, vpn, design, remark] = shown(rows);
  // An item, with what is under it: not among those, as far in as the rows around allow
  assert.deepEqual(spots(rows, 2), [
    {to: 0, min: 0, max: 0},
    // Between an item and the first under it: under it too
    {to: 1, min: 1, max: 1},
    // Where it is: moved out, or in under the item before
    {to: 2, min: 0, max: 2},
    {to: 5, min: 0, max: 1},
    // After a remark: at the edge
    {to: 6, min: 0, max: 0}
  ]);
  assert.deepEqual(spots(rows, 0), [
    {to: 0, min: 0, max: 0},
    {to: 5, min: 0, max: 1},
    {to: 6, min: 0, max: 0}
  ]);
  // A remark: only where no item after it is under another
  assert.deepEqual(spots(rows, 5), [
    {to: 0, min: 0, max: 0},
    {to: 4, min: 0, max: 0},
    {to: 5, min: 0, max: 0}
  ]);

  const put = (at: number, to: number, depth: number) => shown(place(rows, at, to, depth).rows);
  assert.deepEqual(put(2, 0, 0), ['[ ] The accounts', '  [ ] VPN', tools, laptop, design, remark]);
  assert.deepEqual(put(2, 1, 1), [tools, accounts, vpn, laptop, design, remark]);
  assert.deepEqual(put(2, 5, 1), [tools, laptop, design, accounts, vpn, remark]);
  assert.deepEqual(put(2, 5, 0), [tools, laptop, design, '[ ] The accounts', '  [ ] VPN', remark]);
  assert.deepEqual(put(2, 6, 0), [tools, laptop, design, remark, '[ ] The accounts', '  [ ] VPN']);
  // Where it is, moved out or in
  assert.deepEqual(put(2, 2, 0), [tools, laptop, '[ ] The accounts', '  [ ] VPN', design, remark]);
  assert.deepEqual(put(2, 2, 2), [tools, laptop, '    [ ] The accounts', '      [ ] VPN', design, remark]);
  assert.deepEqual(put(2, 2, 1), shown(rows));
  assert.deepEqual(put(0, 6, 0), [design, remark, tools, laptop, accounts, vpn]);
  assert.deepEqual(put(0, 5, 1), [design, '  [ ] Set up the tools', '    [x] The laptop', '    [ ] The accounts', '      [ ] VPN', remark]);
  assert.deepEqual(put(5, 0, 0), [remark, tools, laptop, accounts, vpn, design]);
  assert.deepEqual(put(5, 4, 0), [tools, laptop, accounts, vpn, remark, design]);

  // What is selected stays on its text: in what moves, and in what it passes
  const selected = (at: number, to: number, from: Selected) => place(rows, at, to, 0, from).selected;
  assert.deepEqual(selected(2, 0, over(2, 4, 3, 1)), over(0, 4, 1, 1));
  assert.deepEqual(selected(2, 0, over(0, 1, 4, 2)), over(2, 1, 4, 2));
  assert.deepEqual(selected(2, 6, over(3, 2, 5, 3)), over(5, 2, 3, 3));
  assert.deepEqual(selected(2, 5, at(4, 1)), at(2, 1));
  assert.equal(place(rows, 2, 0, 0).selected, undefined);

  // Every place leaves the row as far in as asked, and every other row under the item that it was under
  const textOf = ({parts}: Row) => parts.map(({text}) => text).join('');
  /** What each row is under, by their texts. */
  const parents = (all: Row[]): Map<string, string | undefined> => {
    const above: string[] = [];
    return new Map(
      all.map((row) => {
        above.length = row.done === undefined ? 0 : row.depth;
        const parent = above[above.length - 1];
        if (row.done !== undefined) above.push(textOf(row));
        return [textOf(row), parent];
      })
    );
  };
  for (const list of [LIST, '- [ ] a\n  - [ ] b\n    - [ ] c\n  - [ ] d\nnote\n- [ ] e\n  - [ ] f\n- [ ] g', 'one\ntwo\n- [ ] a\n  - [ ] b\nthree']) {
    const all = rowsOf(list);
    const before = parents(all);
    all.forEach((row, from) => {
      for (const {to, min, max} of spots(all, from)) {
        for (let depth = min; depth <= max; depth++) {
          const after = place(all, from, to, depth).rows;
          const where = `${JSON.stringify(list)}: row ${from} before ${to}, ${depth} in`;
          assert.deepEqual(after.map(textOf).sort(), all.map(textOf).sort(), where);
          assert.equal(after.find((other) => textOf(other) === textOf(row))!.depth, depth, where);
          const now = parents(after);
          for (const [text, parent] of before) if (text !== textOf(row)) assert.equal(now.get(text), parent, `${where}: ${text}`);
        }
      }
    });
  }
});

// Issues in Apache's Jira, with their subtasks as Jira has them: in its order, to do or not anymore
const SUBTASKS: Record<string, Subtask[]> = {
  'HDDS-1': [
    {key: 'HDDS-12', open: true},
    {key: 'HDDS-11', open: false},
    {key: 'HDDS-13', open: true}
  ],
  'HDDS-2': [{key: 'HDDS-21', open: true}]
};
const subtasksOf = (key: string): Subtask[] => SUBTASKS[key] || [];
const jira = (key: string, text = key) => `[${text}](${issueUrl(key)})`;
/** Rows with their links as the keys of the issues they are to, and what was put under each already. */
const linked = (rows: Row[]): string[] =>
  rows.map(({depth, done, parts, subs}) => {
    const text = parts.map((part) => (part.url ? `<${part.text}>` : part.text)).join('');
    return `${'  '.repeat(depth)}${done === undefined ? '' : done ? '[x] ' : '[ ] '}${text}${subs === undefined ? '' : ` {${subs}}`}`;
  });

test('the subtasks of an issue are put under the item that links to it: those to do, in the order of Jira, once', () => {
  const rows = rowsOf(
    [
      `- [x] Ship ${jira('HDDS-1')} first`,
      '  - [ ] A note of mine',
      '    - [ ] with a detail',
      `- [ ] ${jira('RATIS-9')} has none`,
      `  - [ ] ${jira('HDDS-2', 'The design')}`,
      `A remark about ${jira('HDDS-1')} gets none`
    ].join('\n')
  );
  const put = withSubtasks(rows, subtasksOf)!;
  // After what is under the item, one further in than it; the one that is resolved isn't put, but was seen
  assert.deepEqual(linked(put), [
    '[x] Ship <HDDS-1> first {HDDS-12 HDDS-11 HDDS-13}',
    '  [ ] A note of mine',
    '    [ ] with a detail',
    '  [ ] <HDDS-12>',
    '  [ ] <HDDS-13>',
    '[ ] <RATIS-9> has none',
    '  [ ] <The design> {HDDS-21}',
    '    [ ] <HDDS-21>',
    'A remark about <HDDS-1> gets none'
  ]);
  assert.deepEqual(put[3], {depth: 1, done: false, parts: [{text: 'HDDS-12', url: issueUrl('HDDS-12')}]});
  // The rows that were there are as they were
  assert.deepEqual([put[1], put[2], put[5], put[8]], [rows[1], rows[2], rows[3], rows[5]]);
  assert.deepEqual(shown(rows).length, 6);
  // Once: there is nothing more to put
  assert.equal(withSubtasks(put, subtasksOf), undefined);
  assert.equal(withSubtasks(rowsOf(LIST), subtasksOf), undefined);
  assert.equal(withSubtasks(rowsOf(''), subtasksOf), undefined);

  // One that the user took away doesn't come back, nor one that is done now, or to do again
  const without = cut(put, over(2, 13, 3, 7)).rows;
  assert.deepEqual(linked(without).slice(0, 4), ['[x] Ship <HDDS-1> first {HDDS-12 HDDS-11 HDDS-13}', '  [ ] A note of mine', '    [ ] with a detail', '  [ ] <HDDS-13>']);
  assert.equal(withSubtasks(without, subtasksOf), undefined);
  const turned = (key: string): Subtask[] => subtasksOf(key).map((each) => ({...each, open: !each.open}));
  assert.equal(withSubtasks(without, turned), undefined);

  // A subtask that comes later is put after the others, as Jira has it, when it is to do
  const later = (key: string): Subtask[] => (key === 'HDDS-1' ? [{key: 'HDDS-10', open: true}, ...subtasksOf(key), {key: 'HDDS-14', open: false}] : subtasksOf(key));
  const more = withSubtasks(without, later)!;
  assert.deepEqual(linked(more).slice(0, 6), [
    '[x] Ship <HDDS-1> first {HDDS-12 HDDS-11 HDDS-13 HDDS-10 HDDS-14}',
    '  [ ] A note of mine',
    '    [ ] with a detail',
    '  [ ] <HDDS-13>',
    '  [ ] <HDDS-10>',
    '[ ] <RATIS-9> has none'
  ]);
  assert.equal(withSubtasks(more, later), undefined);
});

test('a subtask that is under its item already is not put twice', () => {
  // The user wrote one of them there, with what is under it; another is linked to elsewhere, which doesn't count
  const rows = rowsOf(
    [`- [ ] ${jira('HDDS-1')}`, `  - [x] Mine: ${jira('HDDS-13', 'the last one')}`, `    - [ ] and ${jira('HDDS-11')}`, `- [ ] Elsewhere: ${jira('HDDS-12')}`].join('\n')
  );
  const put = withSubtasks(rows, subtasksOf)!;
  assert.deepEqual(linked(put), [
    '[ ] <HDDS-1> {HDDS-12 HDDS-11 HDDS-13}',
    '  [x] Mine: <the last one>',
    '    [ ] and <HDDS-11>',
    '  [ ] <HDDS-12>',
    '[ ] Elsewhere: <HDDS-12>'
  ]);
  assert.equal(withSubtasks(put, subtasksOf), undefined);

  // An item that links to two issues has the subtasks of both, and one that links twice to an issue has them once
  const both = withSubtasks(rowsOf(`- [ ] ${jira('HDDS-2')} after ${jira('HDDS-1')}, see ${jira('HDDS-2', 'its design')}`), subtasksOf)!;
  assert.deepEqual(linked(both), [
    '[ ] <HDDS-2> after <HDDS-1>, see <its design> {HDDS-21 HDDS-12 HDDS-11 HDDS-13}',
    '  [ ] <HDDS-21>',
    '  [ ] <HDDS-12>',
    '  [ ] <HDDS-13>'
  ]);
  // Two items that link to the same issue each have them
  const twice = withSubtasks(rowsOf(`- [ ] ${jira('HDDS-2')}\n- [ ] ${jira('HDDS-2')} again`), subtasksOf)!;
  assert.deepEqual(linked(twice), ['[ ] <HDDS-2> {HDDS-21}', '  [ ] <HDDS-21>', '[ ] <HDDS-2> again {HDDS-21}', '  [ ] <HDDS-21>']);
  // ... unless one is under the other: what is further in is under both
  const nested = withSubtasks(rowsOf(`- [ ] ${jira('HDDS-2')}\n  - [ ] ${jira('HDDS-2')} again`), subtasksOf)!;
  assert.deepEqual(linked(nested), ['[ ] <HDDS-2> {HDDS-21}', '  [ ] <HDDS-2> again {HDDS-21}', '    [ ] <HDDS-21>']);
  assert.deepEqual([hasSubtask(nested, 0, 'HDDS-21'), hasSubtask(nested, 1, 'HDDS-21')], [true, true]);
});

test('the user chooses which subtasks are under an item', () => {
  const rows = withSubtasks(rowsOf(`- [ ] ${jira('HDDS-1')}\n  - [ ] A note of mine\n- [ ] Elsewhere: ${jira('HDDS-12')}\n- [ ] ${jira('HDDS-2')}`), subtasksOf)!;
  assert.deepEqual(linked(rows), [
    '[ ] <HDDS-1> {HDDS-12 HDDS-11 HDDS-13}',
    '  [ ] A note of mine',
    '  [ ] <HDDS-12>',
    '  [ ] <HDDS-13>',
    '[ ] Elsewhere: <HDDS-12>',
    '[ ] <HDDS-2> {HDDS-21}',
    '  [ ] <HDDS-21>'
  ]);
  const under = (all: Row[], row: number) => ['HDDS-11', 'HDDS-12', 'HDDS-13', 'HDDS-21'].filter((key) => hasSubtask(all, row, key));
  assert.deepEqual([under(rows, 0), under(rows, 4), under(rows, 5), under(rows, 1)], [['HDDS-12', 'HDDS-13'], [], ['HDDS-21'], []]);

  // One more: after what is under the item, with the caret in it
  const added = setSubtask(rows, 0, 'HDDS-11', true);
  assert.deepEqual(linked(added.rows).slice(0, 6), [
    '[ ] <HDDS-1> {HDDS-12 HDDS-11 HDDS-13}',
    '  [ ] A note of mine',
    '  [ ] <HDDS-12>',
    '  [ ] <HDDS-13>',
    '  [ ] <HDDS-11>',
    '[ ] Elsewhere: <HDDS-12>'
  ]);
  // What the user chose is theirs from then on: one they took away before it was ever put there doesn't come
  const early = setSubtask(rowsOf(`- [ ] ${jira('HDDS-1')}`), 0, 'HDDS-12', false).rows;
  assert.deepEqual(linked(early), ['[ ] <HDDS-1> {HDDS-12}']);
  assert.deepEqual(linked(withSubtasks(early, subtasksOf)!), ['[ ] <HDDS-1> {HDDS-12 HDDS-11 HDDS-13}', '  [ ] <HDDS-13>']);
  assert.deepEqual(added.selected, at(4, 'HDDS-11'.length));
  assert.deepEqual(under(added.rows, 0), ['HDDS-11', 'HDDS-12', 'HDDS-13']);
  // ... under the last item too
  const last = setSubtask(rows, 5, 'HDDS-22', true);
  assert.deepEqual([linked(last.rows).slice(5), last.selected], [['[ ] <HDDS-2> {HDDS-21 HDDS-22}', '  [ ] <HDDS-21>', '  [ ] <HDDS-22>'], at(7, 7)]);

  // One less: its row goes with what is under it, and the caret is at the end of the item. The same issue elsewhere stays
  const noted = insert(added.rows, {row: 2, offset: 7}, readPasted('- [ ] x\n  - [ ] why it waits')).rows;
  assert.deepEqual(linked(noted).slice(2, 5), ['  [ ] <HDDS-12>x', '    [ ] why it waits', '  [ ] <HDDS-13>']);
  const removed = setSubtask(noted, 0, 'HDDS-12', false);
  assert.deepEqual(linked(removed.rows), [
    '[ ] <HDDS-1> {HDDS-12 HDDS-11 HDDS-13}',
    '  [ ] A note of mine',
    '  [ ] <HDDS-13>',
    '  [ ] <HDDS-11>',
    '[ ] Elsewhere: <HDDS-12>',
    '[ ] <HDDS-2> {HDDS-21}',
    '  [ ] <HDDS-21>'
  ]);
  assert.deepEqual(removed.selected, at(0, 'HDDS-1'.length));
  assert.deepEqual(under(removed.rows, 0), ['HDDS-11', 'HDDS-13']);
  // ... and it doesn't come back by itself
  assert.equal(withSubtasks(removed.rows, subtasksOf), undefined);
  // One that isn't there: nothing goes
  assert.deepEqual(linked(setSubtask(rows, 5, 'HDDS-22', false).rows), linked(rows).map((row) => row.replace('{HDDS-21}', '{HDDS-21 HDDS-22}')));
  // The last one of an item
  assert.deepEqual(linked(setSubtask(rows, 5, 'HDDS-21', false).rows).slice(4), ['[ ] Elsewhere: <HDDS-12>', '[ ] <HDDS-2> {HDDS-21}']);
});

test('what was put under an item stays told with its link, whatever the user does with the row', () => {
  const rows = withSubtasks(rowsOf(`- [ ] See ${jira('HDDS-2')} first`), subtasksOf)!;
  assert.deepEqual(linked(rows), ['[ ] See <HDDS-2> first {HDDS-21}', '  [ ] <HDDS-21>']);
  const offset = (text: string) => 'See HDDS-2 first'.indexOf(text) + text.length;
  // Enter after the link, at the end of the row, and at its start: the row with the link is told of
  assert.deepEqual(linked(split(rows, {row: 0, offset: offset('HDDS-2')}).rows), ['[ ] See <HDDS-2> {HDDS-21}', '[ ]  first', '  [ ] <HDDS-21>']);
  assert.deepEqual(linked(split(rows, {row: 0, offset: offset('first')}).rows), ['[ ] See <HDDS-2> first {HDDS-21}', '  [ ] ', '  [ ] <HDDS-21>']);
  assert.deepEqual(linked(split(rows, {row: 0, offset: 0}).rows), ['[ ] ', '[ ] See <HDDS-2> first {HDDS-21}', '  [ ] <HDDS-21>']);
  // ... and before the link: the link goes down, with what was put under it
  const before = split(rows, {row: 0, offset: offset('See ')}).rows;
  assert.deepEqual(linked(before), ['[ ] See ', '[ ] <HDDS-2> first {HDDS-21}', '  [ ] <HDDS-21>']);
  // So the subtask that the user takes away under it then doesn't come back
  const taken = setSubtask(before, 1, 'HDDS-21', false).rows;
  assert.deepEqual(linked(taken), ['[ ] See ', '[ ] <HDDS-2> first {HDDS-21}']);
  assert.equal(withSubtasks(taken, subtasksOf), undefined);
  // Between two links: both rows are told of
  const two = withSubtasks(rowsOf(`- [ ] ${jira('HDDS-2')} and ${jira('HDDS-1')}`), subtasksOf)!;
  assert.deepEqual(linked(split(two, {row: 0, offset: 'HDDS-2 and '.length}).rows).slice(0, 2), [
    '[ ] <HDDS-2> and  {HDDS-21 HDDS-12 HDDS-11 HDDS-13}',
    '[ ] <HDDS-1> {HDDS-21 HDDS-12 HDDS-11 HDDS-13}'
  ]);

  // Ticked, moved in, typed in, linked again, moved: the same
  const other = [{depth: 0, done: false, parts: [{text: 'Above'}]}, ...rows];
  const changes: Array<[string, Row[]]> = [
    ['ticked', tick(other, 1)],
    ['moved in', shift(other, at(1, 0), 1).rows],
    ['typed in', typeText(other, at(1, 3), '!').rows],
    ['its link named', link(other, over(1, 0, 1, 3), 'https://example.com/see').rows],
    ['moved up', move(other, at(1, 0), -1).rows]
  ];
  for (const [what, changed] of changes) {
    assert.deepEqual(changed.find(({parts}) => parts.some(({url}) => url === issueUrl('HDDS-2')))!.subs, 'HDDS-21', what);
    assert.equal(withSubtasks(changed, subtasksOf), undefined, what);
  }
  // Without its checkbox it is a remark, which has nothing under it
  assert.deepEqual(linked(box(rows, at(0, 0)).rows), ['See <HDDS-2> first', '[ ] <HDDS-21>']);
});
