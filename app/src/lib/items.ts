// What to get done in a phase, while the user writes it as it shows: what the keys and the buttons of the editor
// (dashboard/components/ItemsEditor.vue) make of its rows. Pure functions, from the rows and what is selected in them
// to the rows after the change, and what is selected then.
import {labelOf, readItems, readParts, writeItems, writeParts, type Item, type Part} from './goals.ts';

/** A line in the editor: an item of the list, or a remark, which has no `done`. One without parts is empty. */
export type Row = Omit<Item, 'line'>;

/** A place in the rows: in which of them, and after how many characters of its text. */
export interface Point {
  row: number;
  offset: number;
}

/** What is selected, from the earlier place to the later one. The same place twice is the caret. */
export interface Selected {
  from: Point;
  to: Point;
}

/** The rows after a change, and what is selected in them. */
export interface Edit {
  rows: Row[];
  selected: Selected;
}

const caret = (row: number, offset: number): Selected => ({from: {row, offset}, to: {row, offset}});
export const isCaret = ({from, to}: Selected): boolean => from.row === to.row && from.offset === to.offset;
/** A remark is always at the edge. */
const line = (depth: number, done: boolean | undefined, parts: Part[]): Row => (done === undefined ? {depth: 0, parts} : {depth, done, parts});
/** A row of the same kind as another, not done. */
const like = (row: Row, parts: Part[] = []): Row => line(row.depth, row.done === undefined ? undefined : false, parts);

export const lengthOf = ({parts}: Row): number => parts.reduce((sum, {text}) => sum + text.length, 0);

/** The parts from a place in their text to another. */
function slice(parts: Part[], from: number, to = Infinity): Part[] {
  const sliced: Part[] = [];
  let start = 0;
  for (const part of parts) {
    const text = part.text.slice(Math.max(0, from - start), Math.max(0, to - start));
    if (text) sliced.push({...part, text});
    start += part.text.length;
  }
  return sliced;
}

/** Parts that follow each other with the same address, or without one, are one part. */
function join(parts: Part[]): Part[] {
  const joined: Part[] = [];
  for (const part of parts) {
    const last = joined[joined.length - 1];
    if (last && last.url === part.url) last.text += part.text;
    else if (part.text) joined.push({...part});
  }
  return joined;
}

/**
 * The rows as they can be, which is as their text reads back (see readItems): an item is under the nearest item
 * above that is less far in, and one further in than it. There is always a row to write in.
 */
export function tidy(rows: Row[]): Row[] {
  // How far in the items are that the next one may be under, the outermost first
  const above: number[] = [];
  const tidied = rows.map((row) => {
    if (row.done === undefined) above.length = 0;
    else {
      while (above.length && row.depth < above[above.length - 1]) above.pop();
      if (!above.length || row.depth > above[above.length - 1]) above.push(row.depth);
    }
    return line(above.length - 1, row.done, join(row.parts));
  });
  return tidied.length ? tidied : [line(0, false, [])];
}

const edit = (rows: Row[], selected: Selected): Edit => ({rows: tidy(rows), selected});
/** With other rows in place of those from one to another. */
const swap = (rows: Row[], from: number, to: number, ...others: Row[]): Row[] => [...rows.slice(0, from), ...others, ...rows.slice(to + 1)];

/** The lines of a text (see readItems), as rows. */
export const readRows = (text: string): Row[] => readItems(text).map(({depth, done, parts}) => line(depth, done, parts));

/** What was copied as text, as rows to put in. A line that isn't an item is what it says, with the spaces around it. */
export function readPasted(text: string): Row[] {
  const lines = text.split(/\r\n?|\n/).filter((each) => each.trim());
  const rows = readRows(lines.join('\n'));
  return rows.length === 1 && rows[0].done === undefined ? [line(0, undefined, readParts(lines[0]))] : rows;
}

/** Text as the user types it, where "\" is nothing but itself: its addresses are links. */
const readTyped = (text: string): Part[] => readParts(text.replace(/\\/g, '\\\\'));

// ---------- Text ----------

/** Without what is selected: the row where it starts goes on with what follows it in the row where it ends. */
export function cut(rows: Row[], {from, to}: Selected): Edit {
  const first = rows[from.row];
  const parts = [...slice(first.parts, 0, from.offset), ...slice(rows[to.row].parts, to.offset)];
  return edit(swap(rows, from.row, to.row, {...first, parts}), caret(from.row, from.offset));
}

