// What to get done, written as it shows: what the editor makes of its rows, and the text they are kept as.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readItems, writeItems} from '../app/src/lib/goals.ts';
import {
  besideLink,
  box,
  copied,
  cut,
  insert,
  joinNext,
  lift,
  link,
  linkAll,
  linkAt,
  linkBefore,
  readPasted,
  readRows,
  shift,
  spaced,
  split,
  tick,
  tidy,
  typeText,
  type Edit,
  type Row,
  type Selected
} from '../app/src/lib/items.ts';

const rowsOf = (text: string): Row[] => tidy(readRows(text));
const at = (row: number, offset: number): Selected => ({from: {row, offset}, to: {row, offset}});
const over = (fromRow: number, fromOffset: number, toRow: number, toOffset: number): Selected => ({
  from: {row: fromRow, offset: fromOffset},
  to: {row: toRow, offset: toOffset}
});

/** Rows as they show: moved in by two spaces each time, "[ ]" or "[x]" for an item, links as "<text|address>". */
const shown = (rows: Row[]): string[] =>
  rows.map(({depth, done, parts}) => {
    const text = parts.map((part) => (part.url ? `<${part.text}|${part.url}>` : part.text)).join('');
    return `${'  '.repeat(depth)}${done === undefined ? '' : done ? '[x] ' : '[ ] '}${text}`;
  });

/** ... with the caret after them, as "row:offset". */
const made = ({rows, selected}: Edit): string[] => [...shown(rows), `${selected.to.row}:${selected.to.offset}`];

const LIST = `- Set up the tools
  - [x] The laptop
  - The accounts
    - VPN
- Read the design
Ask around first`;

test('the rows are kept as text that reads back the same', () => {
  const rows = rowsOf(LIST);
  assert.deepEqual(shown(rows), ['[ ] Set up the tools', '  [x] The laptop', '  [ ] The accounts', '    [ ] VPN', '[ ] Read the design', 'Ask around first']);
  assert.equal(writeItems(rows), '- [ ] Set up the tools\n  - [x] The laptop\n  - [ ] The accounts\n    - [ ] VPN\n- [ ] Read the design\nAsk around first');
  assert.deepEqual(rowsOf(writeItems(rows)), rows);

  // A text written by hand reads the same once the rows are kept, in the one way they are written
  const byHand = '* a\n  * [x] b\n    * [https\\://github.com/apache/ozone/pull/1](https://github.com/apache/ozone/pull/1)\n\n1. [ ] c, or https://github.com/apache/ozone/issues/7.\nnot a list';
  const kept = '- [ ] a\n  - [x] b\n    - [ ] [apache/ozone#1](https://github.com/apache/ozone/pull/1)\n- [ ] c, or [apache/ozone#7](https://github.com/apache/ozone/issues/7).\nnot a list';
  assert.equal(writeItems(rowsOf(byHand)), kept);
  assert.deepEqual(rowsOf(kept), rowsOf(byHand));

  // Text that would mean something else is kept from it: a link's own brackets, an address that would end it, "\"
  const odd: Row[] = [
    {depth: 0, done: false, parts: [{text: 'See [a] (b) C:\\[x] '}, {text: 'KEY-1: [draft] A \\ title', url: 'https://example.com/a_(b)?q=<1 2>'}]},
    {depth: 0, parts: [{text: '- not an item'}]},
    {depth: 0, parts: [{text: '12. nor this, '}, {text: 'apache/ozone#7', url: 'https://github.com/apache/ozone/issues/7'}, {text: '.'}]},
    {depth: 0, parts: [{text: '-'}]}
  ];
  const text = writeItems(odd);
  assert.deepEqual(text.split('\n'), [
    '- [ ] See [a] (b) C:\\\\[x] [KEY-1: \\[draft\\] A \\\\ title](https://example.com/a_%28b%29?q=%3C1%202%3E)',
    '\\- not an item',
    '12\\. nor this, [apache/ozone#7](https://github.com/apache/ozone/issues/7).',
    '-'
  ]);
  assert.deepEqual(shown(rowsOf(text)), [
    '[ ] See [a] (b) C:\\[x] <KEY-1: [draft] A \\ title|https://example.com/a_%28b%29?q=%3C1%202%3E>',
    '- not an item',
    '12. nor this, <apache/ozone#7|https://github.com/apache/ozone/issues/7>.',
    '-'
  ]);
  // ... and reads back as a pull request or an issue all the same
  assert.deepEqual(readItems(text)[2].parts[1].ref, {repo: 'apache/ozone', number: 7});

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
  // There is always a row to write in
  assert.deepEqual(tidy([]), [{depth: 0, done: false, parts: []}]);
  assert.deepEqual(rowsOf(''), [{depth: 0, done: false, parts: []}]);
});

