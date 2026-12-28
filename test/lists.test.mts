// What to get done, as a document that several editors write at once: how its rows are kept in a text of Yjs, what a
// change of the rows writes into it, and what two editors who write at once both get. Each editor here has a
// document of its own, as each browser does, and they tell each other what they wrote.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import * as Y from 'yjs';
import {issueUrl} from '../app/src/lib/goals.ts';
import {
  box,
  bullet,
  cut,
  head,
  insert,
  lengthOf,
  link,
  mark,
  move,
  readPasted,
  readRows,
  shift,
  split,
  tick,
  tidy,
  typeText,
  withSubtasks,
  type Point,
  type Row,
  type Selected
} from '../app/src/lib/items.ts';
import {anchorAt, held, hold, indexOf, pointAt, pointOf, readText, writeText} from '../app/src/lib/lists.ts';

const LIST = `- [ ] Set up the tools
  - [x] The laptop
  - [ ] The accounts
    - [ ] VPN
- [ ] Read the design
Ask around first`;
const SHOWN = ['[ ] Set up the tools', '  [x] The laptop', '  [ ] The accounts', '    [ ] VPN', '[ ] Read the design', 'Ask around first'];

const rowsOf = (text: string): Row[] => tidy(readRows(text));
const at = (row: number, offset: number): Selected => ({from: {row, offset}, to: {row, offset}});
const over = (fromRow: number, fromOffset: number, toRow: number, toOffset: number): Selected => ({
  from: {row: fromRow, offset: fromOffset},
  to: {row: toRow, offset: toOffset}
});
const item = (text: string, more: Partial<Row> = {}): Row => ({depth: 0, done: false, parts: text ? [{text}] : [], ...more});
/** The row to write in that a list without rows has. */
const EMPTY: Row[] = [item('')];

const KINDS = {bullet: '• ', h1: '# ', h2: '## ', h3: '### '};
/**
 * Rows as they show: moved in by two spaces each time, "[ ]" or "[x]" for an item, "•" for a bullet, "#" for a
 * heading, links as "<text>", what is bold between "*", and what was put under an item.
 */
const shown = (rows: Row[]): string[] =>
  rows.map(({depth, done, kind, parts, subs}) => {
    const said = ({text, bold, code}: Row['parts'][number]) => (bold ? `*${code ? `\`${text}\`` : text}*` : code ? `\`${text}\`` : text);
    const text = parts.map((part) => (part.url ? `<${said(part)}>` : said(part))).join('');
    return `${'  '.repeat(depth)}${done === undefined ? (kind ? KINDS[kind] : '') : done ? '[x] ' : '[ ] '}${text}${subs === undefined ? '' : ` {${subs}}`}`;
  });

/** An editor: a document of its own, and the list of a phase in it. */
interface Editor {
  doc: Y.Doc;
  text: Y.Text;
}
function editor(id?: number): Editor {
  const doc = new Y.Doc();
  if (id) doc.clientID = id;
  return {doc, text: doc.getText('p1')};
}
/** Writes rows as an editor does: what changed of them, as one change of the document. */
const write = ({doc, text}: Editor, rows: Row[]) => doc.transact(() => writeText(text, rows));
/** Changes the rows that an editor has. */
const change = (editor: Editor, make: (rows: Row[]) => Row[]) => write(editor, make(readText(editor.text)));
/** Tells each editor what the others wrote. */
function sync(...editors: Editor[]) {
  for (const from of editors) {
    for (const to of editors) if (from !== to) Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)), 'another editor');
  }
}
/** The rows that two editors have once each has what the other wrote: the same. */
function agreed(a: Editor, b: Editor): string[] {
  sync(a, b);
  assert.deepEqual(readText(a.text), readText(b.text));
  assert.deepEqual(a.text.toDelta(), b.text.toDelta());
  return shown(readText(a.text));
}
/**
 * Runs with two editors that have the same rows. Twice: where both wrote at the same place, Yjs puts first what
 * the editor with the lower number wrote, and what they get must not depend on who that is.
 */
function together(rows: Row[], run: (a: Editor, b: Editor) => void) {
  for (const ids of [[1001, 2002], [2002, 1001]]) {
    const [a, b] = ids.map(editor);
    write(a, rows);
    sync(a, b);
    run(a, b);
  }
}
/** What each character of a text is: its attributes, as Yjs has them. */
const marksOf = (text: Y.Text): object[] =>
  (text.toDelta() as Array<{insert: string; attributes?: object}>).flatMap(({insert, attributes}) => insert.split('').map(() => attributes || {}));
/** How many characters of the text come before the end of a row: where its line break is. */
const breakOf = (rows: Row[], row: number) => indexOf(rows, {row, offset: lengthOf(rows[row])});

