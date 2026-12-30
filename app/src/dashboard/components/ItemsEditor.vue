<script setup lang="ts">
// What to get done, written as it shows: a row with a checkbox for each item, under the one above when it is moved
// in, bullets and headings, text that is bold or code, and links by their text, each with what GitHub or Jira says
// of what it is to. The rows are a text that several editors write at once (lib/lists.ts): what this one changes
// goes into the text, and what the others change comes from it, with where they are.
//
// The rows on the page are the user's to type in: the browser does that, and the rows are read back from the page.
// Whatever changes the rows themselves (a new row, joining two, moving one in, pasting) is worked out apart from the
// page (lib/items.ts), and the rows are drawn again.
//
// A row is dragged by the handle that shows left of it, with what is under it, to between any two other rows: a line
// shows where it goes, as far in as the pointer is moved to the side.
//
// With the pointer on a link to an issue in Jira, a card shows what more is known of the issue (see ../card.ts).
import {computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, useTemplateRef, watch} from 'vue';
import * as Y from 'yjs';
import {isListed, issueOf, pullOf, subtasksOf, type Kind, type Part} from '../../lib/goals.ts';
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
  isCaret,
  isMarked,
  joinNext,
  lengthOf,
  lift,
  link,
  linkAll,
  linkAt,
  linkBefore,
  mark,
  move,
  place,
  readPasted,
  setSubtask,
  shift,
  spaced,
  split,
  spots,
  styleAt,
  tick,
  tidy,
  typeText,
  under,
  type Edit,
  type Point,
  type Row,
  type Selected
} from '../../lib/items.ts';
import {anchorAt, held, hold, pointAt, readText, writeText, type Anchor, type Held} from '../../lib/lists.ts';
import {prKey} from '../../lib/status.ts';
import {cardOf} from '../card.ts';
import {jiraChip, toldOf, type Chip, type Known} from '../chips.ts';
import {OCTICONS, type OcticonName} from '../icons.ts';
import {PEER_COLORS, type Peer, type Presence} from '../live.ts';
import {readHtml} from '../pasted.ts';
import IssueCard from './IssueCard.vue';
import Octicon from './Octicon.vue';

const props = defineProps<{
  /** The rows, as the editors share them */
  text: Y.Text;
  /** Which list it is, for the other editors */
  list: string;
  /** What the rows are, for who can't see them */
  label: string;
  /** What GitHub and Jira said of what the rows link to */
  known: Known;
  /** The other editors, with where they are */
  peers: Peer[];
  /** What shows in place of the rows while nothing is written: what there is to write */
  hint?: string;
}>();
const emit = defineEmits<{
  /** Where the user is in the rows now, or where their pointer is over them */
  show: [presence: Presence];
  /** The caret isn't in the rows anymore */
  leave: [];
}>();

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
const ALT = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌥' : 'Alt+';
// How wide the checkbox of an item is, with the space after it: an item under another is that much further in
const BOX_PX = 24;
// The room between two rows
const GAP_PX = 6;
// How wide the handle of a row is, and how far it is pulled before the row is dragged
const GRIP_PX = 16;
const PULL_PX = 4;
// Dragging a row this near the top of the window (under the top bar and the tools) or its foot scrolls it
const EDGE_TOP_PX = 120;
const EDGE_FOOT_PX = 48;
// What is typed without a pause this long is undone at once
const TYPING_MS = 1000;
// Text without width, for the caret to be in after what is told of a link at the end of a row
const FILL = '\u200B';
// More than a list ever is. What is put in at once (pasted, dictated) doesn't make it longer: the room takes a
// change of up to 1 MB
const MOST_CHARS = 100000;
// The pointer is on a letter when it is this near where the caret would be there
const NEAR_PX = 8;
// The pointer is over no list
const AWAY: Presence = {over: undefined, at: undefined, x: undefined, y: undefined};
// How long the pointer is on a link to an issue before its card shows, and how long the card stays once the pointer
// left the link: the time it takes to the card, which stays under the pointer
const CARD_IN_MS = 400;
const CARD_OUT_MS = 200;
// How wide a card is, how far left of the pointer it starts (its text is under the pointer), how far it is from the
// line of its link, and how much room it is given under that line: with less left in the window, it shows over it
const CARD_PX = 340;
const CARD_LEAD_PX = 16;
const CARD_GAP_PX = 4;
const CARD_ROOM_PX = 240;
// How text shows: bold, or as code
type Marks = Pick<Part, 'bold' | 'code'>;

const page = useTemplateRef<HTMLElement>('page');
const address = useTemplateRef<HTMLInputElement>('address');
const panel = useTemplateRef<HTMLElement>('panel');
const panelTitle = useId();

// What makes the changes of this editor, among those of the text
const me = Symbol('editor');
let rows: Row[] = [];
// Counts the times the rows were drawn, for what shows along with them
const drawn = ref(0);
// What is selected, held to its text: it stays there while others write
let holding: Held | undefined;
// The row the caret is in
const at = ref(0);
let shown = false;
// While the letters of another script are composed, the page isn't touched; whether the others wrote meanwhile
let composing = false;
let stale = false;
let undo: Y.UndoManager;
// How what is typed next shows, when the user said so for the caret where it is (`at`): not as the text there does
let pending: {at: Point; as: Marks} | undefined;
// How the text at the caret shows, or all of what is selected: its buttons show that
const marks = ref<Marks>({});
// The link being set: its address, what it is set on, and whether that is a link already
const linking = ref<{url: string; held: Held; linked: boolean} | null>(null);
// The item whose subtasks are being chosen: where it starts, the issue it links to, and what the user chose of its
// subtasks, which isn't under the item until they save it
const choosing = ref<{from: Anchor; key: string; chosen: Record<string, boolean>} | null>(null);

// ---------- The page ----------

const isTold = (node: Node | null): node is HTMLElement => node instanceof HTMLElement && node.dataset.told !== undefined;
const clean = (text: string) => text.replaceAll(FILL, '');

const iconHtml = (icon: OcticonName, turning = false) =>
  `<svg class="octicon${turning ? ' spin' : ''}" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">${OCTICONS[icon]}</svg>`;

/** The state of what a link is to. While it is read again, its icon is one that turns: the row doesn't move for it. */
function chipElement({label, tone, icon}: Chip, reading: boolean): HTMLElement {
  const chip = document.createElement('span');
  chip.className = `chip ${tone}`;
  if (reading) chip.title = 'Reading it again…';
  chip.innerHTML = iconHtml(reading ? 'sync' : icon, reading);
  chip.append(` ${label}`);
  return chip;
}

/** In place of the state of what a link is to, while it is read for the first time. */
function waitElement(): HTMLElement {
  const wait = document.createElement('span');
  wait.className = 'goal-wait';
  wait.title = 'Reading what it is…';
  wait.innerHTML = iconHtml('sync', true);
  return wait;
}

/** The text of a part, as it shows: in what makes it bold, and code. */
function textNode({text, bold, code}: Part): Node {
  let node: Node = document.createTextNode(text);
  for (const tag of [code && 'code', bold && 'strong']) {
    if (!tag) continue;
    const element = document.createElement(tag);
    element.append(node);
    node = element;
  }
  return node;
}

