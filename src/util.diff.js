// Helpers to render a whole file together with the changes from a unified diff patch.

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
// How many lines two versions of a file can differ by for matchLines() to compare them entirely
const MATCH_MAX_CHANGES = 2000;

/**
 * Parses a unified diff patch (the `patch` field of GitHub API files) into hunks.
 * @param {string} patch
 * @return {!Array<{oldStart: number, oldLines: number, newStart: number, newLines: number,
 *   header: string, lines: !Array<{type: string, text: string}>}>}
 */
function parsePatch(patch) {
  const hunks = [];
  let hunk = null;
  let oldLeft = 0;
  let newLeft = 0;

  for (const line of (patch || '').split('\n')) {
    const match = line.match(HUNK_HEADER);
    if (match) {
      hunk = {
        oldStart: +match[1],
        oldLines: match[2] == null ? 1 : +match[2],
        newStart: +match[3],
        newLines: match[4] == null ? 1 : +match[4],
        header: match[5].trim(),
        lines: []
      };
      oldLeft = hunk.oldLines;
      newLeft = hunk.newLines;
      hunks.push(hunk);
      continue;
    }

    if (!hunk) continue;

    const marker = line[0];
    if (marker === '+') {
      hunk.lines.push({type: 'add', text: line.slice(1)});
      newLeft--;
    } else if (marker === '-') {
      hunk.lines.push({type: 'del', text: line.slice(1)});
      oldLeft--;
    } else if (marker === ' ' || (line === '' && oldLeft > 0 && newLeft > 0)) {
      // Some tools strip the leading space of empty context lines
      hunk.lines.push({type: 'ctx', text: line.slice(1)});
      oldLeft--;
      newLeft--;
    }
    // Ignore "\ No newline at end of file" and anything else
  }

  return hunks;
}

/**
 * Merges the full content of the changed file with the hunks of its patch, producing one row per line
 * of the whole file plus the deleted lines at the positions they were removed from.
 * @param {!Array<string>} newLines lines of the file after the change
 * @param {!Array<Object>} hunks result of parsePatch()
 * @return {!Array<{type: string, oldNo: ?number, newNo: ?number, text: string, hunk: number=}>} where type is
 *   'same' (unchanged, outside of hunks), 'ctx' (unchanged, inside a hunk), 'add' or 'del', and hunk is the index
 *   of the hunk of the line (not set for 'same' lines)
 */
function mergeFileWithPatch(newLines, hunks) {
  const rows = [];
  let oldNo = 1;
  let newNo = 1;

  const pushUnchanged = (untilNewNo) => {
    while (newNo < untilNewNo && newNo <= newLines.length) {
      rows.push({type: 'same', oldNo: oldNo++, newNo, text: newLines[newNo - 1]});
      newNo++;
    }
  };

  hunks.forEach((hunk, index) => {
    // A hunk with 0 lines on one side starts *after* the given line on that side
    pushUnchanged(hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart);
    oldNo = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart;

    for (const line of hunk.lines) {
      if (line.type === 'del') {
        rows.push({type: 'del', oldNo: oldNo++, newNo: null, text: line.text, hunk: index});
      } else {
        const text = newNo <= newLines.length ? newLines[newNo - 1] : line.text;
        rows.push({type: line.type, oldNo: line.type === 'ctx' ? oldNo++ : null, newNo: newNo++, text, hunk: index});
      }
    }
  });

  pushUnchanged(newLines.length + 1);
  return rows;
}

/**
 * Returns rows for the patch alone (used when the whole file can't be shown), including hunk headers.
 * @param {!Array<Object>} hunks result of parsePatch()
 */