test('the rows of a list are kept in a text, and read back the same', () => {
  const rows: Row[] = [
    {depth: 0, parts: [{text: 'A remark, see '}, {text: 'the plan', url: 'https://example.com/plan'}, {text: '.'}]},
    {depth: 0, done: false, parts: [{text: 'HDDS-1', url: issueUrl('HDDS-1')}, {text: ' first'}], subs: 'HDDS-12 HDDS-11'},
    {depth: 1, done: true, parts: [{text: 'HDDS-12', url: issueUrl('HDDS-12')}]},
    {depth: 2, done: false, parts: []},
    {depth: 1, done: false, parts: [{text: 'Two links: '}, {text: 'a', url: 'https://example.com/a'}, {text: 'b', url: 'https://example.com/b'}]},
    {depth: 0, parts: []},
    {depth: 0, done: true, parts: [{text: 'Done 😀'}]},
    {depth: 0, done: false, parts: []}
  ];
  const mine = editor();
  write(mine, rows);
  assert.deepEqual(readText(mine.text), rows);

  // What a link says of its address is on its text too: links to one address aren't one when it differs
  const to = 'https://example.com/t';
  const titled: Row[] = [{depth: 0, parts: [{text: 'one', url: to, title: 'The first'}, {text: 'two', url: to}, {text: 'three', url: to, title: 'The third'}]}];
  const linked = editor();
  write(linked, titled);
  assert.deepEqual(readText(linked.text), titled);
  assert.deepEqual(marksOf(linked.text).slice(0, 11), [
    ...Array<object>(3).fill({link: to, title: 'The first'}),
    ...Array<object>(3).fill({link: to}),
    ...Array<object>(5).fill({link: to, title: 'The third'})
  ]);
  // Without it, the link is as any other: one, here. And another editor gets it with the text
  const plain: Row[] = [{depth: 0, parts: [{text: 'onetwothree', url: to}]}];
  const other = editor();
  write(linked, plain);
  assert.deepEqual(agreed(linked, other), ['<onetwothree>']);
  assert.deepEqual(readText(other.text), plain);
  write(linked, titled);
  agreed(linked, other);
  assert.deepEqual(readText(other.text), titled);

  // A bullet, a heading, and what is bold or code: each says so, the row on its break and the text on itself
  const plan: Row[] = [
    {depth: 0, kind: 'h1', parts: [{text: 'Sprint 1'}]},
    {depth: 0, parts: [{text: 'Goal', bold: true}, {text: ' — ship '}, {text: 'ozone admin', code: true}]},
    {depth: 0, done: false, parts: [{text: 'the design', url: 'https://example.com/design', bold: true, code: true}]},
    {depth: 1, kind: 'bullet', parts: [{text: 'A note'}]},
    {depth: 2, done: true, parts: [{text: 'under it'}]},
    {depth: 0, kind: 'h3', parts: []}
  ];
  const planned = editor();
  write(planned, plan);
  assert.deepEqual(readText(planned.text), plan);
  assert.deepEqual(planned.text.toDelta(), [
    {insert: 'Sprint 1'},
    {insert: '\n', attributes: {item: 'h1'}},
    {insert: 'Goal', attributes: {bold: true}},
    {insert: ' — ship '},
    {insert: 'ozone admin', attributes: {code: true}},
    {insert: '\n'},
    {insert: 'the design', attributes: {link: 'https://example.com/design', bold: true, code: true}},
    {insert: '\n', attributes: {item: 'todo'}},
    {insert: 'A note'},
    {insert: '\n', attributes: {item: 'bullet', depth: 1}},
    {insert: 'under it'},
    {insert: '\n', attributes: {item: 'done', depth: 2}},
    {insert: '\n', attributes: {item: 'h3'}}
  ]);
  const reader = editor();
  sync(planned, reader);
  assert.deepEqual(readText(reader.text), plan);
  // A row is its text up to a line break, which says what the row is; a link is text that has its address
  assert.equal(mine.text.toString(), 'A remark, see the plan.\nHDDS-1 first\nHDDS-12\n\nTwo links: ab\n\nDone 😀\n\n');
  assert.deepEqual(mine.text.toDelta().slice(0, 8), [
    {insert: 'A remark, see '},
    {insert: 'the plan', attributes: {link: 'https://example.com/plan'}},
    {insert: '.\n'},
    {insert: 'HDDS-1', attributes: {link: issueUrl('HDDS-1')}},
    {insert: ' first'},
    {insert: '\n', attributes: {item: 'todo', subs: 'HDDS-12 HDDS-11'}},
    {insert: 'HDDS-12', attributes: {link: issueUrl('HDDS-12')}},
    {insert: '\n', attributes: {item: 'done', depth: 1}}
  ]);
  // In another browser too, and in one that opens the list later
  const theirs = editor();
  sync(mine, theirs);
  assert.deepEqual(readText(theirs.text), rows);
  const later = editor();
  Y.applyUpdate(later.doc, Y.encodeStateAsUpdate(theirs.doc));
  assert.deepEqual(readText(later.text), rows);

  // The list of another phase is another text. One without rows reads as a row to write in
  assert.deepEqual(readText(mine.doc.getText('p2')), EMPTY);
  assert.deepEqual([readText(editor().text), editor().text.length], [EMPTY, 0]);
  // Fewer rows, other rows, and none but the one to write in
  write(mine, rows.slice(0, 3));
  assert.deepEqual(readText(mine.text), rows.slice(0, 3));
  write(mine, rowsOf(LIST));
  assert.deepEqual(shown(readText(mine.text)), SHOWN);
  write(mine, tidy([]));
  assert.deepEqual([readText(mine.text), mine.text.toString()], [EMPTY, '\n']);
  assert.deepEqual(agreed(mine, theirs), ['[ ] ']);
});

test('what is typed or removed is written where it is, and nothing else', () => {
  const mine = editor();
  write(mine, rowsOf(LIST));
  const rows = readText(mine.text);
  let updates = 0;
  mine.doc.on('update', () => updates++);
  const deltas: object[][] = [];
  mine.text.observe((event) => deltas.push(event.delta));
  /** What a change of the rows makes of the text, which is back as it was after it. */
  const written = (make: (all: Row[]) => Row[]) => {
    deltas.length = 0;
    change(mine, make);
    const delta = deltas.flat();
    write(mine, rows);
    return delta;
  };

  // A character typed, in the first row and further on: that character, where it was typed
  assert.deepEqual(written((all) => typeText(all, at(0, 3), '!').rows), [{retain: 3}, {insert: '!'}]);
  const inVpn = indexOf(rows, {row: 3, offset: 1});
  assert.deepEqual(written((all) => typeText(all, at(3, 1), 'x').rows), [{retain: inVpn}, {insert: 'x'}]);
  // ... next to the same character: one of the two
  assert.deepEqual(written((all) => typeText(all, at(0, 'Set up the to'.length), 'o').rows).slice(1), [{insert: 'o'}]);
  // In a link, it is of the link
  const url = 'https://github.com/apache/ozone/pull/10572';
  const linked = link(rows, over(4, 0, 4, 4), url).rows;
  write(mine, linked);
  deltas.length = 0;
  write(mine, typeText(linked, at(4, 2), '-').rows.map((row, index) => (index === 4 ? {...row, parts: [{text: 'Re-ad', url}, ...row.parts.slice(-1)]} : row)));
  assert.deepEqual(deltas.flat(), [{retain: indexOf(rows, {row: 4, offset: 2})}, {insert: '-', attributes: {link: url}}]);
  write(mine, rows);
  // A character removed, and what was selected over two rows: the first goes on with the rest of the second
  assert.deepEqual(written((all) => cut(all, over(0, 0, 0, 1)).rows), [{delete: 1}]);
  const joined = written((all) => cut(all, over(1, 4, 2, 4)).rows);
  assert.deepEqual(joined.slice(0, 2), [{retain: indexOf(rows, {row: 1, offset: 4})}, {delete: 'laptop\nThe '.length}]);
  assert.ok(!joined.some((op) => 'insert' in op));
  // Enter at the end of a row: a line break after it, for the new row
  assert.deepEqual(written((all) => split(all, {row: 4, offset: 15}).rows), [{retain: breakOf(rows, 4) + 1}, {insert: '\n', attributes: {item: 'todo'}}]);
  // What is pasted at the end of the last row, a remark: its rows, and the last of them is an item
  assert.deepEqual(written((all) => insert(all, {row: 5, offset: 16}, readPasted('- [x] one\n  - [ ] two')).rows), [
    {retain: breakOf(rows, 5)},
    {insert: 'one\ntwo'},
    {retain: 1, attributes: {item: 'todo'}}
  ]);

  // The same rows: nothing at all is written, nor told to the other editors
  updates = 0;
  deltas.length = 0;
  write(mine, readText(mine.text));
  write(mine, rowsOf(LIST));
  assert.deepEqual([updates, deltas.length], [0, 0]);
  assert.deepEqual(shown(readText(mine.text)), SHOWN);
});