/** Whether an address is of an issue that has a card to show. */
function hasCard(url: string | undefined): boolean {
  const key = issueOf(url);
  return !!key && props.known.issues.has(key);
}

/** What a link is to, to tell two links to the same apart from their addresses. */
function linkKey(url: string): string {
  const ref = pullOf(url);
  return ref ? prKey(ref) : url;
}

function rowElement(row: Row): HTMLElement {
  const {depth, done, kind, parts, subs} = row;
  const element = document.createElement('div');
  if (done !== undefined) element.dataset.done = String(done);
  if (kind) element.dataset.kind = kind;
  if (isListed(row)) element.style.setProperty('--depth', String(depth));
  // What doesn't show is on the row all the same, to read it back with what the browser typed
  if (subs) element.dataset.subs = subs;
  const linked = new Set(parts.flatMap(({url}) => (url ? [linkKey(url)] : [])));
  parts.forEach((part, index) => {
    if (!part.url) {
      element.append(textNode(part));
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = part.url;
    // What the link says of its address shows with the pointer on it, above the address: but on a link to an issue,
    // where its card shows. It is on the link to read back
    if (!hasCard(part.url)) anchor.title = part.title ? `${part.title}\n${part.url}` : part.url;
    if (part.title) anchor.dataset.title = part.title;
    anchor.append(textNode(part));
    element.append(anchor);
    const about = toldOf(props.known, part);
    if (!about) return;
    // Not text of the row: the caret goes past it
    const told = document.createElement('span');
    told.className = 'goal-told';
    told.contentEditable = 'false';
    told.dataset.told = '';
    if (about.title) {
      const title = document.createElement('span');
      title.className = 'muted';
      title.textContent = ` ${about.title}`;
      told.append(title);
    }
    told.append(about.chip ? chipElement(about.chip, about.reading) : waitElement());
    // The pull requests of an issue, but those that the row links to itself
    for (const pull of about.pulls || []) {
      if (linked.has(linkKey(pull.url))) continue;
      const chip = chipElement(pull, false);
      chip.dataset.href = pull.url;
      chip.title = pull.url;
      told.append(chip);
    }
    element.append(told);
    if (index === parts.length - 1) element.append(FILL);
  });
  // An empty row has a line to put the caret on
  if (!parts.length) element.append(document.createElement('br'));
  return element;
}

/** Shows rows, with something selected in them: scrolled to, when the user's own doing put it there. */
function draw(next: Row[], selected?: Selected, reveal = false) {
  rows = next;
  const wanted = rows.map(rowElement);
  for (const node of [...page.value!.childNodes]) if (!(node instanceof HTMLElement)) node.remove();
  // Only the rows that aren't as they were
  wanted.forEach((element, index) => {
    const there = page.value!.children[index];
    if (!there) page.value!.append(element);
    else if (there.outerHTML !== element.outerHTML) there.replaceWith(element);
  });
  while (page.value!.children.length > wanted.length) page.value!.lastElementChild!.remove();
  if (selected) select(selected, reveal);
  // How the text shows there may be another now, though the selection is the same
  if (selected && document.activeElement === page.value) follow(selected);
  settle();
}

/** What shows along with the rows. */
function settle() {
  page.value!.classList.toggle('blank', rows.length === 1 && !lengthOf(rows[0]));
  drawn.value++;
}

/** The texts of a row, without what is told of its links. */
function textsOf(element: Element): Text[] {
  const texts: Text[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    const told = text.parentElement!.closest('[data-told]');
    if (!told || !element.contains(told)) texts.push(text as Text);
  }
  return texts;
}

/** The rows as they are on the page, after the browser typed in them. */
function read(): Row[] {
  return [...page.value!.childNodes].flatMap((node): Row[] => {
    // Text that isn't in a row is a row of its own
    if (!(node instanceof HTMLElement)) return node.nodeValue ? [{depth: 0, parts: [{text: node.nodeValue}]}] : [];
    const parts: Part[] = [];
    /** What the text is in, within its row: a link, or what makes it bold or code. */
    const within = (text: Text, tags: string) => {
      const found = text.parentElement!.closest(tags);
      return found && found !== node && node.contains(found) ? found : undefined;
    };
    for (const text of textsOf(node)) {
      const anchor = within(text, 'a') as HTMLElement | undefined;
      const url = anchor && anchor.getAttribute('href');
      const title = url && anchor.dataset.title;
      const value = clean(text.nodeValue!);
      if (value) {
        parts.push({
          text: value,
          ...(url ? {url} : {}),
          ...(title ? {title} : {}),
          ...(within(text, 'strong, b') ? {bold: true} : {}),
          ...(within(text, 'code') ? {code: true} : {})
        });
      }
    }
    const {done, kind, subs} = node.dataset;
    const depth = Number(node.style.getPropertyValue('--depth')) || 0;
    if (done !== undefined) return [{depth, done: done === 'true', parts, ...(subs ? {subs} : {})}];
    return [kind ? {depth: kind === 'bullet' ? depth : 0, kind: kind as Kind, parts} : {depth: 0, parts}];
  });
}

/** Whether the page shows the rows as they are drawn: the browser leaves other things behind at times. */
const isDrawn = () => page.value!.innerHTML === rows.map((row) => rowElement(row).outerHTML).join('');

// ---------- What is selected ----------

/** The place in the rows of a place on the page. */
function pointOn(node: Node, offset: number): Point {
  const elements = [...page.value!.children];
  const row = elements.findIndex((element) => element.contains(node));
  // Between the rows: at the start of the one after, or at the end of the last
  if (row < 0) {
    const last = elements.length - 1;
    return offset > last ? {row: last, offset: lengthOf(rows[last])} : {row: offset, offset: 0};
  }
  const before = document.createRange();
  before.setStart(elements[row], 0);
  before.setEnd(node, offset);
  let count = 0;
  for (const text of textsOf(elements[row])) {
    if (text === node) return {row, offset: count + clean(text.nodeValue!.slice(0, offset)).length};
    // All of it comes before the place, or none
    if (before.comparePoint(text, text.length) > 0) break;
    count += clean(text.nodeValue!).length;
  }
  return {row, offset: count};
}

/** What is selected in the rows; undefined when the caret is elsewhere. */
function selection(): Selected | undefined {
  const selected = getSelection()!;
  if (!selected.rangeCount || !page.value!.contains(selected.anchorNode) || !page.value!.contains(selected.focusNode)) return undefined;
  const range = selected.getRangeAt(0);
  const [from, to] = [pointOn(range.startContainer, range.startOffset), pointOn(range.endContainer, range.endOffset)];
  // Three clicks select a row up to the start of the next one, which isn't meant
  if (to.row > from.row && !to.offset) return {from, to: {row: to.row - 1, offset: lengthOf(rows[to.row - 1])}};
  return {from, to};
}

/** Whether the browser has all that is selected in one row: there, it can type and delete by itself. */
function isInOneRow(): boolean {
  const range = getSelection()!.getRangeAt(0);
  return [...page.value!.children].some((element) => element.contains(range.startContainer) && element.contains(range.endContainer));
}

/** The place on the page of a place in the rows: after what is told of a link that ends there. */
function nodeAt({row, offset}: Point): [Node, number] {
  const element = page.value!.children[row];
  let left = offset;
  let last: Text | undefined;
  for (const text of textsOf(element)) {
    const value = text.nodeValue!;
    const length = clean(value).length;
    const anchor = text.parentElement!.closest('a');
    const told = left === length && anchor && element.contains(anchor) && isTold(anchor.nextSibling);
    if (left <= length && !told) return [text, value === FILL ? 1 : left];
    left -= length;
    last = text;
  }
  return last ? [last, last.nodeValue!.length] : [element, 0];
}

function select({from, to}: Selected, reveal = true) {
  page.value!.focus({preventScroll: true});
  getSelection()!.setBaseAndExtent(...nodeAt(from), ...nodeAt(to));
  if (reveal) page.value!.children[to.row].scrollIntoView({block: 'nearest'});
}

const endOf = (all: Row[]): Selected => {
  const end = {row: all.length - 1, offset: lengthOf(all[all.length - 1])};
  return {from: end, to: end};
};

/**
 * What is selected; or what was, when the caret is elsewhere: held to the text, as the browser loses what is selected
 * in a row that is drawn again; or else the end of the rows.
 */
const selectedOrEnd = (): Selected =>
  (document.activeElement === page.value && selection()) || (holding && held(props.text, rows, holding)) || endOf(rows);

/** What follows a place on the page, in its row; nothing at its end. */
function after(node: Node, offset: number): Node | null {
  if (node instanceof Text ? offset < node.length : node.childNodes[offset]) return node instanceof Text ? node : node.childNodes[offset];
  let last = node;
  while (last !== page.value && last.parentNode !== page.value && !last.nextSibling) last = last.parentNode!;
  return last === page.value || last.parentNode === page.value ? null : last.nextSibling;
}

/** Whether a place in the rows is at the end of a link that something is told of. */
function isAfterTold({row, offset}: Point): boolean {
  let end = 0;
  return rows[row].parts.some((part) => (end += part.text.length) === offset && !!part.url && !!toldOf(props.known, part));
}

/** Where the character before a place starts: all of it, when it is made of several. */
function before({row, offset}: Point): Point {
  const text = rows[row].parts.map((part) => part.text).join('').slice(0, offset);
  const [last] = [...new Intl.Segmenter().segment(text)].slice(-1);
  return {row, offset: last ? last.index : 0};
}

/**
 * Tells the buttons how what is selected shows: the text at the caret, or all of what is selected. With the caret
 * elsewhere than where a style was chosen, what is typed shows as the text there.
 */
function follow(selected: Selected) {
  if (pending && !(isCaret(selected) && selected.from.row === pending.at.row && selected.from.offset === pending.at.offset)) pending = undefined;
  if (isCaret(selected)) marks.value = pending ? pending.as : styleAt(rows, selected.from);
  else marks.value = {...(isMarked(rows, selected, 'bold') ? {bold: true} : {}), ...(isMarked(rows, selected, 'code') ? {code: true} : {})};
}

/** Follows what is selected: holds it to the text, and tells the other editors. */
function onSelectionChange() {
  const selected = selection();
  if (!selected || document.activeElement !== page.value) return leave();
  if (composing) return;
  follow(selected);
  // The caret isn't between a link and what is told of it: what is typed there comes after both
  const {anchorNode, anchorOffset} = getSelection()!;
  if (isCaret(selected) && isTold(after(anchorNode!, anchorOffset))) return select(selected);
  holding = hold(props.text, rows, selected);
  at.value = selected.to.row;
  shown = true;
  emit('show', {list: props.list, held: holding});
}

function leave() {
  if (shown) emit('leave');
  shown = false;
}

// ---------- Changes ----------

/** Puts rows into the text: what differs from what it says. */
function write(next: Row[]) {
  rows = next;
  props.text.doc!.transact(() => writeText(props.text, next), me);
}

/**
 * Makes a change of the rows that the browser has no part in: one to undo by itself, back to what was selected
 * before it. What is selected after comes into view, unless the change was made elsewhere (`reveal`).
 */
function change({rows: next, selected}: {rows: Row[]; selected?: Selected}, before = selection(), reveal = true) {
  if (before) holding = hold(props.text, rows, before);
  undo.stopCapturing();
  write(next);
  undo.stopCapturing();
  draw(next, selected, reveal);
  if (selected) holding = hold(props.text, rows, selected);
}

const sizeOf = (all: Row[]): number => all.reduce((sum, {parts}) => sum + 1 + parts.reduce((length, {text, url, title}) => length + text.length + (url || '').length + (title || '').length, 0), 0);

/** The rows with others in place of what is selected; as they are, when that would be too much for a list. */
function replaced(selected: Selected, added: Row[]): Edit {
  const cleared = cut(rows, selected);
  if (sizeOf(cleared.rows) + sizeOf(added) > MOST_CHARS) return {rows, selected};
  return added.length ? insert(cleared.rows, cleared.selected.from, added) : cleared;
}

/** What another editor changed, or what was undone: the rows as the text says them now. */
function onText(_event: Y.YTextEvent, transaction: Y.Transaction) {
  if (transaction.origin === me) return;
  if (composing) {
    stale = true;
    return;
  }
  const next = readText(props.text);
  draw(next, document.activeElement === page.value && holding ? held(props.text, next, holding) : undefined);
}

onMounted(() => {
  // What this editor changed is its own to undo, not what the others did
  undo = new Y.UndoManager(props.text, {trackedOrigins: new Set([me]), captureTimeout: TYPING_MS});
  // Back to what was selected before the change
  undo.on('stack-item-added', ({stackItem}) => stackItem.meta.set('held', holding));
  undo.on('stack-item-popped', ({stackItem}) => {
    const selected = stackItem.meta.get('held') && held(props.text, rows, stackItem.meta.get('held'));
    if (selected) select(selected);
  });
  props.text.observe(onText);
  document.addEventListener('selectionchange', onSelectionChange);
  draw(readText(props.text));
  resized.observe(page.value!);
});
onBeforeUnmount(() => {
  props.text.unobserve(onText);
  undo.destroy();
  document.removeEventListener('selectionchange', onSelectionChange);
  resized.disconnect();
  release();
  hideCard();
  leave();
  emit('show', AWAY);
});

// What is told of the links changed
watch(
  () => props.known,
  () => {
    if (composing) stale = true;
    else draw(rows, document.activeElement === page.value && holding ? held(props.text, rows, holding) : undefined);
  }
);

// ---------- Typing ----------

/**
 * What a character makes that was just typed before a place, as in Markdown: a space after what starts an item, a
 * bullet or a heading, or after an address (see spaced); and the "*" or "`" that ends what is bold or code (see
 * closed), after which the text goes on as it was before. Undefined when it makes nothing.
 */
function made(typed: Row[], at: Point, character: string | null): Edit | undefined {
  if (character === ' ') return spaced(typed, at);
  if (character !== '*' && character !== '`') return undefined;
  const before = styleAt(typed, at);
  const found = closed(typed, at);
  if (found) pending = {at: found.selected.from, as: before};
  return found;
}

function onBeforeInput(event: InputEvent) {
  const selected = selection();
  // What is being composed (the letters of another script) can't be kept from the page
  if (!selected || event.isComposing || event.inputType === 'insertCompositionText') return;
  holding = hold(props.text, rows, selected);
  const {from} = selected;
  const type = event.inputType;
  const inRow = isInOneRow();
  let next: Edit | undefined;
  if (type === 'insertParagraph' || type === 'insertLineBreak') {
    const cleared = cut(rows, selected);
    const linked = linkBefore(cleared.rows, cleared.selected.from) || cleared;
    next = split(linked.rows, linked.selected.from);
  } else if (type === 'insertText' || type === 'insertReplacementText') {
    const text = event.data ?? (event.dataTransfer ? event.dataTransfer.getData('text/plain') : '');
    // Lines at once (dictated, or put in by another program) are as if they were pasted
    if (/[\r\n]/.test(text)) next = replaced(selected, readPasted(text));
    // In a row, the browser types: but not where text that shows otherwise starts or ends (a link, bold, code),
    // which it would take the text into; nor when the user said how the text is to show
    else if (inRow && !pending && !(isCaret(selected) && atSeam(rows, from))) return;
    else {
      // In place of what is selected, it shows as that starts
      const as = pending ? pending.as : styleAt(rows, isCaret(selected) ? from : {row: from.row, offset: Math.min(from.offset + 1, lengthOf(rows[from.row]))});
      pending = undefined;
      next = typeText(rows, selected, text, as);
      next = made(next.rows, next.selected.from, text) || next;
    }
  } else if (type === 'formatBold') {
    style('bold');
  } else if (type.startsWith('delete')) {
    const back = type.endsWith('Backward');
    const atEdge = back ? !from.offset : from.offset === lengthOf(rows[from.row]);
    // In a row, the browser deletes: but not over its start or its end, nor what is told of a link
    if (isCaret(selected) ? !atEdge && !(back && isAfterTold(from)) : inRow) return;
    if (!isCaret(selected)) next = cut(rows, selected);
    else if (!atEdge) next = cut(rows, {from: before(from), to: from});
    else if (back) next = lift(rows, from.row);
    else next = joinNext(rows, from.row);
  } else if (type === 'historyUndo') {
    undo.undo();
  } else if (type === 'historyRedo') {
    undo.redo();
  }
  // Anything else (italics, a drop) isn't for these rows
  event.preventDefault();
  if (next) change(next);
}

function onInput(event: Event) {
  const {data, inputType, isComposing} = event as InputEvent;
  if (isComposing || composing) return;
  const next = tidy(read());
  write(next);
  const selected = selection();
  const more = inputType === 'insertText' && selected ? made(next, selected.from, data) : undefined;
  if (more) change(more);
  else if (isDrawn()) settle();
  else draw(next, selected, true);
}

function onCompositionStart() {
  composing = true;
  stale = false;
}

function onCompositionEnd(event: CompositionEvent) {
  composing = false;
  if (!stale) {
    const next = tidy(read());
    write(next);
    if (isDrawn()) settle();
    else draw(next, selection(), true);
    return;
  }
  // The others wrote meanwhile: what was composed goes into the rows as they are now, where it was started
  stale = false;
  const next = readText(props.text);
  const selected = (holding && held(props.text, next, holding)) || endOf(next);
  draw(next);
  change(event.data ? typeText(next, selected, event.data) : {rows: next, selected}, selected);
}

function onKeyDown(event: KeyboardEvent) {
  const selected = selection();
  if (event.isComposing || !selected) return;
  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  if (key === 'tab' && !mod && !event.altKey) {
    // A remark has nowhere to move, nor has a heading: Tab leaves the rows from it
    if (!rows.slice(selected.from.row, selected.to.row + 1).some(isListed)) return;
    change(shift(rows, selected, event.shiftKey ? -1 : 1));
  } else if (event.altKey && event.shiftKey && !mod && (key === 'arrowup' || key === 'arrowdown')) {
    change(move(rows, selected, key === 'arrowup' ? -1 : 1));
  } else if (key === 'arrowleft' && !mod && !event.altKey && !event.shiftKey && isCaret(selected) && isAfterTold(selected.from)) {
    // Past what is told of the link, into the link
    select({from: before(selected.from), to: before(selected.from)});
  } else if (mod && key === 'z') {
    if (event.shiftKey) undo.redo();
    else undo.undo();
  } else if (event.ctrlKey && key === 'y') {
    undo.redo();
  } else if (mod && key === 'k') {
    void openLink();
  } else if (mod && !event.altKey && !event.shiftKey && (key === 'b' || key === 'e')) {
    style(key === 'b' ? 'bold' : 'code');
  } else if (mod && key === 'enter') {
    change({rows: tick(rows, selected.to.row), selected});
  } else {
    return;
  }
  event.preventDefault();
}

/** A click on the checkbox of an item ticks it. */
function onMouseDown(event: MouseEvent) {
  hideCard();
  const elements = [...page.value!.children];
  const row = elements.findIndex((element) => element.contains(event.target as Node));
  if (row < 0 || rows[row].done === undefined || event.clientX - elements[row].getBoundingClientRect().left >= BOX_PX) return;
  event.preventDefault();
  undo.stopCapturing();
  write(tick(rows, row));
  undo.stopCapturing();
  draw(rows, document.activeElement === page.value ? selection() : undefined);
}

/**
 * A click on a link opens it: with Alt, or after selecting in it, the caret is put there instead. One on a pull
 * request of an issue opens that.
 */
function onClick(event: MouseEvent) {
  const target = event.target as Element;
  const pull = target.closest<HTMLElement>('[data-href]');
  if (pull && page.value!.contains(pull)) {
    event.preventDefault();
    window.open(pull.dataset.href, '_blank', 'noopener');
    return;
  }
  const told = target.closest('[data-told]');
  const anchor = told ? told.previousElementSibling : target.closest('a');
  if (!(anchor instanceof HTMLAnchorElement) || !page.value!.contains(anchor)) return;
  event.preventDefault();
  const selected = selection();
  if (event.altKey || (selected && !isCaret(selected))) return;
  window.open(anchor.href, '_blank', 'noopener');
}

// ---------- Copying ----------

function onCopy(event: ClipboardEvent) {
  const selected = selection();
  if (!selected || isCaret(selected) || !event.clipboardData) return;
  event.preventDefault();
  event.clipboardData.setData('text/plain', copied(rows, selected));
  if (event.type === 'cut') change(cut(rows, selected));
}

function onPaste(event: ClipboardEvent) {
  event.preventDefault();
  const selected = selection();
  if (!selected || !event.clipboardData) return;
  // A page with lists or links, or else text, which may be written as rows are as text
  const added = readHtml(event.clipboardData.getData('text/html')) || readPasted(event.clipboardData.getData('text/plain'));
  if (added.length) change(replaced(selected, added));
}

/** The addresses that were typed last are links when the user leaves. */
function onBlur() {
  leave();
  // ... but not for the address of a link, which is set on what is selected as it is
  const linked = !linking.value && linkAll(rows);
  if (!linked) return;
  undo.stopCapturing();
  write(linked);
  draw(linked);
}

// ---------- Buttons ----------

const act = (make: (rows: Row[], selected: Selected) => Edit) => change(make(rows, selectedOrEnd()));

/** Makes what is selected bold or code, or not anymore. For the caret alone: what is typed next, where it is. */
function style(as: 'bold' | 'code') {
  const selected = selectedOrEnd();
  if (!isCaret(selected)) return change(mark(rows, selected, as));
  const {[as]: on, ...rest} = pending ? pending.as : styleAt(rows, selected.from);
  pending = {at: selected.from, as: on ? rest : {...rest, [as]: true}};
  marks.value = pending.as;
}

/** Brings a row into view: the view that shows the rows tells which, like a heading it lists. */
function reveal(row: number) {
  const element = page.value!.children[row];
  if (element) element.scrollIntoView({block: 'start', behavior: 'smooth'});
}
defineExpose({reveal});

/** Asks for the address of a link, for what is selected. */
async function openLink() {
  const selected = selectedOrEnd();
  const found = isCaret(selected) ? linkAt(rows, selected.from) : undefined;
  linking.value = {url: found ? found.url : '', held: hold(props.text, rows, selected), linked: !!found};
  await nextTick();
  address.value!.focus();
  address.value!.select();
}

/** What a link is set on, as the rows are now. */
const linked = () => held(props.text, rows, linking.value!.held) || endOf(rows);

/** Back to the rows, as they were. */
function leaveLink() {
  const selected = linked();
  linking.value = null;
  select(selected);
}

/** Links what was selected to an address, or to none anymore. */
function setLink(url?: string) {
  const selected = linked();
  linking.value = null;
  change(link(rows, selected, url), selected);
}

function setTypedLink() {
  const typed = linking.value!.url.trim();
  // "github.com/…" is an address too
  const url = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
  if (/^\S+$/.test(typed) && URL.canParse(url)) setLink(url);
}

// ---------- Subtasks ----------

/** The issue in Jira that the row of the caret links to, if it has subtasks. */
const parent = computed(() => {
  void drawn.value;
  const row = rows[at.value];
  if (!row || row.done === undefined) return undefined;
  return row.parts.map(({url}) => issueOf(url) || '').find((key) => subtasksOf(props.known.issues, key).length);
});

/** The row whose subtasks are being chosen. */
const chosenRow = (): number | undefined => (pointAt(props.text, rows, choosing.value!.from) || {row: undefined}).row;

/** The subtasks to choose from, each with whether it is under the item (`under`), and whether it is chosen to be. */
const subtasks = computed(() => {
  void drawn.value;
  if (!choosing.value) return [];
  const row = chosenRow();
  const {key, chosen} = choosing.value;
  return subtasksOf(props.known.issues, key).map((issue) => {
    const under = row !== undefined && hasSubtask(rows, row, issue.key);
    return {...issue, chip: jiraChip(issue), under, on: chosen[issue.key] ?? under};
  });
});

/** Whether the user chose subtasks that aren't under the item, or the other way, and didn't save it. */
const unsaved = computed(() => subtasks.value.some(({on, under}) => on !== under));

/** Offers the subtasks of the item of the caret, which goes to them. */
async function openSubtasks() {
  if (!parent.value) return;
  choosing.value = {from: anchorAt(props.text, rows, {row: at.value, offset: 0}), key: parent.value, chosen: {}};
  await nextTick();
  panel.value!.querySelector('input')!.focus({preventScroll: true});
}

function chooseSubtask(key: string, on: boolean) {
  choosing.value!.chosen[key] = on;
}

/** Leaves the subtasks as they are under the item: back to the rows, where the caret was. */
function closeSubtasks() {
  choosing.value = null;
  select(selectedOrEnd());
}

/** Puts under the item the subtasks that were chosen, and takes away the others, at once: one change to undo. */
function saveSubtasks() {
  const row = chosenRow();
  const changed = subtasks.value.filter(({on, under}) => on !== under);
  if (row !== undefined && changed.length) {
    undo.stopCapturing();
    write(changed.reduce((next, {key, on}) => setSubtask(next, row, key, on).rows, rows));
    undo.stopCapturing();
    draw(rows);
  }
  closeSubtasks();
}

/** Whether the user leaves the subtasks without saving: they are asked, when they chose something that would be lost. */
const leaves = (): boolean => !unsaved.value || window.confirm('You have unsaved changes to the subtasks. Discard them?');

/**
 * The focus went elsewhere on the page, without saving or cancelling: the subtasks close, unless that loses what was
 * chosen and the user stays. Not when they left the window, where the subtasks wait for them.
 */
function onSubtasksLeft(event: FocusEvent) {
  if ((event.currentTarget as Element).contains(event.relatedTarget as Node | null) || !document.hasFocus()) return;
  if (!unsaved.value) {
    choosing.value = null;
    return;
  }
  // Asked once the focus is where it went: it comes back when the user stays
  setTimeout(() => {
    if (!panel.value || panel.value.contains(document.activeElement)) return;
    if (leaves()) choosing.value = null;
    else panel.value.focus({preventScroll: true});
  });
}

/**
 * A press or a click elsewhere on the page, while what was chosen of the subtasks isn't saved: it does nothing there,
 * and the click asks whether to discard what was chosen. The focus stays in the subtasks, for the user who stays.
 */
function onElsewhere(event: MouseEvent) {
  if (panel.value!.contains(event.target as Node)) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.type === 'click' && leaves()) choosing.value = null;
}

