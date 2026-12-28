// What the user copied from a page or a document, as rows for the editor of what to get done: the items of its
// lists, each under the one it was under, with a checkbox when it had one and ticked when it was, its headings, the
// other lines as remarks, the links, and what was bold or code.
import {labelOf, type Kind, type Part} from '../lib/goals.ts';
import type {Row} from '../lib/items.ts';

/** What starts a line of its own. */
const BLOCKS = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FOOTER', 'HEADER', 'HR', 'MAIN', 'P', 'PRE', 'SECTION', 'TABLE', 'TR']);
const HEADINGS: Record<string, Kind> = {H1: 'h1', H2: 'h2', H3: 'h3', H4: 'h3', H5: 'h3', H6: 'h3'};
const HIDDEN = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);
const BOLD = new Set(['B', 'STRONG']);
const CODE = new Set(['CODE', 'KBD', 'SAMP', 'TT']);
const FIXED_WIDTH = /mono|courier|consolas|menlo/i;
const ADDRESS = /^https?:\/\//i;

/** How text shows: bold, or as code. */
type Marks = Pick<Part, 'bold' | 'code'>;

/**
 * How the text in an element shows, given how the text around it does. What its style says counts more than what
 * it is: Google Docs puts all that is copied in a "b" that isn't bold, and writes bold and code as styles.
 */
function marksOf(node: Element, around: Marks): Marks {
  const {fontWeight, fontFamily} = node instanceof HTMLElement ? node.style : {fontWeight: '', fontFamily: ''};
  const bold = fontWeight ? fontWeight === 'bold' || Number(fontWeight) >= 600 : BOLD.has(node.tagName) || around.bold;
  const code = CODE.has(node.tagName) || FIXED_WIDTH.test(fontFamily) || around.code;
  return {...(bold ? {bold: true} : {}), ...(code ? {code: true} : {})};
}

const spaced = (text: string) => text.replace(/\s+/g, ' ');
const written = ({parts}: Row) => parts.some(({text}) => text.trim());

/** The parts of a line, without the spaces around it. */
function trimmed(parts: Part[]): Part[] {
  const kept = [...parts];
  while (kept.length && !kept[0].text.trim()) kept.shift();
  while (kept.length && !kept[kept.length - 1].text.trim()) kept.pop();
  if (!kept.length) return kept;
  kept[0] = {...kept[0], text: kept[0].text.trimStart()};
  const last = kept.length - 1;
  kept[last] = {...kept[last], text: kept[last].text.trimEnd()};
  return kept;
}

/** The rows of what was copied; undefined when it has no list, heading or link, and so nothing over its text. */
export function readHtml(html: string): Row[] | undefined {
  const {body} = new DOMParser().parseFromString(html, 'text/html');
  if (!body.querySelector('li, a[href], h1, h2, h3, h4, h5, h6')) return undefined;
  const rows: Row[] = [];
  // The row that text goes on
  let row: Row | undefined;
  const add = (part: Part) => {
    if (!row) {
      if (!part.text.trim()) return;
      row = {depth: 0, parts: []};
      rows.push(row);
    }
    row.parts.push(part);
  };
  // A line that is written ends; one that isn't yet waits for its text, like an item for what its paragraph says
  const end = () => {
    if (row && written(row)) row = undefined;
  };
  /**
   * @param level how many lists the nodes are in
   * @param around how the text around them shows
   */
  const walk = (parent: Node, level: number, around: Marks) => {
    for (const node of parent.childNodes) {
      if (node instanceof Text) add({text: spaced(node.data), ...around});
      if (!(node instanceof Element) || HIDDEN.has(node.tagName)) continue;
      const marks = marksOf(node, around);
      const href = node.getAttribute('href') || '';
      if (node.tagName === 'A' && ADDRESS.test(href)) {
        const text = spaced(node.textContent || '').trim();
        // A link shows as what is first in it does
        let within = marks;
        for (let inner = node.firstElementChild; inner; inner = inner.firstElementChild) within = marksOf(inner, within);
        const title = spaced(node.getAttribute('title') || '').trim();
        add({text: !text || ADDRESS.test(text) ? labelOf(href) : text, url: href, ...(title ? {title} : {}), ...within});
      } else if (node.tagName === 'BR') {
        row = undefined;
      } else if (node instanceof HTMLInputElement) {
        // The checkbox that starts an item of a list makes it one to tick
        if (node.type === 'checkbox' && row && (row.done !== undefined || row.kind === 'bullet') && !written(row)) {
          delete row.kind;
          row.done = node.checked;
        }
      } else if (node.tagName === 'UL' || node.tagName === 'OL') {
        row = undefined;
        walk(node, level + 1, marks);
        row = undefined;
      } else if (node.tagName === 'LI') {
        const depth = Math.max(0, level - 1);
        // An item of a checklist says whether it is ticked; one of another list is a bullet
        const ticked = node.getAttribute('aria-checked');
        row = ticked === null ? {depth, kind: 'bullet', parts: []} : {depth, done: ticked === 'true', parts: []};
        rows.push(row);
        walk(node, level, marks);
        row = undefined;
      } else if (HEADINGS[node.tagName]) {
        row = {depth: 0, kind: HEADINGS[node.tagName], parts: []};
        rows.push(row);
        // A heading is bold as it is: not for what it says
        walk(node, level, marks.code ? {code: true} : {});
        row = undefined;
      } else if (BLOCKS.has(node.tagName)) {
        end();
        walk(node, level, marks);
        end();
      } else {
        walk(node, level, marks);
      }
    }
  };
  walk(body, 0, {});
  const read = rows.map((each) => ({...each, parts: trimmed(each.parts)})).filter(written);
  return read.length ? read : undefined;
}