test('what a row is changes without a character of it changing', () => {
  const rows = rowsOf(LIST);
  /**
   * What a change of the rows makes other of the characters of their text: where, and what each is then. The text
   * itself stays as it is.
   */
  const changed = (make: (all: Row[]) => Row[], from = rows): Array<[number, object]> => {
    const [mine, theirs] = [editor(), editor()];
    write(mine, from);
    const before = marksOf(mine.text);
    const characters = mine.text.toString();
    const ops: object[] = [];
    mine.text.observe((event) => ops.push(...event.delta));
    change(mine, make);
    assert.deepEqual([mine.text.toString(), ops.filter((op) => 'insert' in op || 'delete' in op)], [characters, []]);
    // The rows read as they were made, here and in another browser
    assert.deepEqual(readText(mine.text), make(from));
    assert.deepEqual(agreed(mine, theirs), shown(make(from)));
    return marksOf(mine.text).flatMap((marks, index): Array<[number, object]> => (isDeepStrictEqual(marks, before[index]) ? [] : [[index, marks]]));
  };

  // Ticked, and not anymore: the line break of the row says so
  assert.deepEqual(changed((all) => tick(all, 2)), [[breakOf(rows, 2), {item: 'done', depth: 1}]]);
  assert.deepEqual(changed((all) => tick(all, 1)), [[breakOf(rows, 1), {item: 'todo', depth: 1}]]);
  // Moved in, and out with what is under it
  assert.deepEqual(changed((all) => shift(all, at(4, 0), 1).rows), [[breakOf(rows, 4), {item: 'todo', depth: 1}]]);
  assert.deepEqual(changed((all) => shift(all, at(2, 0), -1).rows), [
    [breakOf(rows, 2), {item: 'todo', depth: ''}],
    [breakOf(rows, 3), {item: 'todo', depth: 1}]
  ]);
  // A checkbox given, and taken: what is taken away is there still, empty
  assert.deepEqual(changed((all) => box(all, at(5, 0)).rows), [[breakOf(rows, 5), {item: 'todo'}]]);
  assert.deepEqual(changed((all) => box(all, at(3, 0)).rows), [[breakOf(rows, 3), {item: '', depth: ''}]]);
  // A link made, and removed
  const url = 'https://github.com/apache/ozone/pull/10572';
  const design = indexOf(rows, {row: 4, offset: 'Read the '.length});
  const six = (marks: object): Array<[number, object]> => Array.from({length: 6}, (_, index) => [design + index, marks]);
  assert.deepEqual(changed((all) => link(all, over(4, 9, 4, 15), url).rows), six({link: url}));
  assert.deepEqual(changed((all) => link(all, at(4, 12)).rows, link(rows, over(4, 9, 4, 15), url).rows), six({link: ''}));
  // What was put under an item, told on its row
  assert.deepEqual(changed((all) => all.map((row, index) => (index ? row : {...row, subs: 'HDDS-12 HDDS-11'}))), [
    [breakOf(rows, 0), {item: 'todo', subs: 'HDDS-12 HDDS-11'}]
  ]);
  // A bullet of an item, where it is, and a heading of a remark
  assert.deepEqual(changed((all) => bullet(all, at(3, 0)).rows), [[breakOf(rows, 3), {item: 'bullet', depth: 2}]]);
  assert.deepEqual(changed((all) => head(all, at(5, 0)).rows), [[breakOf(rows, 5), {item: 'h1'}]]);
  assert.deepEqual(changed((all) => head(all, at(5, 0)).rows, head(rows, at(5, 0)).rows), [[breakOf(rows, 5), {item: 'h2'}]]);
  // Bold, and not anymore; code within it
  assert.deepEqual(changed((all) => mark(all, over(4, 9, 4, 15), 'bold').rows), six({bold: true}));
  const bold = mark(rows, over(4, 9, 4, 15), 'bold').rows;
  assert.deepEqual(changed((all) => mark(all, over(4, 9, 4, 15), 'bold').rows, bold), six({bold: ''}));
  assert.deepEqual(changed((all) => mark(all, over(4, 9, 4, 15), 'code').rows, bold), six({bold: true, code: true}));
});