/** The page is reloaded or closed, while what was chosen isn't saved: the browser asks first, in its own words. */
const onPageLeft = (event: BeforeUnloadEvent) => event.preventDefault();

watch(unsaved, (on, _before, onCleanup) => {
  if (!on) return;
  document.addEventListener('mousedown', onElsewhere, true);
  document.addEventListener('click', onElsewhere, true);
  window.addEventListener('beforeunload', onPageLeft);
  onCleanup(() => {
    document.removeEventListener('mousedown', onElsewhere, true);
    document.removeEventListener('click', onElsewhere, true);
    window.removeEventListener('beforeunload', onPageLeft);
  });
});

// ---------- Dragging a row ----------

// The row that the pointer is over: its handle shows
const hovered = ref<number>();
// The row being dragged: where it starts in the text, where the pointer took it and where it is now, and whether it
// was pulled far enough to move
const dragging = shallowRef<{from: Anchor; startX: number; startY: number; x: number; y: number; pulled: boolean}>();

/** The row at a height of the window: the nearest. */
function rowAtY(y: number): number {
  const elements = [...page.value!.children];
  const found = elements.findIndex((element) => y < element.getBoundingClientRect().bottom + GAP_PX / 2);
  return found < 0 ? elements.length - 1 : found;
}

/** The row being dragged, as the rows are now: others may write meanwhile. */
const dragged = computed(() => {
  void drawn.value;
  return dragging.value && (pointAt(props.text, rows, dragging.value.from) || {row: undefined}).row;
});

