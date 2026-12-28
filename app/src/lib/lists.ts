// What to get done in a phase, as a document that several editors write at once: a text of Yjs (a CRDT), which
// merges what they change, whatever the order their changes come in. Its lines are the rows of the editor
// (lib/items.ts):
// - a row is the text up to a line break, and the break says what the row is (its attributes): `item` ("todo" or
//   "done" for an item, "bullet", "h1" to "h3" for a heading, none for a remark), `depth` (how far in an item or a
//   bullet is, none at the edge) and `subs` (see Item);
// - a link is text with the attribute `link`, its address, and `title` when it says something of the address; text
//   that is bold or code has `bold` or `code`.
// An attribute that an editor took away is there still, empty, and reads as none (see GONE).
// So two editors that change different things of a row both get what they wanted: one ticks it while another moves
// it in, or writes in it. These functions read the rows of such a text, and write into it what an editor changed.
import * as Y from 'yjs';
import {isListed, type Item, type Kind, type Part} from './goals.ts';
import {lengthOf, tidy, type Point, type Selected} from './items.ts';

type Attributes = Record<string, unknown>;

/** A character of the text, with what it is: of a link (`link`, `title`), bold or code, or the break of a row (`item`, `depth`, `subs`). */
interface Flat {
  text: string;
  /** For each character, its attributes as one string to compare */
  marks: string[];
}

const BREAK = '\n';
// What an attribute is once an editor took it away: empty, which reads as none. Not removed, which Yjs writes as
// nothing at all: what another editor made of it meanwhile would then go on over the text after it (see writeText)
const GONE = '';
// The deepest a row is taken to be, whatever the text says
const MAX_DEPTH = 20;

// What a row without a checkbox says it is
const KINDS = new Set(['bullet', 'h1', 'h2', 'h3']);

const rowAttributes = (row: Item): Attributes => {
  const {depth, done, kind, subs} = row;
  if (done === undefined && !kind) return {};
  return {item: done === undefined ? kind : done ? 'done' : 'todo', ...(depth && isListed(row) ? {depth} : {}), ...(subs && done !== undefined ? {subs} : {})};
};
const partAttributes = ({url, title, bold, code}: Part): Attributes => ({
  ...(url ? {link: url} : {}),
  ...(url && title ? {title} : {}),
  ...(bold ? {bold: true} : {}),
  ...(code ? {code: true} : {})
});

/** Of the attributes of a character, those that say what it is. */
function known(char: string, attributes: Attributes | undefined): Attributes {
  const all = attributes || {};
  if (char !== BREAK) {
    const link = typeof all.link === 'string' && all.link;
    return {
      ...(link ? {link} : {}),
      ...(link && typeof all.title === 'string' && all.title ? {title: all.title} : {}),
      ...(all.bold === true ? {bold: true} : {}),
      ...(all.code === true ? {code: true} : {})
    };
  }
  const checked = all.item === 'todo' || all.item === 'done';
  if (!checked && !KINDS.has(all.item as string)) return {};
  const depth = Number.isInteger(all.depth) && (checked || all.item === 'bullet') ? Math.min(Math.max(all.depth as number, 0), MAX_DEPTH) : 0;
  return {item: all.item, ...(depth ? {depth} : {}), ...(checked && typeof all.subs === 'string' && all.subs ? {subs: all.subs} : {})};
}

/** The row that a break says, with its parts. */
function rowOf(attributes: Attributes | undefined, parts: Part[]): Item {
  const {item, depth, subs} = known(BREAK, attributes) as {item?: string; depth?: number; subs?: string};
  if (item === 'todo' || item === 'done') return {depth: depth || 0, done: item === 'done', parts, ...(subs ? {subs} : {})};
  return {depth: depth || 0, ...(item ? {kind: item as Kind} : {}), parts};
}

const mark = (attributes: Attributes): string => JSON.stringify(attributes, Object.keys(attributes).sort());

function flatOf(text: Y.Text): Flat {
  const flat: Flat = {text: '', marks: []};
  for (const {insert, attributes} of text.toDelta() as Array<{insert: unknown; attributes?: Attributes}>) {
    if (typeof insert !== 'string') continue;
    for (const char of insert.split('')) flat.marks.push(mark(known(char, attributes)));
    flat.text += insert;
  }
  return flat;
}