test('two editors who change different things of a row both get what they wanted', () => {
  const rows = rowsOf('- [ ] one\n- [ ] two\n- [ ] three\nA remark\n- [ ] four');
  // One ticks an item while the other moves it in
  together(rows, (a, b) => {
    change(a, (all) => tick(all, 1));
    change(b, (all) => shift(all, at(1, 0), 1).rows);
    assert.deepEqual(agreed(a, b), ['[ ] one', '  [x] two', '[ ] three', 'A remark', '[ ] four']);
  });
  // ... or writes in it, or makes a link of it
  together(rows, (a, b) => {
    change(a, (all) => tick(all, 1));
    change(b, (all) => typeText(all, at(1, 3), ' and a half').rows);
    assert.deepEqual(agreed(a, b), ['[ ] one', '[x] two and a half', '[ ] three', 'A remark', '[ ] four']);
    change(a, (all) => shift(all, at(1, 0), 1).rows);
    change(b, (all) => link(all, over(1, 0, 1, 3), issueUrl('HDDS-2')).rows);
    assert.deepEqual(agreed(a, b), ['[ ] one', '  [x] <two> and a half', '[ ] three', 'A remark', '[ ] four']);
  });
  // ... or tells what was put under it
  together(rows, (a, b) => {
    change(a, (all) => link(all, over(1, 0, 1, 3), issueUrl('HDDS-2')).rows);
    sync(a, b);
    change(a, (all) => tick(all, 1));
    change(b, (all) => withSubtasks(all, (key) => (key === 'HDDS-2' ? [{key: 'HDDS-21', open: true}] : []))!);
    assert.deepEqual(agreed(a, b), ['[ ] one', '[x] <two> {HDDS-21}', '  [ ] <HDDS-21>', '[ ] three', 'A remark', '[ ] four']);
  });

  // An item that was moved in before: one ticks it while the other moves it out again, or further in
  const under = (a: Editor, b: Editor) => {
    change(a, (all) => shift(all, at(1, 0), 1).rows);
    change(a, (all) => shift(all, at(2, 0), 1).rows);
    assert.deepEqual(agreed(a, b), ['[ ] one', '  [ ] two', '  [ ] three', 'A remark', '[ ] four']);
  };
  together(rows, (a, b) => {
    under(a, b);
    change(a, (all) => tick(all, 2));
    change(b, (all) => shift(all, at(2, 0), -1).rows);
    assert.deepEqual(agreed(a, b), ['[ ] one', '  [ ] two', '[x] three', 'A remark', '[ ] four']);
    // The rows after it are as they were written
    assert.deepEqual(a.text.toDelta().slice(-2), [{insert: 'A remark\nfour'}, {insert: '\n', attributes: {item: 'todo'}}]);
  });
  together(rows, (a, b) => {
    under(a, b);
    change(a, (all) => tick(all, 2));
    change(b, (all) => shift(all, at(2, 0), 1).rows);
    assert.deepEqual(agreed(a, b), ['[ ] one', '  [ ] two', '    [x] three', 'A remark', '[ ] four']);
  });
  // One unticks it while the other moves it out, with what is under it
  together(rows, (a, b) => {
    under(a, b);
    change(a, (all) => tick(all, 1));
    sync(a, b);
    change(a, (all) => tick(all, 1));
    change(b, (all) => shift(all, over(1, 0, 2, 0), -1).rows);
    assert.deepEqual(agreed(a, b), ['[ ] one', '[ ] two', '[ ] three', 'A remark', '[ ] four']);
    assert.deepEqual(a.text.toDelta().slice(-2), [{insert: 'A remark\nfour'}, {insert: '\n', attributes: {item: 'todo'}}]);
  });
});

test('two editors who change the same thing of a row at once get what one of them wanted, and the rows after it stay what they are', () => {
  const [design, other] = [issueUrl('HDDS-2'), issueUrl('HDDS-3')];
  const rows = rowsOf(`- [ ] one\n- [ ] Read [the design](${design})\nA remark\nAnother, with [a link](${other})\n- [ ] four`);
  const rest = ['A remark', 'Another, with <a link>', '[ ] four'];
  /** What the second row is for both editors, with where it links to; the other rows are as they were. */
  const second = (a: Editor, b: Editor): string => {
    const both = agreed(a, b);
    assert.deepEqual([both[0], both.slice(2)], ['[ ] one', rest]);
    assert.deepEqual(readText(a.text)[3].parts, rows[3].parts);
    return `${both[1]} ${readText(a.text)[1].parts.map(({url}) => url || '').join('')}`.trim();
  };
  // One ticks an item while the other takes its checkbox: a remark, or done
  together(rows, (a, b) => {
    change(a, (all) => tick(all, 1));
    change(b, (all) => box(all, at(1, 0)).rows);
    assert.ok(['[x] Read <the design> ' + design, 'Read <the design> ' + design].includes(second(a, b)));
  });
  // One moves it in while the other takes its checkbox: a remark is at the edge
  together(rows, (a, b) => {
    change(a, (all) => shift(all, at(1, 0), 1).rows);
    change(b, (all) => box(all, at(1, 0)).rows);
    assert.equal(second(a, b), 'Read <the design> ' + design);
  });
  // One changes where a link is to while the other removes the link
  together(rows, (a, b) => {
    change(a, (all) => link(all, at(1, 'Read the'.length), other).rows);
    change(b, (all) => link(all, at(1, 'Read the'.length)).rows);
    assert.ok(['[ ] Read <the design> ' + other, '[ ] Read the design'].includes(second(a, b)));
  });
  // Both tick it, or both change its link: once
  together(rows, (a, b) => {
    for (const each of [a, b]) change(each, (all) => link(tick(all, 1), at(1, 'Read the'.length), other).rows);
    assert.equal(second(a, b), '[x] Read <the design> ' + other);
  });

  // One changes what a row is while the other removes the row
  const changes: Array<[string, (all: Row[]) => Row[]]> = [
    ['ticks it', (all) => tick(all, 1)],
    ['takes its checkbox', (all) => box(all, at(1, 0)).rows],
    ['moves it in', (all) => shift(all, at(1, 0), 1).rows],
    ['changes its link', (all) => link(all, at(1, 'Read the'.length), other).rows],
    ['removes its link', (all) => link(all, at(1, 'Read the'.length)).rows],
    ['links all of it', (all) => link(all, over(1, 0, 1, 'Read the design'.length), other).rows]
  ];
  for (const [what, make] of changes) {
    together(rows, (a, b) => {
      change(a, make);
      change(b, (all) => cut(all, over(0, 'one'.length, 1, 'Read the design'.length)).rows);
      assert.deepEqual(agreed(a, b), ['[ ] one', ...rest], what);
      assert.deepEqual(readText(a.text)[2].parts, rows[3].parts, what);
    });
    // ... or the row goes on the one above, or the next one on it
    together(rows, (a, b) => {
      change(a, make);
      change(b, (all) => cut(all, over(0, 'one'.length, 1, 0)).rows);
      assert.deepEqual(agreed(a, b).slice(1), rest, what);
    });
    together(rows, (a, b) => {
      change(a, make);
      change(b, (all) => cut(all, over(1, 'Read the design'.length, 2, 0)).rows);
      assert.deepEqual(agreed(a, b).slice(2), rest.slice(1), what);
      assert.deepEqual(readText(a.text)[2].parts, rows[3].parts, what);
    });
  }
});

