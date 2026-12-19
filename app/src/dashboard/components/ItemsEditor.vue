<script setup lang="ts">
// What to get done in a phase, written as it shows: a row with a checkbox for each item, under the one above when
// it is moved in, and links by their text. What is kept is the text of the rows (writeItems in lib/goals.ts).
//
// The rows on the page are the user's to type in: the browser does that, and the rows are read back from the page.
// Whatever changes the rows themselves (a new row, joining two, moving one in, pasting) is worked out apart from the
// page (lib/items.ts), and the rows are drawn again.
import {nextTick, onMounted, ref, useTemplateRef, watch} from 'vue';
import {writeItems, type Part} from '../../lib/goals.ts';
import {
  besideLink,
  box,
  copied,
  cut,
  insert,
  isCaret,
  joinNext,
  lengthOf,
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
  type Point,
  type Row,
  type Selected
} from '../../lib/items.ts';
import {readHtml} from '../pasted.ts';

const props = defineProps<{
  /** The text of the rows */
  modelValue: string;
  /** What the rows are, for who can't see them */
  label: string;
}>();
const emit = defineEmits<{'update:modelValue': [text: string]}>();

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
// How wide the checkbox of an item is, with the space after it
const BOX_PX = 24;
// What is typed without a pause this long is undone at once
const TYPING_MS = 1000;
const MAX_UNDO = 200;

const page = useTemplateRef<HTMLElement>('page');
const address = useTemplateRef<HTMLInputElement>('address');

/** The rows, and what was selected in them. */
interface State {
  rows: Row[];
  selected?: Selected;
}

let rows: Row[] = [];
// The text of the rows, as the form has it
let told = '';
// What Undo goes back to, and what Redo goes forth to again
const past: State[] = [];
const future: State[] = [];
// How it was before the browser types, and when it last did
let before: State = {rows};
let typedAt = 0;
// The link being set: its address, what it is set on, and whether that is a link already
const linking = ref<{url: string; selected: Selected; linked: boolean} | null>(null);

// ---------- The page ----------

function rowElement({depth, done, parts}: Row): HTMLElement {
  const element = document.createElement('div');
  if (done !== undefined) {
    element.dataset.done = String(done);
    element.style.setProperty('--depth', String(depth));
  }
  for (const {text, url} of parts) {
    if (!url) {
      element.append(text);
      continue;
    }
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.title = url;
    anchor.textContent = text;
    element.append(anchor);
  }
  // An empty row has a line to put the caret on
  if (!parts.length) element.append(document.createElement('br'));
  return element;
}

/** Shows rows, with something selected in them. */
function draw(next: Row[], selected?: Selected) {
  rows = next;
  page.value!.replaceChildren(...rows.map(rowElement));
  if (selected) select(selected);
  tell();
}

/** Tells the form the text of the rows, when it changed. */
function tell() {
  page.value!.classList.toggle('blank', rows.length === 1 && !lengthOf(rows[0]));
  const text = writeItems(rows);
  if (text === told) return;
  told = text;
  emit('update:modelValue', text);
}

/** The rows as they are on the page, after the browser typed in them. */
function read(): Row[] {
  return [...page.value!.childNodes].flatMap((node): Row[] => {
    // Text that isn't in a row is a row of its own
    if (!(node instanceof HTMLElement)) return node.nodeValue ? [{depth: 0, parts: [{text: node.nodeValue}]}] : [];
    const parts: Part[] = [];
    const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text; text = texts.nextNode()) {
      const anchor = text.parentElement!.closest('a');
      const url = anchor && node.contains(anchor) && anchor.getAttribute('href');
      parts.push(url ? {text: text.nodeValue!, url} : {text: text.nodeValue!});
    }
    const {done} = node.dataset;
    return [done === undefined ? {depth: 0, parts} : {depth: Number(node.style.getPropertyValue('--depth')), done: done === 'true', parts}];
  });
}

/** Whether the page shows the rows as they are drawn: the browser leaves other things behind at times. */
const isDrawn = () => page.value!.innerHTML === rows.map((row) => rowElement(row).outerHTML).join('');

// ---------- What is selected ----------

/** The place in the rows of a place on the page. */
function pointAt(node: Node, offset: number): Point {
  const elements = [...page.value!.children];
  const row = elements.findIndex((element) => element.contains(node));
  // Between the rows: at the start of the one after, or at the end of the last
  if (row < 0) {
    const last = elements.length - 1;
    return offset > last ? {row: last, offset: elements[last].textContent!.length} : {row: offset, offset: 0};
  }
  const start = document.createRange();
  start.setStart(elements[row], 0);
  start.setEnd(node, offset);
  return {row, offset: start.toString().length};
}