function flatRows(rows: Item[]): Flat {
  const flat: Flat = {text: '', marks: []};
  const add = (text: string, attributes: Attributes) => {
    flat.text += text;
    for (let at = 0; at < text.length; at++) flat.marks.push(mark(attributes));
  };
  for (const row of rows) {
    for (const part of row.parts) add(part.text, partAttributes(part));
    add(BREAK, rowAttributes(row));
  }
  return flat;
}

/** The rows of a text, as they can be (see tidy): what is after its last break is a remark. */
export function readText(text: Y.Text): Item[] {
  const rows: Item[] = [];
  let parts: Part[] = [];
  for (const {insert, attributes} of text.toDelta() as Array<{insert: unknown; attributes?: Attributes}>) {
    if (typeof insert !== 'string') continue;
    insert.split(BREAK).forEach((piece, index) => {
      if (index) {
        rows.push(rowOf(attributes, parts));
        parts = [];
      }
      const {link, title, bold, code} = known('', attributes) as {link?: string; title?: string; bold?: boolean; code?: boolean};
      if (piece) parts.push({text: piece, ...(link ? {url: link} : {}), ...(title ? {title} : {}), ...(bold ? {bold} : {}), ...(code ? {code} : {})});
    });
  }
  if (parts.length) rows.push({depth: 0, parts});
  return tidy(rows);
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

const rowKey = ({depth, done, kind, parts, subs}: Item): string =>
  JSON.stringify([depth, done, kind || '', subs || '', parts.map(({text, url, title, bold, code}) => [text, url || '', title || '', !!bold, !!code])]);
// Rows are matched one to one up to this many pairs of them; over it, all that is between the first and the last
// that differ is one stretch
const MOST_PAIRS = 250000;

/**
 * The stretches of rows that differ between two lists, each as where it is in both: the rows between them are the
 * same, in the same order (the longest such choice of rows).
 */
function stretches(before: string[], after: string[]): Array<{from: number; to: number; nextFrom: number; nextTo: number}> {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start++;
  let end = 0;
  while (end < most - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const [a, b] = [before.slice(start, before.length - end), after.slice(start, after.length - end)];
  if (!a.length && !b.length) return [];
  if (!a.length || !b.length || a.length * b.length > MOST_PAIRS) return [{from: start, to: start + a.length, nextFrom: start, nextTo: start + b.length}];
  // How many rows the ends of both have in common, from each pair of places
  const common = Array.from({length: a.length + 1}, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) common[i][j] = a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  }
  const found: Array<{from: number; to: number; nextFrom: number; nextTo: number}> = [];
  let open: {from: number; nextFrom: number} | undefined;
  let [i, j] = [0, 0];
  const close = () => {
    if (open) found.push({...open, to: start + i, nextTo: start + j});
    open = undefined;
  };
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      close();
      i++;
      j++;
      continue;
    }
    open ||= {from: start + i, nextFrom: start + j};
    if (j >= b.length || (i < a.length && common[i + 1][j] >= common[i][j + 1])) i++;
    else j++;
  }
  close();
  return found;
}

/**
 * Makes the text say these rows, by changing as little of it as there is between the two: what was typed goes in
 * where it was typed, a row that moved is taken out and put in without the rows it went past, and what another
 * editor wrote meanwhile around these stays. To call in a transaction of the document.
 */
export function writeText(text: Y.Text, rows: Item[]): void {
  let current = readText(text);
  const all = stretches(current.map(rowKey), rows.map(rowKey));
  // Each stretch by itself, from the last: those before it are where they were
  for (const {from, to, nextFrom, nextTo} of all.length > 1 ? all.reverse() : []) {
    current = [...current.slice(0, from), ...rows.slice(nextFrom, nextTo), ...current.slice(to)];
    writeStretch(text, current);
  }
  writeStretch(text, rows);
}