test('whatever two editors do around a row at once, the rows that neither of them touched stay what they are', () => {
  const [first, second] = [issueUrl('HDDS-2'), issueUrl('HDDS-3')];
  // Remarks around an item with an item under it, which has a link; then an item that is done, and one without text
  const rows = rowsOf(`Above\n- [ ] Parent\n  - [ ] A [child](${first})\nBelow\nFurther below\n- [x] Done\n- [ ] \nLast`);
  assert.deepEqual(shown(rows), ['Above', '[ ] Parent', '  [ ] A <child>', 'Below', 'Further below', '[x] Done', '[ ] ', 'Last']);
  const [inChild, endOfChild] = ['A ch'.length, 'A child'.length];
  /** What an editor does, and the rows it is about. */
  type Action = [string, (all: Row[]) => Row[], number[]];
  // What a row is, and what is written in it
  const changes: Action[] = [
    ['ticks the child', (all) => tick(all, 2), [2]],
    ['takes the checkbox of the child', (all) => box(all, at(2, 0)).rows, [2]],
    ['moves the child out', (all) => shift(all, at(2, 0), -1).rows, [2]],
    ['changes the link of the child', (all) => link(all, at(2, inChild), second).rows, [2]],
    ['removes the link of the child', (all) => link(all, at(2, inChild)).rows, [2]],
    ['links all of the child', (all) => link(all, over(2, 0, 2, endOfChild), second).rows, [2]],
    ['ticks the parent', (all) => tick(all, 1), [1]],
    ['takes the checkbox of the parent', (all) => box(all, at(1, 0)).rows, [1, 2]],
    ['gives the row below a checkbox', (all) => box(all, at(3, 0)).rows, [3]],
    ['unticks the one that is done', (all) => tick(all, 5), [5]],
    ['takes the checkbox of the one that is done', (all) => box(all, at(5, 0)).rows, [5]],
    ['ticks the one without text', (all) => tick(all, 6), [6]],
    ['takes the checkbox of the one without text', (all) => box(all, at(6, 0)).rows, [6]],
    ['writes in the child', (all) => typeText(all, at(2, inChild), '!').rows, [2]],
    ['writes at the end of the child', (all) => typeText(all, at(2, endOfChild), '!').rows, [2]],
    ['writes at the start of the row below', (all) => typeText(all, at(3, 0), '!').rows, [3]],
    ['writes in the one without text', (all) => typeText(all, at(6, 0), '!').rows, [6]],
    ['starts a row in the child', (all) => split(all, {row: 2, offset: inChild}).rows, [2]],
    ['starts a row after the child', (all) => split(all, {row: 2, offset: endOfChild}).rows, [2]]
  ];
  // Rows that go
  const removals: Action[] = [
    ['removes the child', (all) => cut(all, over(1, 'Parent'.length, 2, endOfChild)).rows, [1, 2]],
    ['removes the child and the row below', (all) => cut(all, over(2, 0, 3, 'Below'.length)).rows, [2, 3]],
    ['puts the row below on the child', (all) => cut(all, over(2, endOfChild, 3, 0)).rows, [2, 3]],
    ['puts the child on the parent', (all) => cut(all, over(1, 'Parent'.length, 2, 0)).rows, [1, 2]]
  ];
  const told = (row: Row) => `${row.done === undefined ? 'a remark' : row.done ? 'done' : 'to do'}: ${row.parts.map(({text, url}) => (url ? `<${text}|${url}>` : text)).join('')}`;
  const all = [...changes, ...removals];
  const removes = (name: string) => removals.some(([each]) => each === name);
  const writes = (name: string) => /^(writes|starts)/.test(name);
  // Not what is written in a row while the other removes it, nor two rows that go at once: all of the text is there
  // then, on the rows that are left
  const apart = (one: string, other: string) => !(removes(one) && (removes(other) || writes(other))) && !(removes(other) && writes(one));
  let pairs = 0;
  for (const [what, mine, about] of all) {
    for (const [whatElse, theirs, aboutToo] of all.filter(([name]) => apart(what, name))) {
      together(rows, (a, b) => {
        change(a, mine);
        change(b, theirs);
        sync(a, b);
        const after = readText(a.text);
        assert.deepEqual(after, readText(b.text), `one ${what}, the other ${whatElse}`);
        const left = new Set(after.map(told));
        const touched = new Set([...about, ...aboutToo]);
        const gone = rows.filter((row, index) => !touched.has(index) && row.parts.length && !left.has(told(row))).map(told);
        assert.deepEqual(gone, [], `one ${what}, the other ${whatElse}: ${JSON.stringify(shown(after))}`);
        pairs++;
      });
    }
  }
  assert.equal(pairs, 2 * (all.length ** 2 - removals.length ** 2 - 2 * removals.length * all.filter(([name]) => writes(name)).length));
});