/**
 * With rows put in at a place: the first goes on the row there, and the rest of that row goes on the last. A list
 * keeps its shape, under the row it is put in; lines without a checkbox among them are of the kind of that row.
 */
export function insert(rows: Row[], at: Point, added: Row[]): Edit {
  const row = rows[at.row];
  const head = slice(row.parts, 0, at.offset);
  const tail = slice(row.parts, at.offset);
  const list = added.some(({done}) => done !== undefined);
  const placed = added.map((each) => (list ? line(row.depth + each.depth, each.done, each.parts) : like(row, each.parts)));
  // The row stays what it is, unless it is empty and takes a list
  if (!list || head.length || tail.length) placed[0] = {...row, parts: placed[0].parts};
  const last = placed.length - 1;
  const end = (last ? 0 : at.offset) + lengthOf(placed[last]);
  placed[0] = {...placed[0], parts: [...head, ...placed[0].parts]};
  placed[last] = {...placed[last], parts: [...placed[last].parts, ...tail]};
  return edit(swap(rows, at.row, at.row, ...placed), caret(at.row + last, end));
}

/** With text typed in place of what is selected. Next to a link, it isn't part of it. */
export function typeText(rows: Row[], selected: Selected, text: string): Edit {
  const cleared = cut(rows, selected);
  return insert(cleared.rows, cleared.selected.from, [line(0, undefined, [{text}])]);
}

/** What is selected, as text that reads back the same (see readPasted): what is on the line, or the lines of several rows. */
export function copied(rows: Row[], {from, to}: Selected): string {
  if (from.row === to.row) return writeParts(slice(rows[from.row].parts, from.offset, to.offset));
  return writeItems(
    rows.slice(from.row, to.row + 1).map((row, index, all) => ({
      ...row,
      parts: slice(row.parts, index ? 0 : from.offset, index === all.length - 1 ? to.offset : Infinity)
    }))
  );
}

// ---------- Rows ----------

/**
 * A new row at a place, with what follows it in the row there. An item without text moves out instead, and loses
 * its checkbox at the edge: that ends the list.
 */
export function split(rows: Row[], at: Point): Edit {
  const row = rows[at.row];
  if (!lengthOf(row)) return row.done === undefined ? {rows, selected: caret(at.row, 0)} : lift(rows, at.row);
  // At its start, the row goes down as it is
  const halves = at.offset ? [{...row, parts: slice(row.parts, 0, at.offset)}, like(row, slice(row.parts, at.offset))] : [like(row), row];
  return edit(swap(rows, at.row, at.row, ...halves), caret(at.row + 1, 0));
}

/**
 * What Backspace makes of a row at its start: an item moves out by one, and loses its checkbox at the edge; a remark
 * goes on the row above.
 */
export function lift(rows: Row[], at: number): Edit {
  const row = rows[at];
  if (row.done !== undefined) {
    if (row.depth) return shift(rows, caret(at, 0), -1);
    return edit(swap(rows, at, at, line(0, undefined, row.parts)), caret(at, 0));
  }
  if (!at) return {rows, selected: caret(0, 0)};
  return cut(rows, {from: {row: at - 1, offset: lengthOf(rows[at - 1])}, to: {row: at, offset: 0}});
}

/** What Delete makes at the end of a row: the next row goes on it. A row without text just goes. */
export function joinNext(rows: Row[], at: number): Edit {
  const end = lengthOf(rows[at]);
  if (at + 1 >= rows.length) return {rows, selected: caret(at, end)};
  if (!end) return edit(swap(rows, at, at), caret(at, 0));
  return cut(rows, {from: {row: at, offset: end}, to: {row: at + 1, offset: 0}});
}

/** Moves the items that are selected in by one (`by` 1) or out by one (-1), with the items under them. */
export function shift(rows: Row[], selected: Selected, by: 1 | -1): Edit {
  const {from, to} = selected;
  const top = Math.min(...rows.slice(from.row, to.row + 1).map(({depth}) => depth));
  let end = to.row + 1;
  while (end < rows.length && rows[end].done !== undefined && rows[end].depth > top) end++;
  // The items under them follow, unless the outermost of them is at the edge already
  const moves = (index: number) => index >= from.row && (index <= to.row || (index < end && top + by >= 0));
  return edit(
    rows.map((row, index) => (moves(index) ? {...row, depth: Math.max(0, row.depth + by)} : row)),
    selected
  );
}