/** Makes the text say these rows, by changing what is between the first and the last character that differ. */
function writeStretch(text: Y.Text, rows: Item[]): void {
  const old = flatOf(text);
  const next = flatRows(rows);
  const most = Math.min(old.text.length, next.text.length);
  let start = 0;
  while (start < most && old.text[start] === next.text[start]) start++;
  // Not between the two halves of a character
  if (start && isHigh(old.text.charCodeAt(start - 1))) start--;
  let end = 0;
  while (end < most - start && old.text[old.text.length - 1 - end] === next.text[next.text.length - 1 - end]) end++;
  if (end && isLow(old.text.charCodeAt(old.text.length - end))) end--;

  const stop = next.text.length - end;
  if (old.text.length - end > start) text.delete(start, old.text.length - end - start);
  // What is new, each stretch with what it is
  for (let at = start; at < stop; ) {
    let to = at + 1;
    while (to < stop && next.marks[to] === next.marks[at]) to++;
    text.insert(at, next.text.slice(at, to), JSON.parse(next.marks[at]));
    at = to;
  }
  // What stays, where it is something else now
  const shift = next.text.length - old.text.length;
  const stays = (at: number) => at < start || at >= stop;
  const was = (at: number) => old.marks[at < start ? at : at - shift];
  for (let at = 0; at < next.text.length; at++) {
    if (!stays(at) || was(at) === next.marks[at]) continue;
    let until = at + 1;
    while (until < next.text.length && stays(until) && was(until) === was(at) && next.marks[until] === next.marks[at]) until++;
    // Only what differs: what another editor changes of the same row meanwhile stays theirs
    const [before, after]: Attributes[] = [JSON.parse(was(at)), JSON.parse(next.marks[at])];
    const change: Attributes = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[key] !== after[key]) change[key] = key in after ? after[key] : GONE;
    }
    text.format(at, until - at, change);
    // ... and where it ends, by this change too. Yjs lets it end where what was there before did, which another editor
    // may take away meanwhile, with the checkbox, the link or the row: then it would go on over the text after it
    if (until < next.text.length) {
      const follows: Attributes = JSON.parse(next.marks[until]);
      text.format(until, 1, Object.fromEntries(Object.keys(change).map((key) => [key, key in follows ? follows[key] : null])));
    }
    at = until - 1;
  }
}

/** How many characters of the text come before a place in its rows. */
export function indexOf(rows: Item[], {row, offset}: Point): number {
  let index = offset;
  for (let at = 0; at < row; at++) index += lengthOf(rows[at]) + 1;
  return index;
}

/** The place in the rows after that many characters of the text. */
export function pointOf(rows: Item[], index: number): Point {
  let left = Math.max(0, index);
  for (let row = 0; row < rows.length; row++) {
    const length = lengthOf(rows[row]);
    if (left <= length || row === rows.length - 1) return {row, offset: Math.min(left, length)};
    left -= length + 1;
  }
  return {row: 0, offset: 0};
}

/**
 * A place in the text that stays where it is in what is written, whatever the editors write around it. As JSON,
 * for the other editors too.
 */
export type Anchor = unknown;

export const anchorAt = (text: Y.Text, rows: Item[], point: Point): Anchor =>
  Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, Math.min(indexOf(rows, point), text.length)));

/** Where an anchor is in the rows now; undefined when it is of another text, or of none. */
export function pointAt(text: Y.Text, rows: Item[], anchor: Anchor): Point | undefined {
  if (!text.doc || !anchor) return undefined;
  let found: Y.AbsolutePosition | null = null;
  try {
    found = Y.createAbsolutePositionFromRelativePosition(Y.createRelativePositionFromJSON(anchor), text.doc);
  } catch {
    // Not an anchor
  }
  return found && found.type === text ? pointOf(rows, found.index) : undefined;
}

/** What is selected, as two anchors. */
export interface Held {
  from: Anchor;
  to: Anchor;
}

export const hold = (text: Y.Text, rows: Item[], {from, to}: Selected): Held => ({from: anchorAt(text, rows, from), to: anchorAt(text, rows, to)});

export function held(text: Y.Text, rows: Item[], {from, to}: Held): Selected | undefined {
  const [start, end] = [pointAt(text, rows, from), pointAt(text, rows, to)];
  if (!start || !end) return undefined;
  const ordered = start.row < end.row || (start.row === end.row && start.offset <= end.offset);
  return ordered ? {from: start, to: end} : {from: end, to: start};
}