test('two editors who write at different places both keep what they wrote', () => {
  const rows = rowsOf(LIST);
  // In different rows
  together(rows, (a, b) => {
    change(a, (all) => typeText(all, at(0, 'Set up'.length), ' all').rows);
    change(b, (all) => typeText(all, at(4, 0), 'First: ').rows);
    assert.deepEqual(agreed(a, b), ['[ ] Set up all the tools', ...SHOWN.slice(1, 4), '[ ] First: Read the design', SHOWN[5]]);
  });
  // At different places of a row
  together(rows, (a, b) => {
    change(a, (all) => typeText(all, at(4, 0), 'Now: ').rows);
    change(b, (all) => typeText(all, at(4, 'Read the design'.length), ' again').rows);
    assert.deepEqual(agreed(a, b), [...SHOWN.slice(0, 4), '[ ] Now: Read the design again', SHOWN[5]]);
  });
  // One starts a row in the middle of another (Enter) while the other writes at its end, and ticks the row above
  together(rows, (a, b) => {
    change(a, (all) => split(all, {row: 2, offset: 'The'.length}).rows);
    change(b, (all) => tick(typeText(all, at(2, 'The accounts'.length), '!').rows, 0));
    assert.deepEqual(agreed(a, b), ['[x] Set up the tools', SHOWN[1], '  [ ] The', '  [ ]  accounts!', ...SHOWN.slice(3)]);
  });
  // ... or at the end of the row: what the other writes there is before the new row
  together(rows, (a, b) => {
    change(a, (all) => split(all, {row: 4, offset: 'Read the design'.length}).rows);
    change(b, (all) => typeText(all, at(4, 'Read the design'.length), '!').rows);
    assert.deepEqual(agreed(a, b), [...SHOWN.slice(0, 4), '[ ] Read the design!', '[ ] ', SHOWN[5]]);
  });
  // Both start a row after the same one, and write in it: two rows
  together(rows, (a, b) => {
    for (const [each, text] of [[a, 'mine'], [b, 'theirs']] as Array<[Editor, string]>) {
      change(each, (all) => typeText(split(all, {row: 4, offset: 'Read the design'.length}).rows, at(5, 0), text).rows);
    }
    const both = agreed(a, b);
    assert.deepEqual([both.length, both.slice(0, 5), both.slice(5, 7).sort(), both[7]], [8, SHOWN.slice(0, 5), ['[ ] mine', '[ ] theirs'], SHOWN[5]]);
  });
  // One puts rows in while the other removes rows above, and writes below
  together(rows, (a, b) => {
    change(a, (all) => insert(all, {row: 3, offset: 3}, readPasted('- [ ] first\n  - [x] and the wiki')).rows);
    change(b, (all) => cut(all, over(0, 'Set up the tools'.length, 1, 'The laptop'.length)).rows);
    change(b, (all) => typeText(all, at(4, 0), '> ').rows);
    assert.deepEqual(agreed(a, b), ['[ ] Set up the tools', '  [ ] The accounts', '    [ ] VPNfirst', '      [x] and the wiki', '[ ] Read the design', '> Ask around first']);
  });
  // What one wrote in a row that the other removed meanwhile is not lost
  together(rows, (a, b) => {
    change(a, (all) => cut(all, over(0, 'Set up the tools'.length, 1, 'The laptop'.length)).rows);
    change(b, (all) => typeText(all, at(1, 'The laptop'.length), ' and the dock').rows);
    assert.equal(agreed(a, b).filter((row) => row.includes(' and the dock')).length, 1);
  });

  // Both write the first row of a list at once: two rows
  for (const ids of [[1001, 2002], [2002, 1001]]) {
    const [a, b] = ids.map(editor);
    change(a, (all) => typeText(all, at(0, 0), 'mine').rows);
    change(b, (all) => typeText(all, at(0, 0), 'theirs').rows);
    assert.deepEqual(agreed(a, b).sort(), ['[ ] mine', '[ ] theirs']);
  }
});

test('a change of rows that are apart leaves what another editor writes between them', () => {
  const rows = rowsOf(LIST);
  // A row moves up past others: it is taken out and put in, and the rows it went past stay as they are
  together(rows, (a, b) => {
    change(a, (all) => move(all, at(4, 0), -1).rows);
    change(b, (all) => typeText(all, at(3, 'VPN'.length), ' and the wiki').rows);
    change(b, (all) => tick(all, 2));
    assert.deepEqual(agreed(a, b), ['[ ] Read the design', SHOWN[0], SHOWN[1], '  [x] The accounts', '    [ ] VPN and the wiki', SHOWN[5]]);
  });
  // ... and what the other holds there stays on its text
  together(rows, (a, b) => {
    const mine = hold(b.text, readText(b.text), over(3, 0, 3, 'VPN'.length));
    change(a, (all) => move(all, at(4, 0), -1).rows);
    sync(a, b);
    assert.deepEqual(held(b.text, readText(b.text), mine), over(4, 0, 4, 'VPN'.length));
  });
  // Two rows change at once (both are ticked, and the last gets text): the rows between them aren't written again
  together(rows, (a, b) => {
    const written: number[] = [];
    a.text.observe((event) => written.push(...event.changes.delta.flatMap(({insert}) => (typeof insert === 'string' ? insert.length : []))));
    change(a, (all) => typeText(tick(tick(all, 0), 4), at(5, 0), 'So: ').rows);
    assert.deepEqual(written, ['So: '.length]);
    change(b, (all) => typeText(all, at(2, 'The'.length), 'ir').rows);
    assert.deepEqual(agreed(a, b), ['[x] Set up the tools', SHOWN[1], '  [ ] Their accounts', SHOWN[3], '[x] Read the design', 'So: Ask around first']);
  });
  // Subtasks go under two items at once, while the other writes between these
  const two = rowsOf(`- [ ] ${'[HDDS-1](' + issueUrl('HDDS-1') + ')'}
- [ ] In between
- [ ] ${'[HDDS-2](' + issueUrl('HDDS-2') + ')'}`);
  const subtasks = (key: string) => (key === 'HDDS-1' ? [{key: 'HDDS-11', open: true}] : key === 'HDDS-2' ? [{key: 'HDDS-21', open: true}] : []);
  together(two, (a, b) => {
    change(a, (all) => withSubtasks(all, subtasks)!);
    change(b, (all) => typeText(all, at(1, 'In between'.length), ', written meanwhile').rows);
    assert.deepEqual(agreed(a, b), ['[ ] <HDDS-1> {HDDS-11}', '  [ ] <HDDS-11>', '[ ] In between, written meanwhile', '[ ] <HDDS-2> {HDDS-21}', '  [ ] <HDDS-21>']);
  });
});

