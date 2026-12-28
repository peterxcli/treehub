// What to get done in a phase, while the user writes it as it shows: what the keys and the buttons of the editor
// (dashboard/components/ItemsEditor.vue) make of its rows. Pure functions, from the rows and what is selected in them
// to the rows after the change, and what is selected then.
import {isListed, issueOf, issueUrl, labelOf, readItems, readParts, readTyped, writeItems, writeParts, type Item, type Kind, type Part} from './goals.ts';

/** A line in the editor (see Item): an item of the list, a bullet of it, a heading or a remark. One without parts is empty. */
export type Row = Item;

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
/**
 * A row as it can be: only an item or a bullet is under another, a heading and a remark are at the edge; and only an
 * item is told with subtasks.
 */
const line = ({depth, done, kind, parts, subs}: Row): Row => {
  if (done !== undefined) return {depth, done, parts, ...(subs ? {subs} : {})};
  return kind === 'bullet' ? {depth, kind, parts} : {depth: 0, ...(kind ? {kind} : {}), parts};
};
/** A row of the same kind as another, not done: but a remark, after a heading. */
const like = (row: Row, parts: Part[] = []): Row => line({depth: row.depth, done: row.done === undefined ? undefined : false, kind: row.kind === 'bullet' ? 'bullet' : undefined, parts});
const remark = (parts: Part[]): Row => ({depth: 0, parts});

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

/** Parts that follow each other and show the same (with the same address and title, or without one; bold, code) are one part. */
function join(parts: Part[]): Part[] {
  const joined: Part[] = [];
  for (const part of parts) {
    const last = joined[joined.length - 1];
    if (last && last.url === part.url && last.title === part.title && !last.bold === !part.bold && !last.code === !part.code) last.text += part.text;
    else if (part.text) joined.push({...part});
  }
  return joined;
}

/**
 * The rows as they can be, which is as their text reads back (see readItems): an item or a bullet is under the
 * nearest one above that is less far in, and one further in than it. There is always a row to write in.
 */
export function tidy(rows: Row[]): Row[] {
  // How far in the items and bullets are that the next one may be under, the outermost first
  const above: number[] = [];
  const tidied = rows.map((row) => {
    if (!isListed(row)) above.length = 0;
    else {
      while (above.length && row.depth < above[above.length - 1]) above.pop();
      if (!above.length || row.depth > above[above.length - 1]) above.push(row.depth);
    }
    return line({...row, depth: above.length - 1, parts: join(row.parts)});
  });
  return tidied.length ? tidied : [{depth: 0, done: false, parts: []}];
}

const edit = (rows: Row[], selected: Selected): Edit => ({rows: tidy(rows), selected});
/** With other rows in place of those from one to another. */
const swap = (rows: Row[], from: number, to: number, ...others: Row[]): Row[] => [...rows.slice(0, from), ...others, ...rows.slice(to + 1)];

/** The lines of a text (see readItems), as rows. */
export const readRows = (text: string): Row[] => readItems(text);

/** What was copied as text, as rows to put in. A line that is nothing but a remark is what it says, with the spaces around it. */
export function readPasted(text: string): Row[] {
  const lines = text.split(/\r\n?|\n/).filter((each) => each.trim());
  const rows = readRows(lines.join('\n'));
  return rows.length === 1 && !isListed(rows[0]) && !rows[0].kind ? [remark(readParts(lines[0]))] : rows;
}

// ---------- Text ----------

/** Without what is selected: the row where it starts goes on with what follows it in the row where it ends. */
export function cut(rows: Row[], {from, to}: Selected): Edit {
  const first = rows[from.row];
  const parts = [...slice(first.parts, 0, from.offset), ...slice(rows[to.row].parts, to.offset)];
  return edit(swap(rows, from.row, to.row, {...first, parts}), caret(from.row, from.offset));
}

