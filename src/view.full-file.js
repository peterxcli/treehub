const FULL_FILE_BUTTON_CLASS = 'treehub-view-full';
const FULL_FILE_OPEN_CLASS = 'treehub-ff-opened';
// Don't syntax-highlight huge files, it would freeze the page
const FULL_FILE_MAX_HIGHLIGHT = 1024 * 1024;
const FULL_FILE_LANGUAGES = {dockerfile: 'dockerfile', makefile: 'makefile', 'cmakelists.txt': 'cmake'};
const FULL_FILE_MOD = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+';
// The toolbar of the comment editor, like GitHub's: [format, icon, label, shortcut key], null for a separator
const FULL_FILE_TOOLS = [
  ['heading', 'heading', 'Add heading text'],
  ['bold', 'bold', 'Add bold text', 'b'],
  ['italic', 'italic', 'Add italic text', 'i'],
  ['quote', 'quote', 'Add a quote'],
  ['code', 'code', 'Add code', 'e'],
  ['link', 'link', 'Add a link', 'k'],
  null,
  ['ordered', 'listOrdered', 'Add a numbered list'],
  ['unordered', 'listUnordered', 'Add a bulleted list'],
  ['task', 'tasklist', 'Add a task list'],
  null,
  ['mention', 'mention', 'Directly mention a user or team'],
  ['reference', 'crossReference', 'Reference an issue, pull request, or discussion']
];
const FULL_FILE_SHORTCUTS = {b: 'bold', i: 'italic', e: 'code', k: 'link'};
// The least height of the thumb of the minimap, to grab it in long files
const FULL_FILE_MIN_THUMB = 24;
// Where to go in the file: [target, icon, label, key]
const FULL_FILE_NAV = [
  ['top', 'moveToTop', 'Go to the top', 'Home'],
  ['prev', 'chevronUp', 'Previous change', 'P'],
  ['next', 'chevronDown', 'Next change', 'N'],
  ['bottom', 'moveToBottom', 'Go to the bottom', 'End']
];
// How to show the changes: [layout, icon, label]
const FULL_FILE_LAYOUTS = [
  ['unified', 'rows', 'Unified view'],
  ['split', 'columns', 'Split view']
];
// What stays in view above a change too high for the dialog
const FULL_FILE_CHANGE_MARGIN = 60;

/**
 * Adds a "View full" button to each diff of the pull request "Files changed" page, be it of all changes, a commit or
 * a range of commits. It opens a dialog showing the entire file with its changes, where comments can be added to any
 * line (those of older commits are placed in the latest changes of the pull request, _describeRange). Clicking line
 * numbers selects lines (Shift+click or drag for a range) to comment on them or copy their permalink. A minimap next to
 * the file shows where its changes and conversations are, buttons and keys go through the changes.
 * The changes are shown in a unified or a split view (_layOut).
 */
class FullFileView {
  constructor(adapter) {
    this.adapter = adapter;
    this.enabled = false;
    this.$modal = null;
    this._observing = false;
    this._injectTimer = null;
    this._observer = new window.MutationObserver(() => this._scheduleInject());

    $(document)
      .on(EVENT.LOC_CHANGE, () => this.refresh())
      .on('click', `.${FULL_FILE_BUTTON_CLASS}`, (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.open($(event.currentTarget).attr('data-diff-id'));
      })
      .on('keydown', (event) => {
        if (event.key !== 'Escape' || !this.$modal || $(event.target).is('textarea')) return;
        // Clears the selected lines first
        if (this._selection) this._clearSelection();
        else this.close();
      });
    // While capturing, to come before GitHub's own shortcuts
    window.addEventListener('keydown', (event) => this._onNavKey(event), true);
    // Dragging over line numbers to select lines can end anywhere
    $(window).on('mouseup', () => (this._dragging = false));
  }

  async init() {
    this.setEnabled(await extStore.get(STORE.VIEW_FULL));
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    this.refresh();
  }

  /**
   * Adds or removes the buttons depending on the current page.
   */
  refresh() {
    const active = this.enabled && !!this.adapter.getPullOfFilesPage();

    if (active && !this._observing) {
      this._observer.observe(document.body, {childList: true, subtree: true});
      this._observing = true;
    } else if (!active && this._observing) {
      this._observer.disconnect();
      this._observing = false;
    }

    if (active) this._inject();
    else $(`.${FULL_FILE_BUTTON_CLASS}`).remove();
  }

  _scheduleInject() {
    if (this._injectTimer) return;
    this._injectTimer = setTimeout(() => {
      this._injectTimer = null;
      this._inject();
    }, 200);
  }

  _inject() {
    this.adapter.getDiffs().forEach(({el, id}) => {
      if (el.querySelector(`.${FULL_FILE_BUTTON_CLASS}`)) return;

      const button = $(
        `<button type="button" class="${FULL_FILE_BUTTON_CLASS} tooltipped tooltipped-nw" ` +
        `aria-label="[TreeHub] View entire file with diffs">${octicon('eye', 14)}<span>View full</span></button>`
      ).attr('data-diff-id', id)[0];
      this.adapter.insertDiffHeaderAction(el, button);
    });
  }

  async open(diffId) {
    const pull = this.adapter.getPullOfFilesPage();
    if (!pull || !diffId) return;

    const repo = {username: pull.username, reponame: pull.reponame, pullNumber: pull.pullNumber};
    const token = await treehub.getAccessToken();
    this._split = !!(await extStore.get(STORE.VIEW_FULL_SPLIT));
    const request = (this._request = {});
    this._show();

    try {
      const changes = await this.adapter.getPullRequestChanges(repo, token);
      // The commit the changes were computed for
      const pullSha = changes.headSha || (await this.adapter.getPullRequest(repo, repo.pullNumber, token)).head.sha;
      // The page shows all changes, or those of some commits
      const {commits} = pull;
      const part = commits && (await this.adapter.getCommitsChanges(
        repo,
        token,
        commits.commit ? commits : {start: commits.start, end: commits.end || pullSha}
      ));
      if (this._request !== request) return;

      const byDiffId = (files) => files.find((f) => `diff-${f.diffId}` === diffId);
      const file = part ? byDiffId(part.files) || this._unlistedFile(byDiffId(changes.files)) : byDiffId(changes.files);
      if (!file) {
        throw {
          message: part
            ? 'GitHub\'s API doesn\'t list this file among these changes.'
            : 'This file is not part of the pull request anymore. Please reload the page.'
        };
      }
      // The file in the latest changes, where comments go. It may have been renamed since.
      const pullFile =
        changes.files.find((f) => f.filename === file.filename) ||
        changes.files.find((f) => f.previous_filename === file.filename) ||
        null;
      const threads = (pullFile && changes.threads[pullFile.filename]) || [];

      // Show the commit the changes were computed for
      const headSha = part ? part.headSha : pullSha;
      this._context = {
        repo,
        token,
        file,
        headSha,
        commits,
        part,
        pull: {file: pullFile, headSha: pullSha, rows: null, matches: null},
        pendingReview: null,
        threads: threads.filter((thread) => !thread.outdated)
      };
      this._renderHeader(file, headSha, threads);

      const contentOf = (f, sha) =>
        f && f.status !== 'removed'
          ? this.adapter.getFileContent(repo, token, f.filename, sha).catch(() => null)
          : Promise.resolve(null);
      const [content, pullContent] = await Promise.all([
        contentOf(file, headSha),
        part && pullSha !== headSha ? contentOf(pullFile, pullSha) : null
      ]);
      if (this._request !== request) return;
      this._context.content = content;

      this._renderBody(file, content, pullSha === headSha ? content : pullContent);
      if (part) this._noticeMerges(request).catch(() => {});
    } catch (err) {
      if (this._request !== request) return;
      const message = err.apiMessage || stripTags(err.message) || 'Cannot load the file.';
      this.$modal.find('.treehub-ff-body').html($('<div class="treehub-ff-message"></div>').text(message));
    }
  }

  /**
   * Stands for a file that the page of some commits shows, but that GitHub's API doesn't list among their changes.
   * @param {Object=} pullFile the file in the changes of the whole pull request
   */
  _unlistedFile(pullFile) {
    return pullFile && {filename: pullFile.filename, status: 'modified', unlisted: true};
  }

  /**
   * Tells when a merge among the commits shown changed the file too: GitHub's page leaves out what a merge brought
   * into the pull request, but not its API.
   */
  async _noticeMerges(request) {
    const {repo, token, file, part} = this._context;
    if (!file.patch) return;
    const contentAt = (sha) => this.adapter.getFileContent(repo, token, file.filename, sha).catch(() => null);
    const changed = await Promise.all(
      part.merges.map(async ({sha, parent}) => (await contentAt(sha)) !== (await contentAt(parent)))
    );
    if (this._request !== request || !changed.includes(true)) return;
    this._addNotice(
      'These changes include what a merge brought into this file from another branch. GitHub\'s page leaves that ' +
      'out, but its API doesn\'t.'
    );
  }