test('a character made of two halves is written whole', () => {
  const changes = [
    // The same first half, the same second half, and the same halves around what differs
    ['😀', '😁'],
    ['\u{1F600}', '\u{1F200}'],
    ['a😀b', 'a😁b'],
    ['👍🏽', '👍🏿'],
    // One of two that are the same, or that share a half, goes or comes
    ['😀😀', '😀'],
    ['😀', '😀😀'],
    ['😀😁', '😁'],
    ['😁', '😀😁'],
    ['😀😁', '😀'],
    ['a😀', 'a😁😀'],
    ['😀 x 😀', '😁 x 😁']
  ];
  for (const [from, to] of changes) {
    const [mine, theirs] = [editor(), editor()];
    write(mine, [item(from)]);
    sync(mine, theirs);
    write(mine, [item(to)]);
    assert.deepEqual(readText(mine.text), [item(to)], `${from} to ${to}`);
    // What the other editor gets was sent as bytes, which half a character can't be
    assert.deepEqual(agreed(mine, theirs), [`[ ] ${to}`], `${from} to ${to}`);
    assert.equal(theirs.text.toString(), `${to}\n`, `${from} to ${to}`);
  }
  // The whole character goes, and the whole one comes
  const mine = editor();
  write(mine, [item('a😀b')]);
  const deltas: object[][] = [];
  mine.text.observe((event) => deltas.push(event.delta));
  write(mine, [item('a😁b')]);
  assert.deepEqual(deltas, [[{retain: 1}, {delete: 2}, {insert: '😁'}]]);
  // In a link too, and when what the row is changes with it
  const url = 'https://example.com/plan';
  write(mine, [{depth: 0, done: true, parts: [{text: 'a'}, {text: '😁', url}, {text: 'b'}]}]);
  const theirs = editor();
  assert.deepEqual(agreed(mine, theirs), ['[x] a<😁>b']);
  assert.deepEqual(theirs.text.toDelta(), [{insert: 'a'}, {insert: '😁', attributes: {link: url}}, {insert: 'b'}, {insert: '\n', attributes: {item: 'done'}}]);
});

test('what an editor holds stays on its text, whatever the others write around it', () => {
  together(rowsOf(LIST), (a, b) => {
    const rows = readText(a.text);
    // The caret of one after "Read" in the fifth row, and what they selected: from "PN" up to there
    const offset = 'Read'.length;
    const caret = anchorAt(a.text, rows, {row: 4, offset});
    const selected = hold(a.text, rows, over(3, 1, 4, offset));
    /** Where they are now, for the editor itself and for the other one, who is told as JSON. */
    const now = () => {
      sync(a, b);
      const places = [a, b].map(({text}) => {
        const all = readText(text);
        const told = JSON.parse(JSON.stringify({caret, selected}));
        return [pointAt(text, all, told.caret), held(text, all, told.selected)];
      });
      assert.deepEqual(places[0], places[1]);
      return places[0];
    };
    assert.deepEqual(now(), [{row: 4, offset}, over(3, 1, 4, offset)]);

    // The other writes before it in its row, after it, and in a row above
    change(b, (all) => typeText(all, at(4, 0), 'Now: ').rows);
    assert.deepEqual(now(), [{row: 4, offset: offset + 5}, over(3, 1, 4, offset + 5)]);
    change(b, (all) => typeText(all, at(4, 'Now: Read the design'.length), '!').rows);
    change(b, (all) => typeText(all, at(3, 0), 'The ').rows);
    assert.deepEqual(now(), [{row: 4, offset: offset + 5}, over(3, 5, 4, offset + 5)]);
    // ... starts a row above, and removes one
    change(b, (all) => split(all, {row: 0, offset: 'Set up'.length}).rows);
    assert.deepEqual(now(), [{row: 5, offset: offset + 5}, over(4, 5, 5, offset + 5)]);
    change(b, (all) => cut(all, over(0, 'Set up'.length, 2, 'The laptop'.length)).rows);
    assert.deepEqual(now(), [{row: 3, offset: offset + 5}, over(2, 5, 3, offset + 5)]);
    // ... ticks its row, and moves it in
    change(b, (all) => shift(tick(all, 3), at(3, 0), 1).rows);
    assert.deepEqual(now(), [{row: 3, offset: offset + 5}, over(2, 5, 3, offset + 5)]);
    // What it is in is removed: it is where that was
    change(b, (all) => cut(all, over(3, 2, 3, 'Now: Read the'.length)).rows);
    assert.deepEqual(now(), [{row: 3, offset: 2}, over(2, 5, 3, 2)]);
    assert.deepEqual(shown(readText(a.text)), ['[ ] Set up', '  [ ] The accounts', '    [ ] The VPN', '  [x] No design!', 'Ask around first']);
    change(b, (all) => cut(all, over(1, 0, 4, 3)).rows);
    assert.deepEqual([shown(readText(b.text)), now()], [['[ ] Set up', '  [ ]  around first'], [{row: 1, offset: 0}, at(1, 0)]]);
  });
});

test('what is held reads the same from either end, and not at all when it is of another text', () => {
  const [mine, theirs] = [editor(1001), editor(2002)];
  write(mine, rowsOf(LIST));
  sync(mine, theirs);
  const rows = readText(mine.text);
  // Selected backwards: from the earlier place to the later one
  const [early, late] = [anchorAt(mine.text, rows, {row: 1, offset: 2}), anchorAt(mine.text, rows, {row: 3, offset: 1})];
  assert.deepEqual(held(mine.text, rows, {from: late, to: early}), over(1, 2, 3, 1));
  assert.deepEqual(held(mine.text, rows, {from: late, to: late}), at(3, 1));
  // In the same row
  const [left, right] = [anchorAt(mine.text, rows, {row: 4, offset: 1}), anchorAt(mine.text, rows, {row: 4, offset: 9})];
  assert.deepEqual(held(mine.text, rows, {from: right, to: left}), over(4, 1, 4, 9));
  // The end of a row, and of the last one
  for (const row of [0, 3, 5]) {
    const end = {row, offset: lengthOf(rows[row])};
    assert.deepEqual(pointAt(mine.text, rows, anchorAt(mine.text, rows, end)), end);
  }
  // ... which stays at the end of its row when another editor starts a row after it
  const end = anchorAt(mine.text, rows, {row: 5, offset: 16});
  change(theirs, (all) => typeText(split(all, {row: 5, offset: 16}).rows, at(6, 0), 'And then?').rows);
  sync(mine, theirs);
  assert.deepEqual(pointAt(mine.text, readText(mine.text), end), {row: 5, offset: 16});

  // In a list without rows yet: the row to write in, and the end of what is written then
  const blank = editor(3003);
  const start = anchorAt(blank.text, readText(blank.text), {row: 0, offset: 0});
  assert.deepEqual(pointAt(blank.text, readText(blank.text), start), {row: 0, offset: 0});

  // Of the list of another phase, or of none: nowhere
  const other = mine.doc.getText('p2');
  mine.doc.transact(() => writeText(other, rowsOf('- [ ] Another list')));
  const elsewhere = anchorAt(other, readText(other), {row: 0, offset: 3});
  assert.deepEqual(pointAt(other, readText(other), elsewhere), {row: 0, offset: 3});
  assert.equal(pointAt(mine.text, readText(mine.text), elsewhere), undefined);
  assert.equal(held(mine.text, readText(mine.text), {from: early, to: elsewhere}), undefined);
  for (const odd of [undefined, null, '', 'here', 42, {}, [], {item: 'x'}, {item: {client: 'a', clock: -1}}, {type: {}, tname: 7}]) {
    assert.equal(pointAt(mine.text, readText(mine.text), odd), undefined, JSON.stringify(odd));
  }
  assert.equal(held(mine.text, readText(mine.text), {from: early, to: {}}), undefined);
  // Of what another editor wrote, which isn't here yet: nowhere, until it is
  change(theirs, (all) => typeText(all, at(0, 0), 'Tomorrow: ').rows);
  const fresh = anchorAt(theirs.text, readText(theirs.text), {row: 0, offset: 4});
  assert.equal(pointAt(mine.text, readText(mine.text), fresh), undefined);
  sync(mine, theirs);
  assert.deepEqual(pointAt(mine.text, readText(mine.text), fresh), {row: 0, offset: 4});
  // Of a text that isn't in a document: nowhere
  assert.equal(pointAt(new Y.Text(), EMPTY, early), undefined);
});