/** What is selected in the rows; undefined when the caret is elsewhere. */
function selection(): Selected | undefined {
  const selected = getSelection()!;
  if (!selected.rangeCount || !page.value!.contains(selected.anchorNode) || !page.value!.contains(selected.focusNode)) return undefined;
  const range = selected.getRangeAt(0);
  const [from, to] = [pointAt(range.startContainer, range.startOffset), pointAt(range.endContainer, range.endOffset)];
  // Three clicks select a row up to the start of the next one, which isn't meant
  if (to.row > from.row && !to.offset) return {from, to: {row: to.row - 1, offset: page.value!.children[to.row - 1].textContent!.length}};
  return {from, to};
}

/** Whether the browser has all that is selected in one row: there, it can type and delete by itself. */
function isInOneRow(): boolean {
  const range = getSelection()!.getRangeAt(0);
  return [...page.value!.children].some((element) => element.contains(range.startContainer) && element.contains(range.endContainer));
}

/** The place on the page of a place in the rows. */
function nodeAt({row, offset}: Point): [Node, number] {
  const element = page.value!.children[row];
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let left = offset;
  let last: Node | null = null;
  for (let text = texts.nextNode(); text; text = texts.nextNode()) {
    if (left <= text.nodeValue!.length) return [text, left];
    left -= text.nodeValue!.length;
    last = text;
  }
  return last ? [last, last.nodeValue!.length] : [element, 0];
}

function select({from, to}: Selected) {
  page.value!.focus({preventScroll: true});
  getSelection()!.setBaseAndExtent(...nodeAt(from), ...nodeAt(to));
  page.value!.children[to.row].scrollIntoView({block: 'nearest'});
}

/** What is selected, or else the end of the rows. */
function selectedOrEnd(): Selected {
  const end = {row: rows.length - 1, offset: lengthOf(rows[rows.length - 1])};
  return selection() || {from: end, to: end};
}

// ---------- Changes ----------

function remember(state: State = {rows, selected: selection()}) {
  past.push(state);
  if (past.length > MAX_UNDO) past.shift();
  future.length = 0;
}

/** Makes a change of the rows that the browser has no part in. */
function change({rows: next, selected}: Edit) {
  remember();
  typedAt = 0;
  draw(next, selected);
}

/** The rows with others in place of what is selected. */
function replaced(selected: Selected, added: Row[]): Edit {
  const cleared = cut(rows, selected);
  return added.length ? insert(cleared.rows, cleared.selected.from, added) : cleared;
}

/** Goes back to how it was (from the past to the future), or forth again. */
function travel(from: State[], to: State[]) {
  const state = from.pop();
  if (!state) return;
  to.push({rows, selected: selection()});
  typedAt = 0;
  draw(state.rows, state.selected);
}

/** Starts over from a text. */
function start(text: string) {
  past.length = 0;
  future.length = 0;
  const first = tidy(readRows(text));
  // The rows may be written otherwise than the text they were read from, which the form keeps until they change
  told = writeItems(first);
  draw(first);
}

onMounted(() => start(props.modelValue));
watch(
  () => props.modelValue,
  (text) => {
    if (text !== told) start(text);
  }
);

// ---------- Typing ----------

function onBeforeInput(event: InputEvent) {
  const selected = selection();
  // What is being composed (the letters of another script) can't be kept from the page
  if (!selected || event.isComposing || event.inputType === 'insertCompositionText') {
    before = {rows, selected};
    return;
  }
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
    // In a row, the browser types: but not next to a link, which it would take the text into
    else if (inRow && !(isCaret(selected) && besideLink(rows, from))) {
      before = {rows, selected};
      return;
    } else next = typeText(rows, selected, text);
  } else if (type.startsWith('delete')) {
    const back = type.endsWith('Backward');
    const atEdge = back ? !from.offset : from.offset === lengthOf(rows[from.row]);
    // In a row, the browser deletes: but not over its start or its end
    if (isCaret(selected) ? !atEdge : inRow) {
      before = {rows, selected};
      return;
    }
    if (!isCaret(selected)) next = cut(rows, selected);
    else if (back) next = lift(rows, from.row);
    else next = joinNext(rows, from.row);
  } else if (type === 'historyUndo') {
    travel(past, future);
  } else if (type === 'historyRedo') {
    travel(future, past);
  }
  // Anything else (bold, a drop) isn't for these rows
  event.preventDefault();
  if (next) change(next);
}