test('Enter starts a row, and ends the list from an item without text', () => {
  const rows = rowsOf(LIST);
  // In the middle: the rest goes down, not done
  assert.deepEqual(made(split(rows, {row: 1, offset: 4})).slice(1, 3), ['  [x] The ', '  [ ] laptop']);
  assert.deepEqual(made(split(rows, {row: 1, offset: 4})).pop(), '2:0');
  // At the end: an empty item of the same kind, which the items under the row are under now
  assert.deepEqual(made(split(rows, {row: 2, offset: 12})).slice(2, 5), ['  [ ] The accounts', '  [ ] ', '    [ ] VPN']);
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
  const first = rowsOf('A remark\n- An item');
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
  const linked = rowsOf('- See [the plan](https://example.com/plan) first');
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
  const list = readPasted('- [x] one\n  - two\nand a remark\n- three');
  assert.deepEqual(made(insert(rows, {row: 2, offset: 12}, list)).slice(2, 7), ['  [ ] The accountsone', '    [ ] two', 'and a remark', '[ ] three', '  [ ] VPN']);
  // ... unless it is empty: then it is the first of the list
  const empty = split(rows, {row: 2, offset: 12}).rows;
  assert.deepEqual(made(insert(empty, {row: 3, offset: 0}, list)).slice(2, 7), ['  [ ] The accounts', '  [x] one', '    [ ] two', 'and a remark', '[ ] three']);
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
  const rows = rowsOf('- Read the design\n- Then https://issues.apache.org/jira/browse/HDDS-15638 and more');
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
  assert.deepEqual([4, 5, 9, 15, 16].map((offset) => besideLink(rows, {row: 1, offset})), [false, true, false, true, false]);
  // Its address changes, and what it shows as when that was its address
  assert.deepEqual(made(link(rows, at(1, 9), url)).slice(1), [`[ ] Then <apache/ozone#10572|${url}> and more`, '1:23']);
  const named = link(rows, over(0, 0, 0, 4), url).rows;
  assert.deepEqual(made(link(named, at(0, 2), 'https://example.com/read'))[0], '[ ] <Read|https://example.com/read> the design');
  // Without an address, it is text again
  assert.deepEqual(made(link(rows, at(1, 15))).slice(1), ['[ ] Then HDDS-15638 and more', '1:15']);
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

test('an address that is typed is a link after a space, and "- " starts an item', () => {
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
  assert.deepEqual(made(spaced(remark('- '), {row: 0, offset: 2})!), ['[ ] ', '0:0']);
  assert.deepEqual(made(spaced(remark('* later'), {row: 0, offset: 2})!), ['[ ] later', '0:0']);
  assert.deepEqual(made(spaced(remark('[] '), {row: 0, offset: 3})!), ['[ ] ', '0:0']);
  assert.deepEqual(made(spaced(remark('[x] done'), {row: 0, offset: 4})!), ['[x] done', '0:0']);
  // Not further on in the row, not a number, and not in an item
  assert.equal(spaced(remark('a - '), {row: 0, offset: 4}), undefined);
  assert.equal(spaced(remark('1. '), {row: 0, offset: 3}), undefined);
  assert.equal(spaced([{depth: 0, done: false, parts: [{text: '- '}]}], {row: 0, offset: 2}), undefined);
});