/** Gives the rows that are selected a checkbox, or takes it from them when each has one. */
export function box(rows: Row[], selected: Selected): Edit {
  const within = (index: number) => index >= selected.from.row && index <= selected.to.row;
  const all = rows.every((row, index) => !within(index) || row.done !== undefined);
  return edit(
    rows.map((row, index) => (within(index) ? line(row.depth, all ? undefined : row.done || false, row.parts) : row)),
    selected
  );
}

/** Ticks the item of a row, or not anymore. */
export const tick = (rows: Row[], at: number): Row[] =>
  rows.map((row, index) => (index === at && row.done !== undefined ? {...row, done: !row.done} : row));

// ---------- Links ----------

/** The link that a place is in, or at an end of: where its text starts and ends in the row, and its address. */
export function linkAt(rows: Row[], at: Point): {from: number; to: number; url: string} | undefined {
  let from = 0;
  for (const {text, url} of rows[at.row].parts) {
    const to = from + text.length;
    if (url && at.offset >= from && at.offset <= to) return {from, to, url};
    from = to;
  }
  return undefined;
}

/** Whether a place is at an end of a link: what is typed there isn't part of it. */
export function besideLink(rows: Row[], at: Point): boolean {
  const found = linkAt(rows, at);
  return !!found && (at.offset === found.from || at.offset === found.to);
}

/**
 * Makes what is selected a link to an address, or text without one again. For the caret alone: the link it is in or
 * next to, and where there is none, a new link, which shows as its address does.
 */
export function link(rows: Row[], selected: Selected, url?: string): Edit {
  let {from, to} = selected;
  if (isCaret(selected)) {
    const found = linkAt(rows, from);
    if (!found) return url ? insert(rows, from, [line(0, undefined, [{text: labelOf(url), url}])]) : {rows, selected};
    [from, to] = [
      {row: from.row, offset: found.from},
      {row: from.row, offset: found.to}
    ];
  }
  let end = to.offset;
  const linked = rows.map((row, index) => {
    if (index < from.row || index > to.row) return row;
    const [start, stop] = [index === from.row ? from.offset : 0, index === to.row ? to.offset : Infinity];
    // A link that showed as its address did shows as the new one does
    const within = slice(row.parts, start, stop).map((part): Part => {
      const text = part.url && url && part.text === labelOf(part.url) ? labelOf(url) : part.text;
      return url ? {text, url} : {text};
    });
    if (index === to.row) end = start + within.reduce((sum, {text}) => sum + text.length, 0);
    return {...row, parts: [...slice(row.parts, 0, start), ...within, ...slice(row.parts, stop)]};
  });
  return edit(linked, caret(to.row, end));
}

/** The parts with the addresses that are written in them as links; undefined when there is none. */
function withLinks(parts: Part[]): Part[] | undefined {
  const links = (all: Part[]) => all.filter(({url}) => url).length;
  const read = parts.flatMap((part) => (part.url ? [part] : readTyped(part.text)));
  return links(read) > links(parts) ? read : undefined;
}

/** With the addresses that are written before a place in its row as links; undefined when there is none. */
export function linkBefore(rows: Row[], at: Point): Edit | undefined {
  const row = rows[at.row];
  const before = withLinks(slice(row.parts, 0, at.offset));
  if (!before) return undefined;
  const linked = {...row, parts: [...before, ...slice(row.parts, at.offset)]};
  return edit(swap(rows, at.row, at.row, linked), caret(at.row, lengthOf({...row, parts: before})));
}

/** With the addresses that are written anywhere as links; undefined when there is none. */
export function linkAll(rows: Row[]): Row[] | undefined {
  const linked = rows.map((row) => withLinks(row.parts));
  return linked.some(Boolean) ? tidy(rows.map((row, index) => ({...row, parts: linked[index] || row.parts}))) : undefined;
}

// What starts an item, when typed at the start of a remark
const BOX = /^(?:[-*+]|\[([ xX]?)\]) $/;

/**
 * What a space makes that was typed at a place: of "- " or "[x] " at the start of a remark an item, and of the
 * addresses before it links. Undefined when it makes nothing.
 */
export function spaced(rows: Row[], at: Point): Edit | undefined {
  const row = rows[at.row];
  const before = slice(row.parts, 0, at.offset);
  const box = row.done === undefined && before.length === 1 && !before[0].url && BOX.exec(before[0].text);
  if (!box) return linkBefore(rows, at);
  return edit(swap(rows, at.row, at.row, line(0, /x/i.test(box[1] || ''), slice(row.parts, at.offset))), caret(at.row, 0));
}