function patchToRows(hunks) {
  const rows = [];
  hunks.forEach((hunk, index) => {
    rows.push({
      type: 'hunk',
      oldNo: null,
      newNo: null,
      text: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@ ${hunk.header}`.trim()
    });
    let oldNo = hunk.oldStart;
    let newNo = hunk.newStart;
    for (const line of hunk.lines) {
      rows.push({
        type: line.type,
        oldNo: line.type === 'add' ? null : oldNo++,
        newNo: line.type === 'del' ? null : newNo++,
        text: line.text,
        hunk: index
      });
    }
  });
  return rows;
}

/**
 * Describes rows from..to (inclusive, in any order) of mergeFileWithPatch() or patchToRows(), for commenting on
 * them and linking to them.
 * @return {{
 *   comment: ?{line: number, side: string, startLine: number=, startSide: string=},
 *   newRange: ?{start: number, end: number},
 *   oldRange: ?{start: number, end: number}
 * }} comment is the target of a (multi-line) review comment, set only when all the rows are in one hunk since
 *   GitHub accepts line comments on the diff only. newRange and oldRange are the lines of the file after and
 *   before the change that the rows cover.
 */
function describeRowRange(rows, from, to) {
  const lines = rows.slice(Math.min(from, to), Math.max(from, to) + 1).filter((row) => row.type !== 'hunk');
  const span = (numbers) => (numbers.length ? {start: Math.min(...numbers), end: Math.max(...numbers)} : null);
  const newRange = span(lines.filter((row) => row.newNo).map((row) => row.newNo));
  const oldRange = span(lines.filter((row) => row.oldNo).map((row) => row.oldNo));

  const first = lines[0];
  const last = lines[lines.length - 1];
  if (!first || lines.some((row) => row.hunk == null || row.hunk !== first.hunk)) {
    return {comment: null, newRange, oldRange};
  }

  // Deleted lines only exist on the left side, others are addressed on the right side, except unchanged lines
  // that start a range ending on a deleted line
  const side = last.type === 'del' ? 'LEFT' : 'RIGHT';
  const startSide = first.type === 'del' ? 'LEFT' : first.type === 'add' ? 'RIGHT' : side;
  const lineOn = (row, onSide) => (onSide === 'LEFT' ? row.oldNo : row.newNo);
  const comment = {line: lineOn(last, side), side};
  if (first !== last) Object.assign(comment, {startLine: lineOn(first, startSide), startSide});
  return {comment, newRange, oldRange};
}

/**
 * Finds the lines two versions of a file have in common, like a diff (Myers' algorithm).
 * @param {!Array<string>} a
 * @param {!Array<string>} b
 * @param {number=} maxChanges gives up beyond, leaving only the lines before the first change and after the last one
 * @return {!Array<number>} for each line of a, the index of the same line in b, or -1
 */
function matchLines(a, b, maxChanges = MATCH_MAX_CHANGES) {
  const matches = new Array(a.length).fill(-1);
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) {
    matches[start] = start;
    start++;
  }
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) matches[--endA] = --endB;

  // What's between: the shortest path from (0, 0) to (width, height), moving right (a line of a only), down (a line
  // of b only) or diagonally (a common line). reach[k] is how far right paths get on the diagonal x - y = k.
  const width = endA - start;
  const height = endB - start;
  if (!width || !height) return matches;
  const max = Math.min(width + height, maxChanges);
  const reach = new Int32Array(2 * max + 3);
  const at = (k) => k + max + 1;
  const goesDown = (from, k, changes) => k === -changes || (k !== changes && from(k - 1) < from(k + 1));
  const history = [];

  for (let changes = 0; changes <= max; changes++) {
    // What this step starts from, for walking back: diagonals -changes - 1 to changes + 1
    history.push(reach.slice(at(-changes - 1), at(changes + 1) + 1));
    for (let k = -changes; k <= changes; k += 2) {
      let x = goesDown((diagonal) => reach[at(diagonal)], k, changes) ? reach[at(k + 1)] : reach[at(k - 1)] + 1;
      while (x < width && x - k < height && a[start + x] === b[start + x - k]) x++;
      reach[at(k)] = x;
      if (x < width || x - k < height) continue;

      // There: walk back, noting the diagonals
      for (let y = x - k, step = changes, diagonal = k; step >= 0; step--) {
        const from = (other) => history[step][other + step + 1];
        const down = goesDown(from, diagonal, step);
        const startX = step === 0 ? 0 : down ? from(diagonal + 1) : from(diagonal - 1) + 1;
        while (x > startX) matches[start + --x] = start + --y;
        if (down) y--;
        else x--;
        diagonal += down ? 1 : -1;
      }
      return matches;
    }
  }
  return matches;
}

/**
 * Finds the rows of some commits' diff of a file in the diff of the whole pull request, which starts from another
 * commit, may end at a later one, and numbers the lines accordingly.
 * @param {!Array<Object>} rows result of mergeFileWithPatch() for the commits
 * @param {!Array<Object>} pullRows result of mergeFileWithPatch() for the pull request
 * @return {!Array<number>} for each row, the index of its line in pullRows, or -1: a line changed by later commits,
 *   or a deleted line that the pull request doesn't delete (e.g. it had added the line itself)
 */
function matchRows(rows, pullRows) {
  const matches = new Array(rows.length).fill(-1);
  const matchSide = (number, accepts) => {
    const indexesOf = (all) => all.map((row, index) => (row[number] ? index : -1)).filter((index) => index !== -1);
    // Patches keep the carriage returns that splitLines() drops
    const textsOf = (all, indexes) => indexes.map((index) => all[index].text.replace(/\r$/, ''));
    const from = indexesOf(rows);
    const to = indexesOf(pullRows);
    matchLines(textsOf(rows, from), textsOf(pullRows, to)).forEach((match, i) => {
      if (match !== -1 && accepts(rows[from[i]], pullRows[to[match]])) matches[from[i]] = to[match];
    });
  };
  matchSide('newNo', () => true);
  matchSide('oldNo', (row, pullRow) => row.type === 'del' && pullRow.type === 'del');
  return matches;
}

/**
 * The target of a review comment on rows from..to (inclusive, in any order) of some commits' diff, in the diff of the
 * whole pull request.
 * @param {!Array<Object>} rows
 * @param {number} from
 * @param {number} to
 * @param {!Array<Object>} pullRows
 * @param {!Array<number>} matches result of matchRows(rows, pullRows)
 * @return {?{line: number, side: string, startLine: number=, startSide: string=}} as describeRowRange().comment, null
 *   when the lines aren't all there, next to each other and in one hunk
 */
function findCommentTarget(rows, from, to, pullRows, matches) {
  const indexes = [];
  for (let index = Math.min(from, to); index <= Math.max(from, to); index++) {
    if (rows[index].type !== 'hunk') indexes.push(index);
  }
  const kept = indexes.filter((index) => rows[index].type !== 'del');
  // Deleted lines that aren't in the pull request's diff are left out, unless there are only deleted lines
  const targets = indexes
    .filter((index) => !kept.length || rows[index].type !== 'del' || matches[index] !== -1)
    .map((index) => matches[index]);
  if (!targets.length || targets.includes(-1)) return null;

  const first = targets.reduce((least, index) => Math.min(least, index));
  const last = targets.reduce((most, index) => Math.max(most, index));
  // Later commits may have added lines in between: the comment isn't about them, nor its suggestions
  const covered = pullRows.slice(first, last + 1).filter((row) => row.type !== 'del');
  if (covered.length !== kept.length) return null;
  return describeRowRange(pullRows, first, last).comment;
}

/**
 * Finds the line of a conversation of the pull request in some commits' diff of the file.
 * @param {{side: string, line: number}} thread
 * @param {!Array<Object>} rows
 * @param {!Array<Object>} pullRows
 * @param {!Array<number>} matches result of matchRows(rows, pullRows)
 * @return {?{side: string, line: number}} null when the commits' version of the file doesn't have the line
 */
function findThreadLine({side, line}, rows, pullRows, matches) {
  const [number, otherType] = side === 'LEFT' ? ['oldNo', 'add'] : ['newNo', 'del'];
  const pullIndex = pullRows.findIndex((row) => row[number] === line && row.type !== otherType);
  const row = pullIndex === -1 ? null : rows[matches.indexOf(pullIndex)];
  if (!row) return null;
  return row.type === 'del' ? {side: 'LEFT', line: row.oldNo} : {side: 'RIGHT', line: row.newNo};
}

/**
 * Groups the changed rows of mergeFileWithPatch() or patchToRows() into runs of consecutive rows of one type, the
 * marks of the minimap of the file.
 * @return {!Array<{type: string, from: number, to: number}>} type is 'add' or 'del', from..to (inclusive) are
 *   indexes of rows
 */
function changeRuns(rows) {
  const runs = [];
  let run = null;
  rows.forEach((row, index) => {
    if (row.type !== 'add' && row.type !== 'del') {
      run = null;
    } else if (run && run.type === row.type) {
      run.to = index;
    } else {
      runs.push((run = {type: row.type, from: index, to: index}));
    }
  });
  return runs;
}

/**
 * Joins runs of changeRuns() next to each other, e.g. deleted lines and those that replace them: the changes to go
 * through one by one.
 * @param {!Array<{from: number, to: number}>} runs
 * @return {!Array<{from: number, to: number}>}
 */
function changeBlocks(runs) {
  const blocks = [];
  runs.forEach(({from, to}) => {
    const last = blocks[blocks.length - 1];
    if (last && last.to === from - 1) last.to = to;
    else blocks.push({from, to});
  });
  return blocks;
}

/**
 * Pairs the rows of mergeFileWithPatch() or patchToRows() for a split view: deleted lines on the left, next to the
 * added lines that follow them on the right, and unchanged lines on both sides.
 * @return {!Array<{left: ?number, right: ?number}>} indexes of rows, null where a side has no line
 */
function splitRows(rows) {
  const lines = [];
  let left = [];
  let right = [];
  const flush = () => {
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      lines.push({left: left[i] ?? null, right: right[i] ?? null});
    }
    left = [];
    right = [];
  };
  rows.forEach(({type}, index) => {
    if (type === 'add') {
      right.push(index);
      return;
    }
    if (type !== 'del' || right.length) flush();
    if (type === 'del') left.push(index);
    else lines.push({left: index, right: index});
  });
  flush();
  return lines;
}

/**
 * Splits text into lines, dropping the empty line produced by a trailing newline.
 * @param {string} text
 */
function splitLines(text) {
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Splits highlighted HTML (spans only, text already escaped) into lines, closing and re-opening spans
 * that cross line boundaries so each line is valid HTML on its own.
 * @param {string} html
 * @return {!Array<string>}
 */
function splitHtmlLines(html) {
  const lines = [];
  const open = [];
  let current = '';
  const tokens = html.match(/<span[^>]*>|<\/span>|\n|[^<\n]+|</g) || [];

  for (const token of tokens) {
    if (token === '\n') {
      lines.push(current + '</span>'.repeat(open.length));
      current = open.join('');
    } else if (token === '</span>') {
      open.pop();
      current += token;
    } else {
      if (token.startsWith('<span')) open.push(token);
      current += token;
    }
  }

  lines.push(current + '</span>'.repeat(open.length));
  return lines;
}