  close() {
    if (!this.$modal) return;

    const unsaved = this.$modal.find('textarea').filter((index, el) => el.value.trim()).length;
    if (unsaved && !window.confirm('You have unsaved comments. Discard them?')) return;

    this._request = null;
    this._clearSelection();
    this._stopMinimap();
    this.$modal.remove();
    this.$modal = null;
    $('html').removeClass(FULL_FILE_OPEN_CLASS);
  }

  _show() {
    if (this.$modal) this.$modal.remove();
    this._stopMinimap();

    this.$modal = $(
      '<div class="treehub-ff-backdrop">' +
      '<div class="treehub-ff-dialog" role="dialog" aria-modal="true">' +
      '<div class="treehub-ff-header">' +
      '<span class="treehub-ff-title"></span><span class="treehub-ff-stats"></span>' +
      '<span class="treehub-ff-commits"></span>' +
      '<span class="treehub-ff-hint">' +
      '<span>Click line numbers to select lines, Shift+click for a range</span></span>' +
      '<div class="treehub-ff-layout" role="group" aria-label="Layout" hidden>' +
      FULL_FILE_LAYOUTS.map(
        ([layout, icon, label]) =>
          `<button type="button" data-layout="${layout}" aria-label="${label}" title="${label}">` +
          `${octicon(icon)}</button>`
      ).join('') +
      '</div>' +
      '<div class="treehub-ff-nav" role="group" aria-label="Go to" hidden>' +
      '<span class="treehub-ff-nav-count" aria-live="polite"></span>' +
      FULL_FILE_NAV.map(
        ([target, icon, label, key]) =>
          `<button type="button" data-go="${target}" aria-label="${label}" title="${label} (${key})">` +
          `${octicon(icon)}</button>`
      ).join('') +
      '</div>' +
      '<a class="treehub-ff-link" target="_blank" rel="noopener"></a>' +
      `<button type="button" class="treehub-ff-close" aria-label="Close">${octicon('x')}</button>` +
      '</div>' +
      '<div class="treehub-ff-notice"></div>' +
      '<div class="treehub-ff-main">' +
      '<div class="treehub-ff-body"><div class="treehub-ff-message">Loading…</div></div>' +
      '<div class="treehub-ff-minimap" aria-hidden="true" hidden>' +
      '<div class="treehub-ff-minimap-marks"></div><div class="treehub-ff-minimap-thumb"></div>' +
      '</div>' +
      '</div>' +
      '</div></div>'
    ).appendTo(document.body);

    $('html').addClass(FULL_FILE_OPEN_CLASS);

    this.$modal
      .on('mousedown', (event) => {
        // Close when clicking the backdrop (but not when selecting text inside the dialog)
        if (event.target === event.currentTarget) this.close();
      })
      .on('click', '.treehub-ff-close', () => this.close())
      .on('click', '.treehub-ff-nav button', (event) => this._go(event.currentTarget.dataset.go))
      .on('click', '.treehub-ff-layout button', (event) => {
        this._changeLayout(event.currentTarget.dataset.layout === 'split');
      })
      .on('click', '.treehub-ff-add-comment', (event) => {
        const index = this._indexOfCell(event.currentTarget.closest('td'));
        this._openForm(index, index);
      })
      .on('mousedown', '.treehub-ff-row:not(.treehub-ff-hunk) > .treehub-ff-num', (event) => {
        const index = this._indexOfCell(event.currentTarget);
        if (event.button !== 0 || index == null) return;
        event.preventDefault(); // selects lines, not text
        this._select(event.shiftKey && this._selection ? this._selection.anchor : index, index);
        // On the side it starts from, in the split view
        this._dragging = event.currentTarget.classList.contains('treehub-ff-old') ? 'old' : 'new';
      })
      .on('mouseover', '.treehub-ff-row:not(.treehub-ff-hunk)', (event) => {
        if (!this._dragging || !this._selection) return;
        const index = this._indexOfRow(event.currentTarget, this._dragging);
        if (index != null) this._select(this._selection.anchor, index);
      })
      .on('mousedown', '.treehub-ff-split > .treehub-ff-code', (event) => {
        // Selecting text stays on one side
        const side = event.currentTarget.classList.contains('treehub-ff-old') ? 'old' : 'new';
        $(event.currentTarget).closest('table').attr('data-text-side', side);
      })
      .on('mouseover', '.treehub-ff-row:not(.treehub-ff-hunk) > .treehub-ff-num:not(.treehub-ff-empty)', (event) => {
        // Set on hover only, big files have many line numbers
        event.currentTarget.title = 'Select this line. Shift+click or drag to select several lines.';
      })
      .on('click', '.treehub-ff-sel-comment', () => this._commentOnSelection())
      .on('click', '.treehub-ff-sel-copy', (event) => this._copyPermalink($(event.currentTarget)))
      .on('click', '.treehub-ff-sel-clear', () => this._clearSelection())
      .on('click', '.treehub-ff-cancel', (event) => this._removeForm($(event.currentTarget).closest('tr')))
      .on('click', '.treehub-ff-single', (event) => this._submit($(event.currentTarget).closest('tr'), false))
      .on('click', '.treehub-ff-review', (event) => this._submit($(event.currentTarget).closest('tr'), true))
      .on('click', '.treehub-ff-thread-link', (event) => {
        event.preventDefault();
        const href = $(event.currentTarget).attr('href');
        this.close();
        if (!this.$modal) this.adapter.selectFile(href);
      })
      .on('keydown', '.treehub-ff-token', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const $form = $(event.currentTarget).closest('tr');
        // As the button that was refused, else to the (private) pending review like ⌘Enter
        this._submit($form, $form.data('asReview') !== false);
      })
      .on('click', '.treehub-ff-editor-tab', (event) => {
        this._showTab($(event.currentTarget).closest('tr'), event.currentTarget.dataset.tab);
      })
      .on('click', '.treehub-ff-tool', (event) => {
        this._format($(event.currentTarget).closest('tr'), event.currentTarget.dataset.format);
      })
      .on('keydown', '.treehub-ff-editor', (event) => {
        if (!(event.metaKey || event.ctrlKey)) return;
        const $form = $(event.currentTarget).closest('tr');
        const previewing = event.currentTarget.classList.contains('treehub-ff-previewing');
        const key = event.key.toLowerCase();
        if (key === 'enter') {
          // Like the primary button: adds to the (private) pending review rather than publishing
          event.preventDefault();
          this._submit($form, true);
        } else if (key === 'p' && event.shiftKey) {
          event.preventDefault();
          this._showTab($form, previewing ? 'write' : 'preview');
        } else if (FULL_FILE_SHORTCUTS[key] && !previewing && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          this._format($form, FULL_FILE_SHORTCUTS[key]);
        }
      });
  }

  _renderHeader(file, headSha, allThreads) {
    const {repo, commits, part, pull} = this._context;
    const outdated = allThreads.length - this._context.threads.length;
    const encodedPath = file.filename.split('/').map(encodeURIComponent).join('/');

    this.$modal.find('.treehub-ff-dialog').attr('aria-label', file.filename);
    this.$modal.find('.treehub-ff-title').text(file.filename).attr('title', file.filename);
    this.$modal
      .find('.treehub-ff-stats')
      .html(
        (file.additions ? `<span class="treehub-ff-additions">+${file.additions}</span>` : '') +
        (file.deletions ? `<span class="treehub-ff-deletions">-${file.deletions}</span>` : '')
      );
    if (file.status !== 'removed') {
      this.$modal
        .find('.treehub-ff-link')
        .attr('href', `/${repo.username}/${repo.reponame}/blob/${headSha}/${encodedPath}`)
        .html(`${octicon('linkExternal', 14)} View file`);
    }
    if (part) {
      const to = part.headSha.slice(0, 7);
      const label = commits.commit
        ? `Commit ${to}`
        : commits.start ? `Commits ${commits.start.slice(0, 7)}..${to}` : `Commits up to ${to}`;
      this.$modal.find('.treehub-ff-commits').text(label);
    }
    // GitHub takes comments on the files that the whole pull request changes
    this.$modal.find('.treehub-ff-dialog').toggleClass('treehub-ff-dialog--readonly', !pull.file);
    if (!pull.file) {
      this._addNotice(
        'This file isn\'t among those the whole pull request changes, so GitHub doesn\'t take comments on it.'
      );
    }
    if (outdated) {
      this._addNotice(`${outdated} outdated ${outdated === 1 ? 'conversation is' : 'conversations are'} not shown.`);
    }
  }

  _addNotice(text) {
    this.$modal.find('.treehub-ff-notice').append($('<div></div>').text(text));
  }

  /**
   * @param {!Object} file
   * @param {?string} content of the file after the changes shown, null if removed or unknown
   * @param {?string} pullContent of the file after all changes of the pull request
   */
  _renderBody(file, content, pullContent) {
    const hunks = parsePatch(file.patch);
    let rows;

    if (content != null && content.indexOf('\u0000') !== -1) {
      rows = [];
      this._addNotice('Binary file not shown.');
    } else if (content != null || file.status === 'removed') {
      const lines = content != null ? splitLines(content) : [];
      rows = this._entireRows(file, lines);
      if (!file.patch && file.status !== 'removed') {
        this._addNotice(
          file.unlisted
            ? 'GitHub\'s API doesn\'t list this file among these changes (only a merge changed it, or they have over ' +
              '300 files), showing its content only.'
            : 'GitHub doesn\'t provide the diff of this file (too large?), showing its content only.'
        );
      }
    } else {
      rows = patchToRows(hunks);
      this._addNotice('Cannot load the entire file, showing the changes only.');
    }

    if (!rows.length) {
      this.$modal.find('.treehub-ff-body').html('<div class="treehub-ff-message">Nothing to show.</div>');
      return;
    }

    if (this._context.part) this._matchPull(rows, content != null || file.status === 'removed', pullContent);

    const threadsByLine = {};
    this._context.threads.forEach((thread) => {
      const key = `${thread.side === 'LEFT' ? 'L' : 'R'}${thread.line}`;
      (threadsByLine[key] = threadsByLine[key] || []).push(thread);
    });

    this._rows = rows;
    this._code = this._highlight(file.filename, content, rows);
    this._runs = changeRuns(rows);
    this._changes = changeBlocks(this._runs);

    const threadRows = [];
    rows.forEach((row, index) => {
      const threads = [
        ...(row.oldNo && row.type !== 'add' && row.type !== 'hunk' ? threadsByLine[`L${row.oldNo}`] || [] : []),
        ...(row.newNo && row.type !== 'del' && row.type !== 'hunk' ? threadsByLine[`R${row.newNo}`] || [] : [])
      ];
      threads.forEach((thread) => threadRows.push($(this._renderThread(thread)).attr('data-at', index)[0]));
    });

    const $body = this.$modal.find('.treehub-ff-body');
    $body.html('<table class="treehub-ff-table"></table>');
    // With lines on one side only, there's nothing to split
    const splittable = rows.some((row) => row.oldNo) && rows.some((row) => row.newNo);
    this.$modal.find('.treehub-ff-layout').prop('hidden', !splittable);
    this._layOut(splittable && this._split, threadRows);
    // Permalinks of the conversations that GitHub left as links (the links stay if the files can't be loaded)
    $body.find('.treehub-ff-comment-body.markdown-body').each((index, el) => {
      this._showSnippets(el).catch(() => {});
    });
    this._selection = null;
    this.$selectionBar = $(
      '<div class="treehub-ff-selection" role="toolbar" aria-label="Selected lines" hidden>' +
      '<span class="treehub-ff-sel-label"></span>' +
      `<button type="button" class="treehub-ff-sel-comment">${octicon('comment', 14)}<span>Comment</span></button>` +
      `<button type="button" class="treehub-ff-sel-copy">${octicon('link', 14)}<span>Copy permalink</span></button>` +
      '<button type="button" class="treehub-ff-sel-clear" aria-label="Clear the selection">' +
      `${octicon('x', 14)}</button>` +
      '</div>'
    ).appendTo($body);

    // Before scrolling: showing the minimap narrows the file, which moves its lines
    this._startMinimap();

    this._startNav();
  }

  /** The rows of an entire file with its changes. Without its diff, its lines before the changes are unknown. */
  _entireRows(file, lines) {
    return file.patch || file.status === 'removed'
      ? mergeFileWithPatch(lines, parsePatch(file.patch))
      : lines.map((text, index) => ({type: 'same', oldNo: null, newNo: index + 1, text}));
  }

  /**
   * Finds the lines shown of some commits' changes in the latest changes of the pull request: comments are placed
   * there, and its conversations are on lines of it.
   * @param {!Array<Object>} rows
   * @param {boolean} entire whether rows are the entire file, else its lines can't be told apart
   * @param {?string} pullContent see _renderBody()
   */
  _matchPull(rows, entire, pullContent) {
    const {pull, threads} = this._context;
    pull.rows = [];
    pull.matches = rows.map(() => -1);
    if (entire && pull.file && (pullContent != null || pull.file.status === 'removed')) {
      pull.rows = this._entireRows(pull.file, pull.file.status === 'removed' ? [] : splitLines(pullContent));
      pull.matches = matchRows(rows, pull.rows);
    }

    // Conversations on the file have no line
    const onLines = threads.filter((thread) => thread.line != null);
    this._context.threads = onLines
      .map((thread) => {
        const found = findThreadLine(thread, rows, pull.rows, pull.matches);
        return found && Object.assign({}, thread, found);
      })
      .filter(Boolean);
    const missing = onLines.length - this._context.threads.length;
    if (missing) {
      this._addNotice(
        `${missing} ${missing === 1 ? 'conversation is' : 'conversations are'} about lines that this version of the ` +
        'file doesn\'t have, and not shown.'
      );
    }
  }

  /**
   * describeRowRange() of rows of the dialog. When it shows some commits only, the target of a comment is the same
   * lines in the latest changes of the pull request: GitHub's API adds comments to a pending review there, whatever
   * commit is shown.
   */
  _describeRange(from, to) {
    const range = describeRowRange(this._rows, from, to);
    const {part, pull} = this._context;
    if (part) range.comment = findCommentTarget(this._rows, from, to, pull.rows, pull.matches);
    return range;
  }

  /**
   * Shows the rows in a unified view or in a split one, where a row of the table has a line of each side.
   * @param {boolean} split
   * @param {!Array<!Element>} extras the conversations and comment forms, after the row in their data-at
   */
  _layOut(split, extras) {
    const table = this.$modal.find('.treehub-ff-table')[0];
    this._isSplit = split;
    table.classList.toggle('treehub-ff-table--split', split);
    this.$modal.find('.treehub-ff-minimap').toggleClass('treehub-ff-minimap--split', split);
    this.$modal.find('.treehub-ff-layout button').each((i, el) => {
      el.setAttribute('aria-pressed', String((el.dataset.layout === 'split') === split));
    });

    const lines = split ? splitRows(this._rows) : this._rows.map((row, index) => ({left: index, right: index}));
    if (split) {
      const digits = String(this._rows.reduce((most, row) => Math.max(most, row.oldNo, row.newNo), 0)).length;
      const columns = `<col style="width: max(40px, calc(${digits}ch + 20px))"><col>`;
      table.innerHTML = `<colgroup>${columns}${columns}</colgroup>` +
        `<tbody>${lines.map((line) => this._renderSplitRow(line)).join('')}</tbody>`;
    } else {
      table.innerHTML =
        `<tbody>${this._rows.map((row, index) => this._renderRow(row, index, this._code[index])).join('')}</tbody>`;
    }

    // The row of the table of each of this._rows, and the last one of each change
    const els = table.tBodies[0].children;
    const lineOf = [];
    lines.forEach(({left, right}, line) => [left, right].forEach((index) => index != null && (lineOf[index] = line)));
    this._rowEls = lineOf.map((line) => els[line]);
    this._changes.forEach((change) => {
      change.end = els[lineOf.slice(change.from, change.to + 1).reduce((most, line) => Math.max(most, line))];
    });

    extras.forEach((el) => {
      const index = +el.dataset.at;
      let last = this._rowEls[index];
      while (last.nextElementSibling && last.nextElementSibling.dataset.at) last = last.nextElementSibling;
      this._placeExtra(el, index);
      last.after(el);
    });
  }

  /** Fits a conversation or a comment form to the layout: across the table, or on the side of its line. */
  _placeExtra(el, index) {
    const deleted = this._rows[index].type === 'del';
    el.dataset.at = index;
    el.firstElementChild.colSpan = this._isSplit ? 4 : 3;
    el.classList.toggle('treehub-ff-on-old', this._isSplit && deleted);
    el.classList.toggle('treehub-ff-on-new', this._isSplit && !deleted);
  }

  /** Changes the layout, and keeps it for the next files. What's in view stays, with its comment forms. */
  _changeLayout(split) {
    if (split === this._isSplit || !this._rowEls) return;
    this._split = split;
    extStore.set(STORE.VIEW_FULL_SPLIT, split);

    const body = this.$modal.find('.treehub-ff-body')[0];
    const {top, bottom} = body.getBoundingClientRect();
    const boundsOf = (index) => this._rowEls[index].getBoundingClientRect();
    const change = this._change;
    const inView = change == null ? null : boundsOf(this._changes[change].from);
    const kept = inView && inView.top >= top && inView.top < bottom
      ? this._changes[change].from
      : Math.max(this._rowEls.findIndex((el) => el.getBoundingClientRect().bottom > top), 0);
    const offset = boundsOf(kept).top;

    this._clearSelection();
    const tableRows = [...this.$modal.find('.treehub-ff-table')[0].tBodies[0].children];
    this._layOut(split, tableRows.filter((el) => el.dataset.at));
    this._markChange(change);
    // First: the minimap narrows the file, which moves its lines
    this._updateMinimap();
    body.scrollTop += boundsOf(kept).top - offset;
    this._updateNav();
  }

  /**
   * The line shown by a row of the table, on a side ("old" or "new") in the split view.
   * @return {?number} index of this._rows, null if the side has no line there
   */
  _indexOfRow(el, side) {
    const index = this._isSplit ? el.dataset[side] : el.dataset.index;
    return index ? +index : null;
  }

  _indexOfCell(cell) {
    return this._indexOfRow(cell.parentElement, cell.classList.contains('treehub-ff-old') ? 'old' : 'new');
  }

  /** The cells of a line: those of its side in the split view, of both sides when it's unchanged. */
  _cellsOf(index) {
    const cells = [...this._rowEls[index].children];
    const {type} = this._rows[index];
    if (!this._isSplit || (type !== 'add' && type !== 'del')) return cells;
    return type === 'del' ? cells.slice(0, 2) : cells.slice(2);
  }

  _renderSplitRow({left, right}) {
    if (left === right && this._rows[left].type === 'hunk') {
      return (
        `<tr class="treehub-ff-row treehub-ff-split treehub-ff-hunk" data-old="${left}" data-new="${left}">` +
        `<td class="treehub-ff-num"></td><td class="treehub-ff-code" colspan="3">${this._code[left]}</td></tr>`
      );
    }
    const cells = (index, side) => {
      if (index == null) {
        return (
          `<td class="treehub-ff-num treehub-ff-${side} treehub-ff-empty"></td>` +
          `<td class="treehub-ff-code treehub-ff-${side} treehub-ff-empty"></td>`
        );
      }
      const row = this._rows[index];
      const classes = `treehub-ff-${side} treehub-ff-${row.type}`;
      return (
        `<td class="treehub-ff-num ${classes}">${(side === 'old' ? row.oldNo : row.newNo) || ''}</td>` +
        `<td class="treehub-ff-code ${classes}">${this._renderCode(row, this._code[index])}</td>`
      );
    };
    return (
      `<tr class="treehub-ff-row treehub-ff-split" data-old="${left ?? ''}" data-new="${right ?? ''}">` +
      `${cells(left, 'old')}${cells(right, 'new')}</tr>`
    );
  }

  _renderRow(row, index, code) {
    if (row.type === 'hunk') {
      return (
        `<tr class="treehub-ff-row treehub-ff-hunk" data-index="${index}">` +
        `<td class="treehub-ff-num" colspan="2"></td><td class="treehub-ff-code">${code}</td></tr>`
      );
    }

    return (
      `<tr class="treehub-ff-row treehub-ff-${row.type}" data-index="${index}">` +
      `<td class="treehub-ff-num">${row.oldNo || ''}</td>` +
      `<td class="treehub-ff-num">${row.newNo || ''}</td>` +
      `<td class="treehub-ff-code">${this._renderCode(row, code)}</td></tr>`
    );
  }

  _renderCode(row, code) {
    const marker = row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' ';
    return (
      '<button type="button" class="treehub-ff-add-comment" aria-label="Add a comment">' +
      `${octicon('plus', 12)}</button>` +
      `<span class="treehub-ff-marker">${marker}</span>${code}`
    );
  }

  _renderThread(thread, {pending = false} = {}) {
    const comments = thread.comments
      .map(
        (comment) =>
          '<div class="treehub-ff-comment">' +
          `<div class="treehub-ff-comment-header"><b>${escapeHtml(comment.author)}</b>` +
          `<span>${timeAgo(comment.createdAt)}</span>` +
          (pending ? '<span class="treehub-ff-badge">Pending</span>' : '') +
          '</div>' +
          // GitHub's rendering when known (sanitized by GitHub), else the text
          (comment.html
            ? `<div class="treehub-ff-comment-body markdown-body">${comment.html}</div>`
            : `<div class="treehub-ff-comment-body">${escapeHtml(comment.body)}</div>`) +
          '</div>'
      )
      .join('');
    const link = thread.url
      ? `<a class="treehub-ff-thread-link" href="${escapeHtml(thread.url)}">View conversation</a>`
      : '';

    return (
      '<tr class="treehub-ff-thread-row"><td>' +
      `<div class="treehub-ff-thread${thread.resolved ? ' treehub-ff-thread--resolved' : ''}">` +
      comments +
      `<div class="treehub-ff-thread-footer">${link}` +
      (thread.resolved ? '<span class="treehub-ff-badge">Resolved</span>' : '') +
      '</div></div></td></tr>'
    );
  }

  /**
   * Shows where the changes and the conversations are in the file, next to it, once the file is rendered. The
   * minimap is the scrollbar of the file: its thumb is the part in view, clicking or dragging it scrolls there.
   */
  _startMinimap() {
    const body = this.$modal.find('.treehub-ff-body')[0];
    const map = this.$modal.find('.treehub-ff-minimap')[0];

    // Lines move when they wrap differently and when conversations, forms or previews come and go
    this._minimapObserver = new window.ResizeObserver(() => this._scheduleMinimap());
    this._minimapObserver.observe(body);
    this._minimapObserver.observe(body.querySelector('.treehub-ff-table'));
    body.addEventListener('scroll', () => {
      this._moveMinimapThumb();
      this._updateNav();
    }, {passive: true});

    // Where the pointer holds the part in view, from its center (null when it doesn't)
    let grab = null;
    const scrollToPointer = (event) => {
      const {top, height} = map.getBoundingClientRect();
      const center = (event.clientY - top - grab) / height;
      body.scrollTop = center * body.scrollHeight - body.clientHeight / 2;
    };
    const release = () => {
      grab = null;
      map.classList.remove('treehub-ff-minimap--dragging');
    };
    map.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault(); // doesn't select text
      const {top, height} = map.getBoundingClientRect();
      const thumb = map.querySelector('.treehub-ff-minimap-thumb').getBoundingClientRect();
      // The thumb moves with the pointer, elsewhere the file scrolls to the pointer
      const onThumb = event.clientY >= thumb.top && event.clientY <= thumb.bottom;
      const center = top + ((body.scrollTop + body.clientHeight / 2) / body.scrollHeight) * height;
      grab = onThumb ? event.clientY - center : 0;
      map.setPointerCapture(event.pointerId);
      map.classList.add('treehub-ff-minimap--dragging');
      scrollToPointer(event);
    });
    map.addEventListener('pointermove', (event) => grab != null && scrollToPointer(event));
    map.addEventListener('pointerup', release);
    map.addEventListener('pointercancel', release);
    map.addEventListener('wheel', (event) => body.scrollBy(0, event.deltaY), {passive: true});

    this._updateMinimap();
  }

  _stopMinimap() {
    if (this._minimapObserver) this._minimapObserver.disconnect();
    if (this._minimapFrame) window.cancelAnimationFrame(this._minimapFrame);
    this._minimapObserver = this._minimapFrame = this._rowEls = this._changes = this._nav = null;
  }

  _scheduleMinimap() {
    if (this._minimapFrame) return;
    this._minimapFrame = window.requestAnimationFrame(() => {
      this._minimapFrame = null;
      this._updateMinimap();
      this._updateNav();
    });
  }

  /**
   * Marks the changes and the conversations where they are in the scrolled height of the file.
   */
  _updateMinimap() {
    if (!this.$modal || !this._rowEls) return;
    const body = this.$modal.find('.treehub-ff-body')[0];
    const map = this.$modal.find('.treehub-ff-minimap')[0];

    // Only for files that don't fit
    const shown = body.scrollHeight > body.clientHeight + 1;
    map.hidden = !shown;
    body.classList.toggle('treehub-ff-body--mapped', shown);
    if (!shown) return;

    const height = body.scrollHeight;
    const origin = body.getBoundingClientRect().top - body.scrollTop;
    const percent = (value) => `${((value / height) * 100).toFixed(3)}%`;
    const marks = document.createDocumentFragment();
    const mark = (kind, first, last) => {
      const top = first.getBoundingClientRect().top - origin;
      const el = document.createElement('i');
      el.className = `treehub-ff-minimap-${kind}`;
      el.style.top = percent(top);
      el.style.height = percent(last.getBoundingClientRect().bottom - origin - top);
      marks.appendChild(el);
    };
    this._runs.forEach((run) => mark(run.type, this._rowEls[run.from], this._rowEls[run.to]));
    body.querySelectorAll('.treehub-ff-thread-row').forEach((row) => mark('thread', row, row));
    map.querySelector('.treehub-ff-minimap-marks').replaceChildren(marks);

    this._moveMinimapThumb();
  }

  /**
   * Puts the thumb of the minimap over the part of the file in view.
   */
  _moveMinimapThumb() {
    if (!this.$modal) return;
    const body = this.$modal.find('.treehub-ff-body')[0];
    const map = this.$modal.find('.treehub-ff-minimap')[0];
    if (map.hidden) return;

    const track = map.clientHeight;
    const size = Math.min(track, Math.max(FULL_FILE_MIN_THUMB, (body.clientHeight / body.scrollHeight) * track));
    // Around the center of the part in view, since the thumb can be higher than it
    const center = ((body.scrollTop + body.clientHeight / 2) / body.scrollHeight) * track;
    const top = Math.min(Math.max(center - size / 2, 0), track - size);
    const thumb = map.querySelector('.treehub-ff-minimap-thumb');
    thumb.style.height = `${size}px`;
    thumb.style.transform = `translateY(${top}px)`;
  }

  /** Shows the buttons to go through the changes of the file, and the first change. */
  _startNav() {
    this._change = null;
    this.$modal.find('.treehub-ff-nav').prop('hidden', false);
    if (this._changes.length) this._showChange(0);
    else this._updateNav();
  }

  /** N and P, Home and End, unless typing. */
  _onNavKey(event) {
    if (!this.$modal || !this._rowEls || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const item = FULL_FILE_NAV.find(([, , , key]) => key.toLowerCase() === String(event.key).toLowerCase());
    if (!item || event.isComposing || $(event.target).is('input, textarea, select, [contenteditable]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this._go(item[0]);
  }

  /** @param {string} target "top", "prev", "next" or "bottom" */
  _go(target) {
    if (!this._nav || this._nav[target] == null) return;
    if (target === 'prev' || target === 'next') {
      this._showChange(this._nav[target]);
      return;
    }
    const body = this.$modal.find('.treehub-ff-body')[0];
    this._markChange(null);
    body.scrollTop = this._nav[target];
    this._updateNav();
  }

  /** Scrolls to a change (index of this._changes), centered if it fits. */
  _showChange(index) {
    const body = this.$modal.find('.treehub-ff-body')[0];
    const {top, bottom} = this._changeBounds(index);
    const above = Math.max((body.clientHeight - (bottom - top)) / 2, FULL_FILE_CHANGE_MARGIN);
    this._markChange(index);
    body.scrollTop += top - body.getBoundingClientRect().top - above;
    this._updateNav();
  }

  /** Marks the change gone to, as several can be in view. */
  _markChange(index) {
    const toggle = (change, marked) => {
      if (change == null) return;
      const {from, to} = this._changes[change];
      this._rowEls.slice(from, to + 1).forEach((el) => el.classList.toggle('treehub-ff-current', marked));
    };
    toggle(this._change, false);
    toggle(index, true);
    this._change = index;
  }

  _changeBounds(index) {
    const {from, end} = this._changes[index];
    return {top: this._rowEls[from].getBoundingClientRect().top, bottom: end.getBoundingClientRect().bottom};
  }

  /**
   * Updates where the buttons go: from the change gone to last while it's in view, else from the part in view.
   */
  _updateNav() {
    if (!this.$modal || !this._rowEls || !this._changes) return;
    const body = this.$modal.find('.treehub-ff-body')[0];
    const view = body.getBoundingClientRect();
    if (this._change != null) {
      const {top, bottom} = this._changeBounds(this._change);
      if (bottom <= view.top || top >= view.bottom) this._markChange(null);
    }

    const count = this._changes.length;
    const end = Math.max(body.scrollHeight - body.clientHeight, 0);
    let prev;
    let next;
    if (this._change != null) {
      prev = this._change - 1;
      next = this._change + 1;
    } else {
      // Here is the top of the view at the top of the file, its bottom at the bottom, and in proportion between: the
      // changes in view at the ends aren't skipped
      const here = view.top + (end ? (body.scrollTop / end) * body.clientHeight : 0);
      next = 0;
      for (let beyond = count; next < beyond;) {
        const middle = (next + beyond) >> 1;
        if (this._changeBounds(middle).top >= here - 1) beyond = middle;
        else next = middle + 1;
      }
      prev = next - 1;
    }

    // Changes (indexes) and scroll positions, null where there's nowhere to go
    this._nav = {
      top: body.scrollTop > 0 ? 0 : null,
      prev: prev >= 0 ? prev : null,
      next: next < count ? next : null,
      bottom: body.scrollTop < end - 1 ? end : null
    };
    const $nav = this.$modal.find('.treehub-ff-nav');
    // Not the disabled property: the focused button would then swallow the keys
    $nav.find('button').each((i, el) => el.setAttribute('aria-disabled', String(this._nav[el.dataset.go] == null)));
    const label = this._change != null
      ? `${this._change + 1} of ${count}`
      : count ? `${count} ${count === 1 ? 'change' : 'changes'}` : '';
    const $count = $nav.find('.treehub-ff-nav-count');
    if ($count.text() !== label) $count.text(label);
  }

  /**
   * Selects rows anchor..focus (indexes of this._rows) and shows the actions on them next to the focus row.
   */
  _select(anchor, focus) {
    this._selection = {anchor, focus};
    const from = Math.min(anchor, focus);
    const to = Math.max(anchor, focus);
    this.$modal.find('.treehub-ff-selected').removeClass('treehub-ff-selected');
    for (let index = from; index <= to; index++) {
      this._cellsOf(index).forEach((cell) => cell.classList.add('treehub-ff-selected'));
    }

    const {text, multiple} = this._rangeLabel(describeRowRange(this._rows, from, to));
    this.$selectionBar.find('.treehub-ff-sel-label').text(`${multiple ? 'Lines' : 'Line'} ${text}`);
    this.$selectionBar.find('.treehub-ff-sel-copy span').text('Copy permalink');

    const body = this.$modal.find('.treehub-ff-body')[0];
    const top = this._rowEls[focus].getBoundingClientRect().bottom - body.getBoundingClientRect().top + body.scrollTop;
    this.$selectionBar.css('top', top + 2).prop('hidden', false);
  }

  _clearSelection() {
    this._selection = null;
    this._dragging = false;
    if (!this.$modal) return;
    this.$modal.find('.treehub-ff-selected').removeClass('treehub-ff-selected');
    if (this.$selectionBar) this.$selectionBar.prop('hidden', true);
  }

  _selectedRange() {
    const {anchor, focus} = this._selection;
    return {from: Math.min(anchor, focus), to: Math.max(anchor, focus)};
  }

  /**
   * Names lines like the diff does: L for the file before the change, R for the file after.
   * @param {!Object} range result of describeRowRange()
   * @return {{text: string, multiple: boolean}} e.g. "R12" or "L4 to R6"
   */
  _rangeLabel({comment, newRange, oldRange}) {
    const name = (side, line) => `${side === 'LEFT' ? 'L' : 'R'}${line}`;
    if (comment) {
      return comment.startLine
        ? {text: `${name(comment.startSide, comment.startLine)} to ${name(comment.side, comment.line)}`, multiple: true}
        : {text: name(comment.side, comment.line), multiple: false};
    }
    const side = newRange ? 'RIGHT' : 'LEFT';
    const {start, end} = newRange || oldRange;
    return start === end
      ? {text: name(side, start), multiple: false}
      : {text: `${name(side, start)} to ${name(side, end)}`, multiple: true};
  }

  _commentOnSelection() {
    if (!this._selection) return;
    const {from, to} = this._selectedRange();
    this.$selectionBar.prop('hidden', true);
    this._openForm(from, to);
  }

  async _copyPermalink($button) {
    if (!this._selection) return;
    const {from, to} = this._selectedRange();
    const $label = $button.find('span');
    try {
      await navigator.clipboard.writeText(await this._permalink(describeRowRange(this._rows, from, to)));
      $label.text('Copied!');
    } catch (err) {
      $label.text('Cannot copy');
    }
    clearTimeout(this._copyTimer);
    this._copyTimer = setTimeout(() => $label.text('Copy permalink'), 2000);
  }

  /**
   * Returns the link to the lines of a range in the file at a commit, which GitHub renders as a code snippet.
   * @param {!Object} range result of describeRowRange()
   * @param {{token: string=, explained: boolean=}=} opts the access token to ask GitHub with, when it isn't
   *   TreeHub's (a comment form's own, _askToken), and whether the caller explains a refusal itself (GitHub._api)
   * @return {!Promise<string>}
   */
  async _permalink(range, {token = this._context.token, explained = false} = {}) {
    const {repo, file, headSha, part} = this._context;
    if (range.newRange) return this._blobUrl(headSha, file.filename, range.newRange);

    // Deleted lines only: they are in the file before the change, at the commit the changes start from
    if (part) return this._blobUrl(part.baseSha, file.previous_filename || file.filename, range.oldRange);
    const pull = await this.adapter.getPullRequest(repo, repo.pullNumber, token, {explained});
    const base = await this.adapter.getMergeBase(repo, token, pull.base.sha, headSha, {explained});
    return this._blobUrl(base, file.previous_filename || file.filename, range.oldRange);
  }

  _blobUrl(sha, path, {start, end}) {
    const {repo} = this._context;
    const encodedPath = path.split('/').map(encodeURIComponent).join('/');
    const lines = start === end ? `L${start}` : `L${start}-L${end}`;
    return `${location.origin}/${repo.username}/${repo.reponame}/blob/${sha}/${encodedPath}#${lines}`;
  }

  /**
   * Opens a comment form for rows from..to (indexes of this._rows), after the last one and its conversations.
   */
  async _openForm(from, to) {
    const {token, part, pull} = this._context;
    if (!pull.file) return;

    let $anchor = $(this._rowEls[to]);
    while ($anchor.next().is('.treehub-ff-thread-row, .treehub-ff-form-row')) {
      const $next = $anchor.next();
      if ($next.is('.treehub-ff-form-row') && +$next.attr('data-from') === from && +$next.attr('data-to') === to) {
        $next.find('textarea').focus();
        return;
      }
      $anchor = $next;
    }

    // GitHub only accepts line comments on lines of one hunk of the diff, others are posted as file comments
    const range = this._describeRange(from, to);
    // Named as shown, wherever the comment goes
    const {text, multiple} = this._rangeLabel(describeRowRange(this._rows, from, to));
    let title = `Comment on ${multiple ? 'lines' : 'line'} ${text}`;
    if (!range.comment) {
      const diff = part ? 'the latest diff of the pull request' : 'the diff';
      title += multiple
        ? ` · these lines aren't all in one hunk of ${diff}, it will be posted as a file comment linking to them`
        : ` · this line isn't part of ${diff}, it will be posted as a file comment linking to it`;
    }

    const $form = $(
      `<tr class="treehub-ff-form-row" data-from="${from}" data-to="${to}">` +
      '<td><div class="treehub-ff-form">' +
      '<div class="treehub-ff-form-title"></div>' +
      this._renderEditor(this._canSuggest(range)) +
      '<div class="treehub-ff-form-error"></div>' +
      '<div class="treehub-ff-form-actions">' +
      '<button type="button" class="btn btn-sm treehub-ff-cancel">Cancel</button>' +
      '<button type="button" class="btn btn-sm treehub-ff-single">Add single comment</button>' +
      '<button type="button" class="btn btn-sm btn-primary treehub-ff-review">Start a review</button>' +
      '</div></div></td></tr>'
    );
    $form.data('range', range).find('.treehub-ff-form-title').text(title);
    this._placeExtra($form[0], to);
    $anchor.after($form);
    $form.find('textarea').focus();

    if (!token) {
      this._askToken($form, 'Commenting requires a GitHub access token: sign in to TreeHub, or use a personal one.');
      $form.find('textarea').focus();
      return;
    }

    this._context.pendingReview =
      this._context.pendingReview || this.adapter.getPendingReview(this._context.repo, token).catch(() => null);
    if (await this._context.pendingReview) {
      $form.find('.treehub-ff-review').text('Add review comment');
    }
  }

  /**
   * Removes a comment form (or replaces it), and the selection of its lines.
   */
  _removeForm($form, $replacement) {
    const selection = this._selection && this._selectedRange();
    if (selection && selection.from === +$form.attr('data-from') && selection.to === +$form.attr('data-to')) {
      this._clearSelection();
    }
    if ($replacement) {
      this._placeExtra($replacement[0], +$form.attr('data-to'));
      $form.replaceWith($replacement);
    } else {
      $form.remove();
    }
  }

  async _submit($form, asReview) {
    const text = $form.find('textarea').val().trim();
    if (!text || $form.hasClass('treehub-ff-form--busy')) return;

    const {repo, pull} = this._context;
    // A personal access token, asked for after GitHub refused the comment (_askToken), else TreeHub's token
    const $ownToken = $form.find('.treehub-ff-token');
    const ownToken = ($ownToken.val() || '').trim();
    let token = ownToken || this._context.token;
    if (!token) {
      // Signed in since the dialog opened?
      token = this._context.token = await treehub.getAccessToken();
      if (!token) return void $ownToken.focus();
      if ($form.hasClass('treehub-ff-form--busy')) return;
    }

    const range = $form.data('range');
    const $controls = $form.find('button, .treehub-ff-token').prop('disabled', true);
    // What Enter does in the token field: the same again
    $form.data('asReview', asReview).addClass('treehub-ff-form--busy');
    if (!ownToken) $form.find('.treehub-ff-form-error').empty();

    try {
      // With the token of this attempt: TreeHub's may be the one GitHub refuses
      const body = await this._commentBody($form, text, {token, explained: true});
      const comment = Object.assign({path: pull.file.filename, body, commitId: pull.headSha}, range.comment);
      const result = await this.adapter.addReviewComment(repo, token, comment, asReview);
      if (ownToken) await this._keepToken(ownToken);
      if (asReview) {
        this._context.pendingReview = Promise.resolve(true);
        this.$modal.find('.treehub-ff-review').text('Add review comment');
      }

      // As GitHub renders it: from GitHub's answer, else rendered like the preview
      const html = await this._renderComment($form, body, result.html).catch(() => result.html || null);
      const thread = {
        url: result.pending ? null : `/${repo.username}/${repo.reponame}/pull/${repo.pullNumber}/files#r${result.id}`,
        resolved: false,
        comments: [{author: result.author || 'You', body: comment.body, html, createdAt: new Date().toISOString()}]
      };
      this._removeForm($form, $(this._renderThread(thread, {pending: result.pending})));

      // Refresh comments in the sidebar
      this.adapter.invalidatePullRequestChanges(repo);
      $(document).trigger(EVENT.LOC_CHANGE, true);
    } catch (err) {
      $controls.prop('disabled', false);
      $form.removeClass('treehub-ff-form--busy');
      // Another token can fix a refusal, e.g. of an organization that restricts TreeHub's sign-in
      const refusal = describeCommentRefusal(err);
      if (refusal) {
        this._askToken($form, refusal);
        this._offerApproval($form, err);
      } else $form.find('.treehub-ff-form-error').text(this._describeError(err));
    }
  }

  /**
   * Explains in a comment form why GitHub wants another access token, and asks for a personal one: the form then
   * comments with it (_submit), and TreeHub keeps it once GitHub accepts it. Asked here because the settings are
   * out of reach behind the dialog, and closing it loses the comment.
   */
  _askToken($form, reason) {
    const $error = $form.find('.treehub-ff-form-error').html(
      '<p class="treehub-ff-token-reason"></p>' +
      '<div class="treehub-ff-token-ask">' +
      '<label>Comment with a personal access token' +
      '<input type="text" class="form-control treehub-ff-token" autocomplete="off" spellcheck="false" ' +
      'placeholder="Paste a token, then add the comment again"></label>' +
      `<p><a href="${escapeHtml(this.adapter.getCreateTokenUrl())}" target="_blank" rel="noopener">Create a ` +
      'token</a> (classic, with the <code>repo</code> or <code>public_repo</code> scope). TreeHub keeps it in its ' +
      'settings once GitHub accepts it, and uses it for GitHub in place of your sign-in.</p>' +
      '</div>'
    );
    $error.find('.treehub-ff-token-reason').text(reason);
    $error.find('.treehub-ff-token').focus();
  }

  /**
   * Adds to the token panel of a comment form the other way out of an organization that restricts TreeHub's sign-in:
   * asking its owners to approve TreeHub, on the page of the GitHub settings that the background worker knows
   * (credentials.ts). Only the owners can lift this restriction, neither TreeHub nor the user.
   */
  async _offerApproval($form, err) {
    const message = (err && err.apiMessage) || '';
    if (!/OAuth App access restrictions/i.test(message)) return;

    const response = {service: 'github', status: 403, method: 'POST', url: 'https://api.github.com/graphql', message};
    const problem = await sendToBackground({type: 'treehub:explainCredentials', response, source: 'signin'})
      .catch(() => null);
    const link = problem && (problem.actions || []).find((action) => action.href);
    const $ask = $form.find('.treehub-ff-token-ask');
    if (!link || !$ask.length || $ask.find('.treehub-ff-approval').length) return;

    $ask.append(
      $('<p class="treehub-ff-approval">Or ask the owners of the organization to approve TreeHub\'s sign-in: </p>')
        .append($('<a target="_blank" rel="noopener"></a>').attr('href', link.href).text(link.label))
        .append('.')
    );
  }

  /**
   * Keeps a personal access token that GitHub accepted for a comment: in the settings, where it takes over from the
   * sign-in for GitHub (treehub.getAccessToken).
   */
  async _keepToken(token) {
    this._context.token = token;
    await extStore.set(STORE.TOKEN, token);
    // The other forms don't need to ask anymore
    this.$modal.find('.treehub-ff-token').closest('.treehub-ff-form-error').empty();
    this._addNotice('TreeHub now uses your personal access token for GitHub. You can change it in the settings.');
  }

  /**
   * The comment editor, like GitHub's: Write and Preview tabs, and a formatting toolbar.
   * @param {boolean} suggest whether to offer to suggest changes to the lines
   */
  _renderEditor(suggest) {
    const tools = FULL_FILE_TOOLS.concat(suggest ? [null, ['suggestion', 'fileDiff', 'Insert a suggestion']] : [])
      .map((tool) => {
        if (!tool) return '<span class="treehub-ff-toolbar-sep"></span>';
        const [format, icon, label, key] = tool;
        const title = key ? `${label} (${FULL_FILE_MOD}${key.toUpperCase()})` : label;
        return (
          `<button type="button" class="treehub-ff-tool" data-format="${format}" aria-label="${label}" ` +
          `title="${title}">${octicon(icon)}</button>`
        );
      })
      .join('');
    return (
      '<div class="treehub-ff-editor">' +
      '<div class="treehub-ff-editor-head">' +
      '<div class="treehub-ff-editor-tabs" role="tablist">' +
      '<button type="button" role="tab" class="treehub-ff-editor-tab selected" data-tab="write" ' +
      'aria-selected="true">Write</button>' +
      '<button type="button" role="tab" class="treehub-ff-editor-tab" data-tab="preview" aria-selected="false" ' +
      `title="Preview (${FULL_FILE_MOD}Shift+P)">Preview</button>` +
      '</div>' +
      `<div class="treehub-ff-toolbar" role="toolbar" aria-label="Formatting">${tools}</div>` +
      '</div>' +
      '<textarea class="form-control" rows="4" placeholder="Leave a comment"></textarea>' +
      '<div class="treehub-ff-preview markdown-body" hidden></div>' +
      `<div class="treehub-ff-editor-foot">${octicon('markdown')}<span>Markdown is supported</span></div>` +
      '</div>'
    );
  }

  /** GitHub suggests changes to lines of the file after the change, in the diff. */
  _canSuggest(range) {
    const target = range.comment;
    return !!target && target.side === 'RIGHT' && (!target.startLine || target.startSide === 'RIGHT');
  }

  /** Applies a format of the toolbar to the selection of the form's text. */
  _format($form, format) {
    if ($form.find('.treehub-ff-editor').hasClass('treehub-ff-previewing')) this._showTab($form, 'write');
    const textarea = $form.find('textarea')[0];
    const suggestion = format === 'suggestion'
      ? this._suggestedRows($form).map((index) => this._rows[index].text).join('\n')
      : undefined;
    const edit = formatMarkdown(textarea.value, textarea.selectionStart, textarea.selectionEnd, format, suggestion);

    textarea.focus();
    textarea.setSelectionRange(edit.from, edit.to);
    // As if typed, so that the browser can undo it
    document.execCommand(edit.text ? 'insertText' : 'delete', false, edit.text);
    textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
  }

  /** Shows the Write or the Preview tab of a form's editor. */
  async _showTab($form, tab) {
    const $editor = $form.find('.treehub-ff-editor');
    const previewing = tab === 'preview';
    $editor.toggleClass('treehub-ff-previewing', previewing);
    $editor.find('.treehub-ff-editor-tab').each((index, el) => {
      el.classList.toggle('selected', el.dataset.tab === tab);
      el.setAttribute('aria-selected', String(el.dataset.tab === tab));
    });

    const $textarea = $editor.find('textarea');
    const $preview = $editor.find('.treehub-ff-preview');
    if (!previewing) {
      $preview.prop('hidden', true);
      $textarea.prop('hidden', false).focus();
      return;
    }

    // Same height as the text, so that the page doesn't jump
    $preview.css('min-height', $textarea.outerHeight());
    $textarea.prop('hidden', true);
    $preview.prop('hidden', false);
    $editor.find('.treehub-ff-editor-tab[data-tab="preview"]').focus();

    const text = $textarea.val();
    if (!text.trim()) {
      $preview.html('<p class="treehub-ff-preview-note">Nothing to preview</p>');
      return;
    }
    $preview.html('<p class="treehub-ff-preview-note">Loading preview…</p>');
    try {
      const html = await this._renderComment($form, await this._commentBody($form, text));
      // Unless the user went back to writing meanwhile
      if ($editor.hasClass('treehub-ff-previewing') && $textarea.val() === text) $preview.html(html);
    } catch (err) {
      $preview.empty().append($('<p class="treehub-ff-preview-note treehub-ff-preview-error"></p>').text(
        `Cannot preview: ${this._describeError(err)}`
      ));
    }
  }

  /**
   * GitHub's rendering of Markdown in this repository, remembered for the last texts (e.g. switching tabs).
   * @return {!Promise<string>}
   */
  _renderMarkdown(text) {
    const {repo, token} = this._context;
    // References such as #12 depend on the repository
    const key = `${repo.username}/${repo.reponame}\n${text}`;
    this._markdownCache = this._markdownCache || new Map();
    return rememberLast(this._markdownCache, key, () => this.adapter.renderMarkdown(repo, token, text), 20);
  }

  /**
   * The comment of a form as it's posted. Comments on other lines than those of one hunk are posted on the file,
   * starting with the permalink to their lines, which GitHub shows as a snippet (unless the text links to them).
   * @param {{token: string=, explained: boolean=}=} opts see _permalink()
   * @return {!Promise<string>}
   */
  async _commentBody($form, text, opts) {
    const range = $form.data('range');
    if (range.comment) return text;
    const permalink = await this._permalink(range, opts);
    return text.includes(permalink) ? text : `${permalink}\n\n${text}`;
  }

  /**
   * Renders a form's comment as GitHub shows it: Markdown rendered by GitHub, with suggestions and code snippets.
   * @param {string} body
   * @param {?string=} html GitHub's rendering of the comment, if known
   * @return {!Promise<string>}
   */
  async _renderComment($form, body, html) {
    // A template doesn't load or run anything of its content
    const template = document.createElement('template');
    template.innerHTML = html || (await this._renderMarkdown(body));
    this._showSuggestions(template.content, $form);
    await this._showSnippets(template.content);
    return template.innerHTML;
  }

  /**
   * Shows permalinks to lines of this repository as GitHub does in comments: as snippets of the code. GitHub leaves
   * them as links in some renderings (e.g. of its Markdown API for some tokens). Like GitHub, only bare links, not
   * [text](link).
   * @param {!Node} root rendered comments
   * @return {!Promise}
   */
  async _showSnippets(root) {
    const decode = (url) => {
      try {
        return decodeURI(url);
      } catch (err) {
        return url;
      }
    };
    const links = [...root.querySelectorAll('a[href]')]
      .map((link) => ({link, url: link.getAttribute('href')}))
      .filter(({link, url}) => decode(url) === decode(link.textContent.trim()))
      .map(({link, url}) => ({link, url, permalink: parsePermalink(url, this._context.repo)}))
      .filter(({permalink}) => permalink);

    await Promise.all(
      links.map(async ({link, url, permalink}) => {
        const content = await this._fileAt(permalink.sha, permalink.path).catch(() => null);
        const snippet = content != null && this._renderSnippet(url, permalink, content);
        if (snippet) replaceWithBlock(link, snippet);
      })
    );
  }

  /**
   * GitHub's snippet of lines of a file (with its markup, so that it looks like in posted comments).
   * @return {?Element} null if the file doesn't have the lines
   */
  _renderSnippet(url, {sha, path, start, end}, content) {
    const {repo} = this._context;
    const lines = splitLines(content);
    if (start > lines.length || content.indexOf('\u0000') !== -1) return null;
    const rows = lines.slice(start - 1, end).map((text) => ({type: 'same', newNo: null, text}));
    const code = this._highlight(path, null, rows);
    const last = start + rows.length - 1;

    const snippet = document.createElement('div');
    snippet.className = 'Box Box--condensed my-2 treehub-ff-snippet';
    snippet.innerHTML =
      '<div class="Box-header f6">' +
      `<p class="mb-0 text-bold"><a href="${escapeHtml(url)}">${escapeHtml(`${repo.reponame}/${path}`)}</a></p>` +
      `<p class="mb-0 color-fg-muted">${start === last ? `Line ${start}` : `Lines ${start} to ${last}`} in ` +
      `<a class="commit-tease-sha Link--inTextBlock" href="/${repo.username}/${repo.reponame}/commit/${sha}">` +
      `${sha.slice(0, 7)}</a></p>` +
      '</div>' +
      '<div class="Box-body p-0 blob-wrapper blob-wrapper-embedded data">' +
      '<table class="highlight tab-size mb-0" data-tab-size="8"><tbody>' +
      rows
        .map(
          (row, i) =>
            '<tr class="border-0">' +
            `<td class="blob-num border-0 px-3 py-0 color-bg-default" data-line-number="${start + i}"></td>` +
            `<td class="blob-code blob-code-inner border-0 px-3 py-0 color-bg-default">${code[i]}</td></tr>`
        )
        .join('') +
      '</tbody></table></div>';
    return snippet;
  }

  /**
   * A file of this repository at a commit, remembered for the last ones.
   * @return {!Promise<string>}
   */
  _fileAt(sha, path) {
    const {repo, token, file, headSha, content} = this._context;
    if (sha === headSha && path === file.filename && content != null) return Promise.resolve(content);
    this._fileCache = this._fileCache || new Map();
    const key = `${repo.username}/${repo.reponame}\n${sha}\n${path}`;
    return rememberLast(this._fileCache, key, () => this.adapter.getFileContent(repo, token, path, sha), 5);
  }

  /**
   * The rows a suggestion of a form replaces: its lines of the file after the change.
   * @return {!Array<number>} indexes of this._rows
   */
  _suggestedRows($form) {
    const indexes = [];
    for (let index = +$form.attr('data-from'); index <= +$form.attr('data-to'); index++) {
      const {type} = this._rows[index];
      if (type !== 'del' && type !== 'hunk') indexes.push(index);
    }
    return indexes;
  }

  /**
   * Shows the suggestions of a form's rendered comment as GitHub does: its lines replaced by the suggested
   * ones. GitHub's Markdown API renders them as code blocks.
   * @param {!Node} root the rendered comment
   */
  _showSuggestions(root, $form) {
    const blocks = root.querySelectorAll('pre[lang="suggestion"]');
    if (!blocks.length || !this._canSuggest($form.data('range'))) return;
    const indexes = this._suggestedRows($form);
    if (!indexes.length) return;
    const firstLine = this._rows[indexes[0]].newNo;
    const row = (type, line, code) =>
      `<tr class="treehub-ff-${type}"><td class="treehub-ff-num">${line}</td><td class="treehub-ff-code">` +
      `<span class="treehub-ff-marker">${type === 'add' ? '+' : '-'}</span>${code}</td></tr>`;

    blocks.forEach((pre) => {
      // No line removes the lines
      const text = pre.textContent;
      const lines = text ? text.replace(/\n$/, '').split('\n') : [];
      const code = this._highlight(
        this._context.file.filename,
        null,
        lines.map((line) => ({type: 'add', text: line}))
      );
      const $block = $(
        '<div class="treehub-ff-suggestion"><div class="treehub-ff-suggestion-title">Suggested change</div>' +
        '<table class="treehub-ff-table"><tbody>' +
        indexes.map((index) => row('del', this._rows[index].newNo, this._code[index])).join('') +
        lines.map((line, i) => row('add', firstLine + i, code[i])).join('') +
        '</tbody></table></div>'
      );
      pre.replaceWith($block[0]);
    });
  }

  /** Describes why a comment couldn't be added, other than a refusal of the token (describeCommentRefusal). */
  _describeError(err) {
    const details = (err.details || []).map((detail) => (typeof detail === 'string' ? detail : detail.message));
    const message = [err.apiMessage || stripTags(err.message), ...details].filter(Boolean).join(': ');
    return message || 'Cannot add the comment.';
  }

  /**
   * Returns the HTML of each row's code, syntax-highlighted when the language is supported.
   */
  _highlight(path, content, rows) {
    const escaped = rows.map((row) => escapeHtml(row.text));
    const hljs = loadHighlighter();
    const language = hljs && this._getLanguage(hljs, path);
    if (!language) return escaped;

    const highlight = (text) => splitHtmlLines(hljs.highlight(text, {language, ignoreIllegals: true}).value);

    try {
      // Highlight the whole new file at once so that multi-line constructs are colored correctly
      const newLines = content != null && content.length <= FULL_FILE_MAX_HIGHLIGHT ? highlight(content) : null;
      const result = escaped.slice();
      const blocks = [];
      let block = null;

      rows.forEach((row, index) => {
        if (row.type === 'hunk') {
          block = null;
        } else if (row.type !== 'del' && newLines) {
          if (newLines[row.newNo - 1] != null) result[index] = newLines[row.newNo - 1];
          block = null;
        } else {
          // Deleted lines (and new lines when the file isn't available) are highlighted by block
          const kind = row.type === 'del' ? 'del' : 'new';
          if (!block || block.kind !== kind) blocks.push((block = {kind, indexes: []}));
          block.indexes.push(index);
        }
      });

      blocks.forEach(({indexes}) => {
        if (indexes.reduce((size, i) => size + rows[i].text.length, 0) > FULL_FILE_MAX_HIGHLIGHT) return;
        const lines = highlight(indexes.map((i) => rows[i].text).join('\n'));
        indexes.forEach((rowIndex, i) => {
          if (lines[i] != null) result[rowIndex] = lines[i];
        });
      });

      return result;
    } catch (err) {
      return escaped;
    }
  }

  _getLanguage(hljs, path) {
    const name = path.split('/').pop().toLowerCase();
    if (FULL_FILE_LANGUAGES[name] && hljs.getLanguage(FULL_FILE_LANGUAGES[name])) return FULL_FILE_LANGUAGES[name];

    const ext = (name.match(/\.([^.]+)$/) || [])[1];
    return ext && hljs.getLanguage(ext) ? ext : null;
  }
}

/**
 * Puts a block in place of an element. In a paragraph, the block ends the paragraph and the rest of it follows in
 * another one, as when parsing HTML (a paragraph can't contain blocks), like GitHub's snippets of permalinks.
 */
function replaceWithBlock(element, block) {
  const paragraph = element.parentElement && element.parentElement.closest('p');
  if (!paragraph) {
    element.replaceWith(block);
    return;
  }
  const rest = paragraph.ownerDocument.createRange();
  rest.setStartAfter(element);
  rest.setEnd(paragraph, paragraph.childNodes.length);
  const after = paragraph.cloneNode(false);
  after.append(rest.extractContents());
  element.remove();
  paragraph.after(block, after);
}

/**
 * Remembers the last promises of a loader by key, not the failed ones.
 * @param {!Map<string, !Promise>} cache
 * @param {string} key
 * @param {function(): !Promise} load
 * @param {number} size how many to remember
 * @return {!Promise}
 */
function rememberLast(cache, key, load, size) {
  if (!cache.has(key)) {
    const promise = load();
    cache.set(key, promise);
    promise.catch(() => cache.get(key) === promise && cache.delete(key));
    if (cache.size > size) cache.delete(cache.keys().next().value);
  }
  return cache.get(key);
}

/**
 * Loads highlight.js on demand, it's only needed when showing an entire file.
 * @return {?Object} hljs
 */
function loadHighlighter() {
  if (!window.hljs && typeof window['highlight.js'] === 'function') {
    try {
      window['highlight.js']();
      window.hljs.registerLanguage('protobuf', protobufLanguage);
    } catch (ignored) {}
  }
  return window.hljs || null;
}