/**
 * Where the handle shows: left of its row, as tall as it. With what it takes, which shows with the pointer on it: the
 * row and what is under it. A list of one row has nothing to move.
 */
const grip = computed(() => {
  void drawn.value;
  const row = dragging.value ? dragged.value : hovered.value;
  const element = row === undefined || rows.length < 2 ? undefined : page.value!.children[row];
  if (!element) return undefined;
  const base = page.value!.getBoundingClientRect();
  const {left, top, height} = element.getBoundingClientRect();
  const {bottom} = page.value!.children[under(rows, row!) - 1].getBoundingClientRect();
  return {
    at: {left: `${left - base.left - GRIP_PX}px`, top: `${top - base.top}px`, height: `${height}px`},
    takes: {width: `${base.right - left + GRIP_PX}px`, height: `${bottom - top}px`}
  };
});

function onHover(event: PointerEvent) {
  if (dragging.value) return;
  // Not while the pointer selects text
  hovered.value = event.buttons ? undefined : rowAtY(event.clientY);
}

/**
 * Where the row being dragged goes: to the place between two rows that the pointer is nearest to, as far in as the
 * pointer went to the side since it took the row, and as that place allows. With what shows of it on the page.
 */
const target = computed(() => {
  void drawn.value;
  const drag = dragging.value;
  const at = dragged.value;
  if (!drag || !drag.pulled || at === undefined) return undefined;
  const end = under(rows, at);
  const base = page.value!.getBoundingClientRect();
  const rects = [...page.value!.children].map((element) => element.getBoundingClientRect());
  /** The height of the place before a row; after the last, of the one after it. */
  const yOf = (to: number) => (to < rects.length ? rects[to].top - GAP_PX / 2 : rects[rects.length - 1].bottom + GAP_PX / 2);
  /** How far the pointer is from a place: from where the row is, when it is over what is dragged. */
  const far = ({to}: {to: number}) => (to === at ? Math.max(0, yOf(at) - drag.y, drag.y - yOf(end)) : Math.abs(drag.y - yOf(to)));
  const {to, min, max} = spots(rows, at).reduce((nearest, spot) => (far(spot) < far(nearest) ? spot : nearest));
  const depth = Math.min(max, Math.max(min, rows[at].depth + Math.round((drag.x - drag.startX) / BOX_PX)));
  const text = rows[at].parts.map((part) => part.text).join('');
  return {
    at,
    to,
    depth,
    // Nothing to do where it is, as far in as it is
    moves: to !== at || depth !== rows[at].depth,
    line: {left: `${depth * BOX_PX}px`, top: `${yOf(to) - base.top - 1}px`},
    from: {top: `${rects[at].top - base.top}px`, height: `${rects[end - 1].bottom - rects[at].top}px`},
    ghost: {left: `${drag.x + 14}px`, top: `${drag.y + 12}px`},
    text,
    more: end - at - 1
  };
});