/**
 * With rows put in at a place: the first goes on the row there, and the rest of that row goes on the last. Rows that
 * are more than remarks keep their shape, a list under the row it is put in; remarks alone are of the kind of that
 * row.
 */
export function insert(rows: Row[], at: Point, added: Row[]): Edit {
  const row = rows[at.row];
  const head = slice(row.parts, 0, at.offset);
  const tail = slice(row.parts, at.offset);
  const list = added.some((each) => isListed(each) || each.kind);
  const placed = added.map((each) => (list ? line({...each, depth: row.depth + each.depth, subs: undefined}) : like(row, each.parts)));
  // The row stays what it is, unless it is empty and takes a list
  if (!list || head.length || tail.length) placed[0] = {...row, parts: placed[0].parts};
  const last = placed.length - 1;
  const end = (last ? 0 : at.offset) + lengthOf(placed[last]);
  placed[0] = {...placed[0], parts: [...head, ...placed[0].parts]};
  placed[last] = {...placed[last], parts: [...placed[last].parts, ...tail]};
  return edit(swap(rows, at.row, at.row, ...placed), caret(at.row + last, end));
}

/** With text typed in place of what is selected, bold or code when it is to be (`as`). Next to a link, it isn't part of it. */
export function typeText(rows: Row[], selected: Selected, text: string, as: Pick<Part, 'bold' | 'code'> = {}): Edit {
  const cleared = cut(rows, selected);
  return insert(cleared.rows, cleared.selected.from, [remark([{text, ...as}])]);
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
 * A new row at a place, with what follows it in the row there. An item or a bullet without text moves out instead,
 * and is a remark at the edge: that ends the list. So is a heading without text.
 */
export function split(rows: Row[], at: Point): Edit {
  const row = rows[at.row];
  if (!lengthOf(row)) return isListed(row) || row.kind ? lift(rows, at.row) : {rows, selected: caret(at.row, 0)};
  // What was put under the row for its links (see withSubtasks) stays told with them, on whichever row they are now
  const told = (half: Row): Row => line({...half, subs: half.parts.some(({url}) => issueOf(url)) ? row.subs : undefined});
  // At the end of a row that has rows under it, the new one is the first of them: they stay under their row
  if (at.offset === lengthOf(row) && under(rows, at.row) > at.row + 1) {
    return edit(swap(rows, at.row + 1, at.row, {...like(row), depth: row.depth + 1}), caret(at.row + 1, 0));
  }
  // At its start, the row goes down as it is
  const halves = at.offset
    ? [told({...row, parts: slice(row.parts, 0, at.offset)}), told(like(row, slice(row.parts, at.offset)))]
    : [like(row), row];
  return edit(swap(rows, at.row, at.row, ...halves), caret(at.row + 1, 0));
}

/**
 * What Backspace makes of a row at its start: an item or a bullet moves out by one, and is a remark at the edge, as
 * a heading is; a remark goes on the row above.
 */
export function lift(rows: Row[], at: number): Edit {
  const row = rows[at];
  if (isListed(row) && row.depth) return shift(rows, caret(at, 0), -1);
  if (isListed(row) || row.kind) return edit(swap(rows, at, at, remark(row.parts)), caret(at, 0));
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

/** Moves the items and bullets that are selected in by one (`by` 1) or out by one (-1), with those under them. */
export function shift(rows: Row[], selected: Selected, by: 1 | -1): Edit {
  const {from, to} = selected;
  const top = Math.min(...rows.slice(from.row, to.row + 1).map(({depth}) => depth));
  let end = to.row + 1;
  while (end < rows.length && isListed(rows[end]) && rows[end].depth > top) end++;
  // The items under them follow, unless the outermost of them is at the edge already
  const moves = (index: number) => index >= from.row && (index <= to.row || (index < end && top + by >= 0));
  return edit(
    rows.map((row, index) => (moves(index) ? {...row, depth: Math.max(0, row.depth + by)} : row)),
    selected
  );
}

/** Makes of the rows that are selected what `make` does of each, or remarks when each is that (`is`) already. */
function turn(rows: Row[], selected: Selected, is: (row: Row) => boolean, make: (row: Row) => Row): Edit {
  const within = (index: number) => index >= selected.from.row && index <= selected.to.row;
  const all = rows.every((row, index) => !within(index) || is(row));
  return edit(
    rows.map((row, index) => (within(index) ? (all ? remark(row.parts) : make(row)) : row)),
    selected
  );
}

/** Gives the rows that are selected a checkbox, or takes it from them when each has one. */
export const box = (rows: Row[], selected: Selected): Edit =>
  turn(rows, selected, ({done}) => done !== undefined, (row) => line({...row, done: row.done || false}));

/** Makes the rows that are selected bullets of the list, or remarks when each is a bullet. */
export const bullet = (rows: Row[], selected: Selected): Edit =>
  turn(rows, selected, ({kind}) => kind === 'bullet', ({depth, parts}) => ({depth, kind: 'bullet', parts}));

/** Makes the rows that are selected headings: the largest, then as the first of them, one smaller each time, then remarks. */
export function head(rows: Row[], selected: Selected): Edit {
  const kind = ({h1: 'h2', h2: 'h3'} as Record<string, Kind>)[rows[selected.from.row].kind || ''] || 'h1';
  return turn(rows, selected, (row) => row.kind === 'h3', ({parts}) => ({depth: 0, kind, parts}));
}

/** Where the rows end that are under one. */
export function under(rows: Row[], at: number): number {
  let end = at + 1;
  while (isListed(rows[at]) && end < rows.length && isListed(rows[end]) && rows[end].depth > rows[at].depth) end++;
  return end;
}

/**
 * A place to put a row, with what is under it: before the row `to` (after the last one, when there is none), as far
 * in as from `min` to `max`.
 */
export interface Spot {
  to: number;
  min: number;
  max: number;
}

/**
 * Where a row can be put, with what is under it (see `place`): between any two rows but those. An item is at least
 * as far in there as the item after, which stays under what it is under, and at most one further in than the item
 * before. A remark is at the edge, so not where the item after is under another. Where the row is counts too: there,
 * it can be moved in or out.
 */
export function spots(rows: Row[], at: number): Spot[] {
  const end = under(rows, at);
  const found: Spot[] = [];
  for (let to = 0; to <= rows.length; to++) {
    if (to > at && to <= end) continue;
    const before = rows[to - 1];
    const after = rows[to === at ? end : to];
    const min = after && isListed(after) ? after.depth : 0;
    const max = !isListed(rows[at]) || !before || !isListed(before) ? 0 : before.depth + 1;
    if (min <= max) found.push({to, min, max});
  }
  return found;
}

/**
 * Puts a row at one of its places (see `spots`), that far in, with what is under it. What is selected stays on the
 * text it is on.
 */
export function place(rows: Row[], at: number, to: number, depth: number, selected?: Selected): {rows: Row[]; selected?: Selected} {
  const end = under(rows, at);
  const by = isListed(rows[at]) ? depth - rows[at].depth : 0;
  const moved = rows.slice(at, end).map((row) => (by && isListed(row) ? {...row, depth: row.depth + by} : row));
  const rest = [...rows.slice(0, at), ...rows.slice(end)];
  const into = to > at ? to - moved.length : to;
  const point = ({row, offset}: Point): Point => {
    if (row >= at && row < end) return {row: into + row - at, offset};
    const left = row < at ? row : row - moved.length;
    return {row: left < into ? left : left + moved.length, offset};
  };
  return {
    rows: tidy([...rest.slice(0, into), ...moved, ...rest.slice(into)]),
    selected: selected && {from: point(selected.from), to: point(selected.to)}
  };
}

/**
 * Moves the rows that are selected up (`by` -1) or down (1), with the items under them, past the row before or after
 * that is as far in, and what is under that one.
 */
export function move(rows: Row[], selected: Selected, by: 1 | -1): Edit {
  const {from, to} = selected;
  // From the outermost of them, with all that is under it
  let start = from.row;
  for (let at = from.row; at <= to.row; at++) if (rows[at].depth < rows[start].depth) start = at;
  const top = rows[start].depth;
  start = from.row;
  let end = under(rows, to.row);
  while (end < rows.length && isListed(rows[end]) && rows[end].depth > top) end++;
  // The row to pass: before, the nearest that is as far in, unless what they are under comes first
  let [first, last] = [start, end];
  if (by < 0) {
    first = start - 1;
    while (first >= 0 && isListed(rows[first]) && rows[first].depth > top) first--;
    if (first < 0 || (rows[first].depth < top && isListed(rows[first])) || (!isListed(rows[first]) && top)) return {rows, selected};
  } else {
    if (end >= rows.length || (isListed(rows[end]) && rows[end].depth < top) || (!isListed(rows[end]) && top)) return {rows, selected};
    last = under(rows, end);
  }
  const moved = rows.slice(start, end);
  const passed = by < 0 ? rows.slice(first, start) : rows.slice(end, last);
  const shift = by < 0 ? -passed.length : passed.length;
  const place = ({row, offset}: Point): Point => ({row: row + shift, offset});
  return edit(
    [...rows.slice(0, first), ...(by < 0 ? [...moved, ...passed] : [...passed, ...moved]), ...rows.slice(last)],
    {from: place(from), to: place(to)}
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

/**
 * Whether a place is at an end of a part that isn't plain text (a link, or what is bold or code): the browser would
 * type there into either side.
 */
export function atSeam(rows: Row[], at: Point): boolean {
  let start = 0;
  return rows[at.row].parts.some((part) => {
    const end = start + part.text.length;
    const found = (at.offset === start || at.offset === end) && !!(part.url || part.bold || part.code);
    start = end;
    return found;
  });
}

/** How text typed at a place shows: bold or code, as what is before it does, or what follows at the start of a row. Not as a link, though. */
export function styleAt(rows: Row[], at: Point): Pick<Part, 'bold' | 'code'> {
  let end = 0;
  for (const {text, bold, code} of rows[at.row].parts) {
    end += text.length;
    if (at.offset <= end) return {...(bold ? {bold} : {}), ...(code ? {code} : {})};
  }
  return {};
}

/** The parts of what is selected in a row, and where it starts and ends there. */
function chosen(rows: Row[], {from, to}: Selected, index: number): {start: number; stop: number; parts: Part[]} {
  const [start, stop] = [index === from.row ? from.offset : 0, index === to.row ? to.offset : Infinity];
  return {start, stop, parts: slice(rows[index].parts, start, stop)};
}

/** Whether all of what is selected is bold, or code. */
export const isMarked = (rows: Row[], selected: Selected, as: 'bold' | 'code'): boolean =>
  rows.every((_, index) => index < selected.from.row || index > selected.to.row || chosen(rows, selected, index).parts.every((part) => part[as]));

/** Makes what is selected bold or code, or not anymore when all of it is. */
export function mark(rows: Row[], selected: Selected, as: 'bold' | 'code'): Edit {
  const within = (index: number) => index >= selected.from.row && index <= selected.to.row;
  const on = !isMarked(rows, selected, as);
  return edit(
    rows.map((row, index) => {
      if (!within(index)) return row;
      const {start, stop, parts} = chosen(rows, selected, index);
      const marked = parts.map((part): Part => {
        const {[as]: _was, ...rest} = part;
        return on ? {...rest, [as]: true} : rest;
      });
      return {...row, parts: [...slice(row.parts, 0, start), ...marked, ...slice(row.parts, stop)]};
    }),
    selected
  );
}

/**
 * Makes what is selected a link to an address, or text without one again. For the caret alone: the link it is in or
 * next to, and where there is none, a new link, which shows as its address does.
 */
export function link(rows: Row[], selected: Selected, url?: string): Edit {
  let {from, to} = selected;
  if (isCaret(selected)) {
    const found = linkAt(rows, from);
    if (!found) return url ? insert(rows, from, [remark([{text: labelOf(url), url}])]) : {rows, selected};
    [from, to] = [
      {row: from.row, offset: found.from},
      {row: from.row, offset: found.to}
    ];
  }
  let end = to.offset;
  const linked = rows.map((row, index) => {
    if (index < from.row || index > to.row) return row;
    const {start, stop, parts} = chosen(rows, {from, to}, index);
    // A link that showed as its address did shows as the new one does. What it says of its address stays with it
    const within = parts.map((part): Part => {
      const {url: was, title, ...rest} = part;
      const text = was && url && part.text === labelOf(was) ? labelOf(url) : part.text;
      return url ? {...rest, text, url, ...(title ? {title} : {})} : {...rest, text};
    });
    if (index === to.row) end = start + within.reduce((sum, {text}) => sum + text.length, 0);
    return {...row, parts: [...slice(row.parts, 0, start), ...within, ...slice(row.parts, stop)]};
  });
  return edit(linked, caret(to.row, end));
}

/** The parts with the addresses that are written in them as links; undefined when there is none. */
function withLinks(parts: Part[]): Part[] | undefined {
  const links = (all: Part[]) => all.filter(({url}) => url).length;
  // In code, an address is what it says
  const read = parts.flatMap((part) => (part.url || part.code ? [part] : readTyped(part.text).map((each) => (part.bold ? {...each, bold: true} : each))));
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

// What starts an item, a bullet or a heading, when typed at the start of a row
const STARTS = /^(?:\[(?<box>[ xX]?)\]|(?<bullet>[-*+])|(?<heading>#{1,3})) $/;

/**
 * What a space makes that was typed at a place. At the start of a row, as in Markdown: "[ ] " or "[x] " makes an
 * item of a row without a checkbox, "- " a bullet of a remark, and "# " to "### " a heading of a remark or of
 * another. Elsewhere, the addresses before it are links. Undefined when it makes nothing.
 */
export function spaced(rows: Row[], at: Point): Edit | undefined {
  const row = rows[at.row];
  const before = slice(row.parts, 0, at.offset);
  // Bold as the text after it may be, where it was typed before that
  const typed = before.length === 1 && !before[0].url && !before[0].code && row.done === undefined && STARTS.exec(before[0].text);
  const {box, bullet: dash, heading} = (typed && typed.groups) || {};
  const parts = slice(row.parts, at.offset);
  let made: Row | undefined;
  if (box !== undefined) made = {depth: row.depth, done: /x/i.test(box), parts};
  else if (dash && !row.kind) made = {depth: 0, kind: 'bullet', parts};
  else if (heading && row.kind !== 'bullet') made = {depth: 0, kind: `h${heading.length}` as Kind, parts};
  return made ? edit(swap(rows, at.row, at.row, made), caret(at.row, 0)) : linkBefore(rows, at);
}

// "**bold**" and "`code`", just typed
const CLOSED = /(?:\*\*(?=\S)(?<bold>[^*]+?)(?<=\S)\*\*|\x60(?<code>[^\x60]+)\x60)$/;

/**
 * What the last "*" of "**bold**" makes that was typed before a place, or the last "`" of "`code`": what is between
 * them is that, without them. Undefined when it makes nothing.
 */
export function closed(rows: Row[], at: Point): Edit | undefined {
  const row = rows[at.row];
  let start = 0;
  for (const [index, part] of row.parts.entries()) {
    const end = start + part.text.length;
    const found = at.offset > start && at.offset <= end && !part.code && CLOSED.exec(part.text.slice(0, at.offset - start));
    if (found) {
      const {bold, code} = found.groups!;
      const text = bold ?? code;
      const made: Part[] = [
        {...part, text: part.text.slice(0, found.index)},
        {...part, text, ...(bold === undefined ? {code: true} : {bold: true})},
        {...part, text: part.text.slice(at.offset - start)}
      ];
      const parts = [...row.parts.slice(0, index), ...made, ...row.parts.slice(index + 1)];
      return edit(swap(rows, at.row, at.row, {...row, parts}), caret(at.row, start + found.index + text.length));
    }
    start = end;
  }
  return undefined;
}

// ---------- Subtasks ----------

/** A subtask of an issue in Jira, and whether it still is to do. */
export interface Subtask {
  key: string;
  open: boolean;
}

/** The keys of the issues in Jira that the rows under one link to. */
const linkedUnder = (rows: Row[], at: number): Set<string> =>
  new Set(rows.slice(at + 1, under(rows, at)).flatMap(({parts}) => parts.flatMap(({url}) => issueOf(url) || [])));

const subtaskRow = (depth: number, key: string): Row => ({depth, done: false, parts: [{text: key, url: issueUrl(key)}]});

/**
 * With the subtasks of the issues that the items link to, each as an item under its own: those that are still to do,
 * in the order Jira has them in, once. A subtask that the user took away doesn't come back, nor does one that is
 * under the item already. Undefined when there is nothing to put.
 * @param subtasksOf the subtasks of an issue, by its key; none for an issue without, or one that isn't known
 */
export function withSubtasks(rows: Row[], subtasksOf: (key: string) => Subtask[]): Row[] | undefined {
  const all = [...rows];
  let changed = false;
  // From the last row: what is put under one doesn't move those before it
  for (let at = all.length - 1; at >= 0; at--) {
    const row = all[at];
    if (row.done === undefined) continue;
    // Each once, though the item links to their issue twice
    const subtasks = [...new Map(row.parts.flatMap(({url}) => subtasksOf(issueOf(url) || '')).map((each) => [each.key, each])).values()];
    const seen = new Set((row.subs || '').split(' '));
    if (subtasks.every(({key}) => seen.has(key))) continue;
    const there = linkedUnder(all, at);
    const added = subtasks.filter(({key, open}) => open && !seen.has(key) && !there.has(key));
    all[at] = {...row, subs: [...new Set([...(row.subs ? row.subs.split(' ') : []), ...subtasks.map(({key}) => key)])].join(' ')};
    // After what is under the item
    all.splice(under(all, at), 0, ...added.map(({key}) => subtaskRow(row.depth + 1, key)));
    changed = true;
  }
  return changed ? tidy(all) : undefined;
}

/** Whether a subtask is under an item: the rows under it link to it. */
export const hasSubtask = (rows: Row[], at: number, key: string): boolean => linkedUnder(rows, at).has(key);

/**
 * Puts a subtask under an item, after what is there, or takes away the rows under it that link to it, with what is
 * under them.
 */
export function setSubtask(rows: Row[], at: number, key: string, on: boolean): Edit {
  const end = under(rows, at);
  // The user chose: it isn't put there, or back, for them anymore (see withSubtasks)
  const item = {...rows[at], subs: [...new Set([...(rows[at].subs ? rows[at].subs!.split(' ') : []), key])].join(' ')};
  if (on) return edit([...rows.slice(0, at), item, ...rows.slice(at + 1, end), subtaskRow(item.depth + 1, key), ...rows.slice(end)], caret(end, key.length));
  const kept: Row[] = [];
  for (let each = at + 1; each < end; ) {
    const links = rows[each].parts.some(({url}) => issueOf(url) === key);
    const next = links ? under(rows, each) : each + 1;
    if (!links) kept.push(rows[each]);
    each = next;
  }
  return edit([...rows.slice(0, at), item, ...kept, ...rows.slice(end)], caret(at, lengthOf(item)));
}