function onInput(event: Event) {
  const {data, inputType, isComposing, timeStamp} = event as InputEvent;
  if (timeStamp - typedAt > TYPING_MS) remember(before);
  future.length = 0;
  typedAt = timeStamp;
  rows = tidy(read());
  if (isComposing) {
    tell();
    return;
  }
  const selected = selection();
  const made = inputType === 'insertText' && data === ' ' && selected ? spaced(rows, selected.from) : undefined;
  if (made) change(made);
  else if (isDrawn()) tell();
  else draw(rows, selected);
}

function onCompositionEnd() {
  rows = tidy(read());
  if (isDrawn()) tell();
  else draw(rows, selection());
}

function onKeyDown(event: KeyboardEvent) {
  const selected = selection();
  if (event.isComposing || !selected) return;
  const mod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();
  if (key === 'tab' && !mod && !event.altKey) {
    // A remark has nowhere to move: Tab leaves the rows from it
    if (!rows.slice(selected.from.row, selected.to.row + 1).some(({done}) => done !== undefined)) return;
    change(shift(rows, selected, event.shiftKey ? -1 : 1));
  } else if (mod && key === 'z') {
    if (event.shiftKey) travel(future, past);
    else travel(past, future);
  } else if (event.ctrlKey && key === 'y') {
    travel(future, past);
  } else if (mod && key === 'k') {
    openLink();
  } else if (mod && key === 'enter') {
    change({rows: tick(rows, selected.to.row), selected});
  } else {
    return;
  }
  event.preventDefault();
}

/** A click on the checkbox of an item ticks it. */
function onMouseDown(event: MouseEvent) {
  const elements = [...page.value!.children];
  const row = elements.findIndex((element) => element.contains(event.target as Node));
  if (row < 0 || rows[row].done === undefined || event.clientX - elements[row].getBoundingClientRect().left >= BOX_PX) return;
  event.preventDefault();
  remember();
  draw(tick(rows, row), selection());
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
  // A page with lists or links, or else text, which may be written as the rows are kept
  const added = readHtml(event.clipboardData.getData('text/html')) || readPasted(event.clipboardData.getData('text/plain'));
  if (added.length) change(replaced(selected, added));
}

/** The addresses that were typed last are links when the user leaves. */
function onBlur() {
  // ... but not for the address of a link, which is set on what is selected as it is
  const linked = !linking.value && linkAll(rows);
  if (!linked) return;
  remember();
  draw(linked);
}

// ---------- Buttons ----------

const act = (make: (rows: Row[], selected: Selected) => Edit) => change(make(rows, selectedOrEnd()));

/** Asks for the address of a link, for what is selected. */
async function openLink() {
  const selected = selectedOrEnd();
  const found = isCaret(selected) ? linkAt(rows, selected.from) : undefined;
  linking.value = {url: found ? found.url : '', selected, linked: !!found};
  await nextTick();
  address.value!.focus();
  address.value!.select();
}

/** Back to the rows, as they were. */
function leaveLink() {
  const {selected} = linking.value!;
  linking.value = null;
  select(selected);
}

/** Links what was selected to an address, or to none anymore. */
function setLink(url?: string) {
  const {selected} = linking.value!;
  linking.value = null;
  change(link(rows, selected, url));
}

function setTypedLink() {
  const typed = linking.value!.url.trim();
  // "github.com/…" is an address too
  const url = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
  if (/^\S+$/.test(typed) && URL.canParse(url)) setLink(url);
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
        <button type="button" class="btn btn-sm" title="Moves the item out (Shift+Tab)" @mousedown.prevent @click="act((all, selected) => shift(all, selected, -1))">
          Move out
        </button>
        <button type="button" class="btn btn-sm" title="Puts the item under the one above (Tab)" @mousedown.prevent @click="act((all, selected) => shift(all, selected, 1))">
          Move in
        </button>
        <button type="button" class="btn btn-sm" :title="`Links what is selected to an address (${MOD}K)`" @mousedown.prevent @click="openLink">Link</button>
      </template>
    </div>
    <div
      ref="page"
      class="goal-rows"
      contenteditable="true"
      role="textbox"
      aria-multiline="true"
      :aria-label="label"
      spellcheck="false"
      @beforeinput="onBeforeInput"
      @input="onInput"
      @compositionend="onCompositionEnd"
      @keydown="onKeyDown"
      @mousedown="onMouseDown"
      @copy="onCopy"
      @cut="onCopy"
      @paste="onPaste"
      @blur="onBlur"
      @focus="linking = null"
      @dragstart.prevent
      @drop.prevent
    />
  </div>
</template>