/** While a row is dragged near the top of the window or its foot, what is beyond comes into view. */
function scroll() {
  const drag = dragging.value;
  if (!drag) return;
  const past = Math.min(0, drag.y - EDGE_TOP_PX) + Math.max(0, drag.y - (innerHeight - EDGE_FOOT_PX));
  if (past && drag.pulled) scrollBy(0, Math.sign(past) * Math.min(24, Math.ceil(Math.abs(past) / 3)));
  requestAnimationFrame(scroll);
}

/** The rows went by under the pointer: it is over another place. */
const onScroll = () => (dragging.value = dragging.value && {...dragging.value});

function onDragKey(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  event.stopPropagation();
  release();
}

/** Takes a row by its handle. */
function onGrab(event: PointerEvent) {
  if (event.button || hovered.value === undefined || dragging.value) return;
  hideCard();
  (event.currentTarget as Element).setPointerCapture(event.pointerId);
  const {clientX: x, clientY: y} = event;
  dragging.value = {from: anchorAt(props.text, rows, {row: hovered.value, offset: 0}), startX: x, startY: y, x, y, pulled: false};
  addEventListener('scroll', onScroll);
  addEventListener('keydown', onDragKey, true);
  requestAnimationFrame(scroll);
}

function onDrag(event: PointerEvent) {
  const drag = dragging.value;
  if (!drag) return;
  const pulled = drag.pulled || Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= PULL_PX;
  dragging.value = {...drag, x: event.clientX, y: event.clientY, pulled};
}

