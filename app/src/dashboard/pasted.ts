// What the user copied from a page or a document, as rows for the editor of what to get done: the items of its
// lists, each under the one it was under and ticked when it was, the other lines as remarks, and the links.
import {labelOf, type Part} from '../lib/goals.ts';
import type {Row} from '../lib/items.ts';

/** What starts a line of its own. */
const BLOCKS = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'MAIN', 'P', 'PRE', 'SECTION', 'TABLE', 'TR']);
const HIDDEN = new Set(['SCRIPT', 'STYLE', 'TEMPLATE']);
const ADDRESS = /^https?:\/\//i;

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

/** The rows of what was copied; undefined when it has no list and no link, and so nothing over its text. */
export function readHtml(html: string): Row[] | undefined {
  const {body} = new DOMParser().parseFromString(html, 'text/html');
  if (!body.querySelector('li, a[href]')) return undefined;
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
  /** @param level how many lists the nodes are in */
  const walk = (parent: Node, level: number) => {
    for (const node of parent.childNodes) {
      if (node instanceof Text) add({text: spaced(node.data)});
      if (!(node instanceof Element) || HIDDEN.has(node.tagName)) continue;
      const href = node.getAttribute('href') || '';
      if (node.tagName === 'A' && ADDRESS.test(href)) {
        const text = spaced(node.textContent || '').trim();
        add({text: !text || ADDRESS.test(text) ? labelOf(href) : text, url: href});
      } else if (node.tagName === 'BR') {
        row = undefined;
      } else if (node instanceof HTMLInputElement) {
        if (node.type === 'checkbox' && row && row.done !== undefined) row.done = node.checked;
      } else if (node.tagName === 'UL' || node.tagName === 'OL') {
        row = undefined;
        walk(node, level + 1);
        row = undefined;
      } else if (node.tagName === 'LI') {
        row = {depth: Math.max(0, level - 1), done: node.getAttribute('aria-checked') === 'true', parts: []};
        rows.push(row);
        walk(node, level);
        row = undefined;
      } else if (BLOCKS.has(node.tagName)) {
        end();
        walk(node, level);
        end();
      } else {
        walk(node, level);
      }
    }
  };
  walk(body, 0);
  const read = rows.map((each) => ({...each, parts: trimmed(each.parts)})).filter(written);
  return read.length ? read : undefined;
}