test('a place in the rows is a number of characters of the text, and back', () => {
  const rows = [...rowsOf(LIST), item(''), item('😀 last')];
  const mine = editor();
  write(mine, rows);
  const points: Point[] = rows.flatMap((row, index) => Array.from({length: lengthOf(row) + 1}, (_, offset) => ({row: index, offset})));
  // Every place has its own, in the order of the text: the end of a row is where its line break is
  assert.deepEqual(points.map((point) => indexOf(rows, point)), Array.from({length: mine.text.length}, (_, index) => index));
  assert.deepEqual(points.map((point) => pointOf(rows, indexOf(rows, point))), points);
  assert.equal(mine.text.toString()[indexOf(rows, {row: 3, offset: 1})], 'P');
  assert.equal(mine.text.toString()[breakOf(rows, 3)], '\n');
  // Before the text, and after it
  assert.deepEqual([pointOf(rows, -3), pointOf(rows, 0), pointOf(rows, mine.text.length), pointOf(rows, 9999)], [
    {row: 0, offset: 0},
    {row: 0, offset: 0},
    {row: 7, offset: 7},
    {row: 7, offset: 7}
  ]);
  assert.deepEqual([pointOf(EMPTY, 0), pointOf(EMPTY, 5), indexOf(EMPTY, {row: 0, offset: 0})], [{row: 0, offset: 0}, {row: 0, offset: 0}, 0]);
});

test('a text that no editor would write still reads as rows, and is tidy once written', () => {
  const mine = editor();
  // Without a line break at its end: a remark
  mine.text.insert(0, 'No end');
  assert.deepEqual(readText(mine.text), [{depth: 0, parts: [{text: 'No end'}]}]);
  write(mine, readText(mine.text));
  assert.equal(mine.text.toString(), 'No end\n');

  // What isn't known is not read: other attributes, another kind of row, a depth or an address that is none
  const odd = editor();
  odd.text.applyDelta([
    {insert: 'Italic', attributes: {italic: true, bold: 'very', code: 1}},
    {insert: '\n', attributes: {item: 'todo', depth: 25, color: 'red'}},
    // No deeper than the deepest there is
    {insert: 'Too deep'},
    {insert: '\n', attributes: {item: 'done', depth: 99}},
    {insert: 'Half deep'},
    {insert: '\n', attributes: {item: 'todo', depth: 1.5}},
    {insert: 'Less than none'},
    {insert: '\n', attributes: {item: 'done', depth: -2, subs: 7}},
    {insert: 'Deep as text'},
    {insert: '\n', attributes: {item: 'todo', depth: '1', subs: 'HDDS-12'}},
    {insert: 'No such kind'},
    {insert: '\n', attributes: {item: 'maybe', depth: 1, subs: 'HDDS-12'}},
    // Only an item is told with subtasks, and a heading is at the edge
    {insert: 'A bullet'},
    {insert: '\n', attributes: {item: 'bullet', depth: 1, subs: 'HDDS-12'}},
    {insert: 'A heading'},
    {insert: '\n', attributes: {item: 'h2', depth: 2, subs: 'HDDS-12'}},
    {insert: 'Too small'},
    {insert: '\n', attributes: {item: 'h4'}},
    {insert: 'An item, '},
    {insert: 'not a link', attributes: {link: 42}},
    {insert: '\n', attributes: {item: 'done', link: 'https://example.com/break'}},
    {insert: 'A link', attributes: {link: 'https://example.com/plan', item: 'todo', depth: 3}},
    {insert: '\nThe end'}
  ]);
  const rows = readText(odd.text);
  assert.deepEqual(rows, [
    {depth: 0, done: false, parts: [{text: 'Italic'}]},
    {depth: 0, done: true, parts: [{text: 'Too deep'}]},
    {depth: 0, done: false, parts: [{text: 'Half deep'}]},
    {depth: 0, done: true, parts: [{text: 'Less than none'}]},
    {depth: 0, done: false, parts: [{text: 'Deep as text'}], subs: 'HDDS-12'},
    {depth: 0, parts: [{text: 'No such kind'}]},
    {depth: 0, kind: 'bullet', parts: [{text: 'A bullet'}]},
    {depth: 0, kind: 'h2', parts: [{text: 'A heading'}]},
    {depth: 0, parts: [{text: 'Too small'}]},
    {depth: 0, done: true, parts: [{text: 'An item, not a link'}]},
    {depth: 0, parts: [{text: 'A link', url: 'https://example.com/plan'}]},
    {depth: 0, parts: [{text: 'The end'}]}
  ]);
  assert.deepEqual(rows, tidy(rows));
  // Written, it reads the same, in another browser too, and there is nothing more to write
  write(odd, rows);
  let updates = 0;
  odd.doc.on('update', () => updates++);
  write(odd, readText(odd.text));
  assert.deepEqual([readText(odd.text), updates], [rows, 0]);
  const theirs = editor();
  sync(odd, theirs);
  assert.deepEqual(readText(theirs.text), rows);
});