/** Lets go of the row, where it was. */
function release() {
  dragging.value = undefined;
  hovered.value = undefined;
  removeEventListener('scroll', onScroll);
  removeEventListener('keydown', onDragKey, true);
}

/** Puts the row where the line shows. What was selected stays so. */
function onDrop() {
  const found = target.value;
  release();
  if (!found || !found.moves) return;
  const before = document.activeElement === page.value ? selection() : undefined;
  change(place(rows, found.at, found.to, found.depth, before), before, false);
}

// ---------- The card of an issue ----------

/** A link to an issue: where its row starts in the text, and the issue it is to. */
interface IssueLink {
  from: Anchor;
  key: string;
}

/**
 * The link whose card shows, with where the pointer was on it when the card came: how far from the left of the rows,
 * and from the top of its row. The card comes there, and stays there.
 */
interface Carded extends IssueLink {
  x: number;
  y: number;
}

// The link whose card shows, and the one whose card shows next: once the pointer was on it for long enough, or none
// once it left for long enough
const carded = shallowRef<Carded>();
let wanted: IssueLink | undefined;
let cardTimer: ReturnType<typeof setTimeout> | undefined;
// Where the pointer is over the rows, in the window
let pointer = {x: 0, y: 0};

/** The row of a link, as the rows are now: others may write meanwhile. */
const cardedRow = (link: IssueLink): number | undefined => (pointAt(props.text, rows, link.from) || {row: undefined}).row;

const isSameLink = (one: IssueLink, other: IssueLink): boolean => one.key === other.key && cardedRow(one) === cardedRow(other);

/** Shows the card of a link after a while, where the pointer is then, or none: unless that is what shows next as it is. */
function showCard(next: IssueLink | undefined, wait: number) {
  if (next && wanted ? isSameLink(next, wanted) : next === wanted) return;
  wanted = next;
  clearTimeout(cardTimer);
  cardTimer = setTimeout(() => {
    // The card of the same link stays where it came
    if (next && carded.value && isSameLink(next, carded.value)) return;
    const row = next && cardedRow(next);
    const element = row === undefined ? undefined : page.value!.children[row];
    carded.value = element && {...next!, x: pointer.x - page.value!.getBoundingClientRect().left, y: pointer.y - element.getBoundingClientRect().top};
  }, wait);
}

/** No card at once: the user does something else. */
function hideCard() {
  wanted = undefined;
  clearTimeout(cardTimer);
  carded.value = undefined;
}

/**
 * The link to an issue that something in the rows is of, when the issue has a card: the link itself, or what is told
 * of it there. Not its pull requests, which say what they are themselves.
 */
function issueLinkAt(target: Element): IssueLink | undefined {
  if (target.closest('[data-href]')) return undefined;
  const told = target.closest('[data-told]');
  const anchor = told ? told.previousElementSibling : target.closest('a');
  if (!(anchor instanceof HTMLAnchorElement) || !page.value!.contains(anchor)) return undefined;
  const url = anchor.getAttribute('href') || undefined;
  const row = [...page.value!.children].findIndex((element) => element.contains(anchor));
  return hasCard(url) ? {from: anchorAt(props.text, rows, {row, offset: 0}), key: issueOf(url)!} : undefined;
}

/**
 * The pointer came onto something in the rows: the card of the link to an issue there shows after a while, and no
 * other. Not while the pointer selects text, or drags a row.
 */
function onOver(event: PointerEvent) {
  pointer = {x: event.clientX, y: event.clientY};
  const link = event.buttons || dragging.value ? undefined : issueLinkAt(event.target as Element);
  showCard(link, link ? CARD_IN_MS : CARD_OUT_MS);
}

function onPointerLeave() {
  emit('show', AWAY);
  showCard(undefined, CARD_OUT_MS);
}

/**
 * The card that shows, and where: from where the pointer was when it came, under the piece of the link that it was
 * on (a long link is on several lines, and what is told of it may be on the next); or over that piece, when the
 * window has no room left under it, and has some over it.
 */
const card = computed(() => {
  void drawn.value;
  const link = carded.value;
  const told = link && cardOf(props.known, link.key);
  const row = told ? cardedRow(link!) : undefined;
  const element = row === undefined ? undefined : page.value!.children[row];
  // The row may link to the issue more than once
  const anchors = element ? [...element.querySelectorAll('a')].filter((each) => issueOf(each.getAttribute('href') || undefined) === link!.key) : [];
  const pieces = anchors.flatMap((anchor) => [anchor, ...(isTold(anchor.nextSibling) ? anchor.nextSibling.children : [])]).flatMap((each) => [...each.getClientRects()]);
  if (!link || !told || !pieces.length) return undefined;
  const base = page.value!.getBoundingClientRect();
  const [x, y] = [base.left + link.x, element!.getBoundingClientRect().top + link.y];
  /** How far the pointer was from a piece. */
  const far = ({left, right, top, bottom}: DOMRect) => Math.hypot(Math.max(left - x, x - right, 0), Math.max(top - y, y - bottom, 0));
  const piece = pieces.reduce((nearest, each) => (far(each) < far(nearest) ? each : nearest));
  const over = piece.bottom + CARD_ROOM_PX > innerHeight && piece.top - CARD_ROOM_PX > EDGE_TOP_PX;
  const at = {left: `${Math.max(0, Math.min(link.x - CARD_LEAD_PX, base.width - CARD_PX))}px`, width: `${CARD_PX}px`};
  return {told, at: over ? {...at, bottom: `${base.bottom - piece.top + CARD_GAP_PX}px`} : {...at, top: `${piece.bottom - base.top + CARD_GAP_PX}px`}};
});

/**
 * A key takes the card away: Escape, or what the user types in the rows. Not a key that only goes with a click, as
 * to open a link of the card in another tab; nor one typed elsewhere, as to copy what is selected in the card.
 */
function onCardKey(event: KeyboardEvent) {
  const typed = page.value!.contains(event.target as Node) && !['Meta', 'Control', 'Alt', 'Shift'].includes(event.key);
  if (event.key === 'Escape' || typed) hideCard();
}

watch(carded, (shown, _before, onCleanup) => {
  if (!shown) return;
  document.addEventListener('keydown', onCardKey, true);
  onCleanup(() => document.removeEventListener('keydown', onCardKey, true));
});

// ---------- The other editors ----------

/** What shows of another editor over the rows: what they selected, their caret, or their pointer. */
interface Shape {
  key: string;
  kind: 'selected' | 'caret' | 'pointer';
  left: number;
  top: number;
  width: number;
  height: number;
  color: string;
  login: string;
}

const shapes = ref<Shape[]>([]);
const resized = new ResizeObserver(() => drawn.value++);

/** Where the caret would show at a place in the rows, on the screen. */
function caretAt(point: Point): {left: number; top: number; height: number} {
  const [node, offset] = nodeAt(point);
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const [rect] = range.getClientRects();
  if (rect) return rect;
  // An empty row: where its text would start
  const element = page.value!.children[point.row];
  const {left, top} = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  return {left: left + parseFloat(style.paddingLeft), top, height: parseFloat(style.lineHeight) || 21};
}

watch(
  [() => props.peers, drawn],
  () => {
    if (!page.value) return;
    const base = page.value.getBoundingClientRect();
    const all: Shape[] = [];
    for (const {id, slot, login, presence} of props.peers) {
      const color = PEER_COLORS[slot % PEER_COLORS.length];
      const selected = presence.list === props.list && presence.held ? held(props.text, rows, presence.held) : undefined;
      if (selected) {
        if (!isCaret(selected)) {
          const range = document.createRange();
          range.setStart(...nodeAt(selected.from));
          range.setEnd(...nodeAt(selected.to));
          [...range.getClientRects()].forEach(({left, top, width, height}, index) => {
            if (width) all.push({key: `${id}-selected-${index}`, kind: 'selected', left: left - base.left, top: top - base.top, width, height, color, login});
          });
        }
        const {left, top, height} = caretAt(selected.to);
        all.push({key: `${id}-caret`, kind: 'caret', left: left - base.left, top: top - base.top, width: 2, height, color, login});
      }
      const near = presence.over === props.list ? pointAt(props.text, rows, presence.at) : undefined;
      if (near) {
        const {left, top} = caretAt(near);
        // In the list, and not under the row: it may be less wide here, and the row have fewer lines
        const {bottom} = page.value.children[near.row].getBoundingClientRect();
        const [x, y] = [Math.min(left + (presence.x || 0), base.right), Math.min(top + (presence.y || 0), bottom)];
        all.push({key: `${id}-pointer`, kind: 'pointer', left: x - base.left, top: y - base.top, width: 0, height: 0, color, login});
      }
    }
    shapes.value = all;
  },
  {flush: 'post'}
);

/**
 * Tells the others where the pointer is: how far from a place of the text, which is where it shows for them. That
 * place is the letter under the pointer, which may be elsewhere on their screen; or the start of the row, when the
 * pointer is on no letter (next to the text, or on what is told of a link, which the others may not see).
 */
function onPointerMove(event: PointerEvent) {
  const {clientX: x, clientY: y} = event;
  // Also for the card of an issue, which comes where the pointer is
  pointer = {x, y};
  if (!props.peers.length) return;
  const range = document.caretRangeFromPoint(x, y);
  let point = range && page.value!.contains(range.startContainer) ? pointOn(range.startContainer, range.startOffset) : undefined;
  let spot = point && caretAt(point);
  if (!spot || Math.abs(x - spot.left) > NEAR_PX || y < spot.top || y > spot.top + spot.height) {
    point = {row: rowAtY(y), offset: 0};
    spot = caretAt(point);
  }
  emit('show', {over: props.list, at: anchorAt(props.text, rows, point!), x: Math.round(x - spot.left), y: Math.round(y - spot.top)});
}
</script>

<template>
  <div class="goal-editor">
    <div class="goal-editor-bar" role="toolbar" :aria-label="`Tools for ${label}`">
      <template v-if="linking">
        <input
          ref="address"
          v-model="linking.url"
          type="text"
          inputmode="url"
          spellcheck="false"
          aria-label="Address of the link"
          placeholder="https://github.com/owner/name/pull/1"
          @keydown.enter.prevent="setTypedLink"
          @keydown.esc.prevent="leaveLink"
        />
        <button type="button" class="btn btn-sm" @click="setTypedLink">Set the link</button>
        <button v-if="linking.linked" type="button" class="btn btn-sm" @click="setLink()">Remove the link</button>
        <button type="button" class="btn btn-sm" @click="leaveLink">Cancel</button>
      </template>
      <template v-else>
        <!-- The caret stays in the rows -->
        <button type="button" class="btn btn-sm" title="Gives the line a checkbox, or takes it away" @mousedown.prevent @click="act(box)">Checkbox</button>
        <button type="button" class="btn btn-sm" title="Makes the line a bullet of the list, or not anymore" @mousedown.prevent @click="act(bullet)">Bullet</button>
        <button type="button" class="btn btn-sm" title="Makes the line a heading: a smaller one each time, then none" @mousedown.prevent @click="act(head)">Heading</button>
        <button type="button" class="btn btn-sm" title="Moves the item out (Shift+Tab)" @mousedown.prevent @click="act((all, selected) => shift(all, selected, -1))">
          Move out
        </button>
        <button type="button" class="btn btn-sm" title="Puts the item under the one above (Tab)" @mousedown.prevent @click="act((all, selected) => shift(all, selected, 1))">
          Move in
        </button>
        <button type="button" class="btn btn-sm" :title="`Moves the line up, with what is under it (${ALT}Shift+↑)`" @mousedown.prevent @click="act((all, selected) => move(all, selected, -1))">
          Move up
        </button>
        <button type="button" class="btn btn-sm" :title="`Moves the line down, with what is under it (${ALT}Shift+↓)`" @mousedown.prevent @click="act((all, selected) => move(all, selected, 1))">
          Move down
        </button>
        <button type="button" class="btn btn-sm goal-bold" :aria-pressed="!!marks.bold" :title="`Makes what is selected bold (${MOD}B)`" @mousedown.prevent @click="style('bold')">
          Bold
        </button>
        <button type="button" class="btn btn-sm goal-code" :aria-pressed="!!marks.code" :title="`Shows what is selected as code (${MOD}E)`" @mousedown.prevent @click="style('code')">
          Code
        </button>
        <button type="button" class="btn btn-sm" :title="`Links what is selected to an address (${MOD}K)`" @mousedown.prevent @click="openLink">Link</button>
        <!-- It stays for the subtasks that are open, wherever the caret goes meanwhile -->
        <button
          v-if="parent || choosing"
          type="button"
          class="btn btn-sm"
          :aria-expanded="!!choosing"
          :title="`Chooses which subtasks of ${choosing ? choosing.key : parent} are under the item`"
          @mousedown.prevent
          @click="choosing ? closeSubtasks() : openSubtasks()"
        >
          Subtasks
        </button>
      </template>
      <!-- Its room takes the focus too, as what is in it: a click there doesn't leave it. The keys typed there are
           for it: none leads elsewhere ("/" searches) -->
      <div
        v-if="choosing"
        ref="panel"
        class="goal-subtasks"
        role="group"
        :aria-labelledby="panelTitle"
        tabindex="-1"
        @keydown.stop
        @keydown.esc.prevent="leaves() && closeSubtasks()"
        @focusout="onSubtasksLeft"
      >
        <div :id="panelTitle" class="goal-subtasks-title">Subtasks of {{ choosing.key }} under the item</div>
        <!-- Only they scroll: what saves them stays in reach -->
        <div class="goal-subtasks-list">
          <label v-for="subtask in subtasks" :key="subtask.key">
            <input type="checkbox" :checked="subtask.on" @change="chooseSubtask(subtask.key, !subtask.on)" />
            <span>
              {{ subtask.key }} <span class="muted">{{ subtask.title }}</span>{{ ' ' }}<span class="chip" :class="subtask.chip.tone">{{ subtask.chip.label }}</span>
            </span>
          </label>
        </div>
        <div class="goal-subtasks-foot">
          <button type="button" class="btn btn-sm btn-primary" @click="saveSubtasks">Save</button>
          <button type="button" class="btn btn-sm" @click="closeSubtasks">Cancel</button>
        </div>
      </div>
    </div>
    <div class="goal-page" @pointermove="onHover" @pointerleave="dragging || (hovered = undefined)">
      <div
        ref="page"
        class="goal-rows"
        contenteditable="true"
        role="textbox"
        aria-multiline="true"
        :aria-label="label"
        :style="hint ? {'--hint': JSON.stringify(hint)} : undefined"
        spellcheck="false"
        @beforeinput="onBeforeInput"
        @input="onInput"
        @compositionstart="onCompositionStart"
        @compositionend="onCompositionEnd"
        @keydown="onKeyDown"
        @mousedown="onMouseDown"
        @click="onClick"
        @copy="onCopy"
        @cut="onCopy"
        @paste="onPaste"
        @blur="onBlur"
        @focus="linking = null"
        @pointermove="onPointerMove"
        @pointerover="onOver"
        @pointerleave="onPointerLeave"
        @dragstart.prevent
        @drop.prevent
      />
      <!-- The handle of the row under the pointer. The caret stays in the rows; the keys move a row too -->
      <button
        v-if="grip"
        type="button"
        class="goal-grip"
        :class="{dragging: dragging && dragging.pulled}"
        :style="grip.at"
        tabindex="-1"
        aria-hidden="true"
        :title="dragging ? undefined : `Drag to move the line, with what is under it (or ${ALT}Shift+↑ and ↓)`"
        @mousedown.prevent
        @pointerdown="onGrab"
        @pointermove="onDrag"
        @pointerup="onDrop"
        @pointercancel="release"
        @lostpointercapture="release"
      >
        <Octicon name="grabber" />
        <span class="goal-takes" :style="grip.takes" />
      </button>
      <!-- The row being dragged: what moves, and where to -->
      <div v-if="target" class="goal-drag" aria-hidden="true">
        <span class="goal-drag-from" :style="target.from" />
        <span v-if="target.moves" class="goal-drop" :style="target.line" />
        <span class="goal-drag-ghost" :style="target.ghost">
          {{ target.text || 'An empty line' }}<b v-if="target.more"> +{{ target.more }}</b>
        </span>
      </div>
      <!-- The card of the issue that the pointer is on a link to: it comes where the pointer is. It stays with the
           pointer on it: what it links to opens -->
      <IssueCard v-if="card" class="goal-card" :card="card.told" :style="card.at" @pointerenter="showCard(carded, 0)" @pointerleave="showCard(undefined, CARD_OUT_MS)" />
      <!-- Where the other editors are -->
      <div class="goal-peers" aria-hidden="true">
        <span
          v-for="shape in shapes"
          :key="shape.key"
          :class="`goal-peer-${shape.kind}`"
          :style="{left: `${shape.left}px`, top: `${shape.top}px`, width: `${shape.width}px`, height: `${shape.height}px`, '--peer': shape.color}"
        >
          <!-- Made anew where the shape goes: its name shows again -->
          <b v-if="shape.kind !== 'selected'" :key="`${shape.left} ${shape.top}`">{{ shape.login }}</b>
        </span>
      </div>
    </div>
  </div>
</template>
