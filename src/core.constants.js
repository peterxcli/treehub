const NODE_PREFIX = 'treehub';
const ADDON_CLASS = 'treehub';
const SHOW_CLASS = 'treehub-show';
const PINNED_CLASS = 'treehub-pinned';
const DOCK_RIGHT_CLASS = 'treehub-dock-right';
const VIEWED_CLASS = 'treehub-viewed';

const STORE = {
  TOKEN: 'treehub.token',
  HOVEROPEN: 'treehub.hover_open',
  PR: 'treehub.prdiff_shown',
  COMMENTS: 'treehub.pr_comments_shown',
  VIEW_FULL: 'treehub.pr_view_full',
  VIEW_FULL_SPLIT: 'treehub.pr_view_full_split',
  PR_FILTER: 'treehub.pr_filter',
  DOCK: 'treehub.sidebar_dock',
  HOTKEYS: 'treehub.hotkeys',
  ICONS: 'treehub.icons',
  LAZYLOAD: 'treehub.lazyload',
  POPUP: 'treehub.popup_shown',
  WIDTH: 'treehub.sidebar_width',
  SHOWN: 'treehub.sidebar_shown',
  PINNED: 'treehub.sidebar_pinned',
  HUGE_REPOS: 'treehub.huge_repos',
  // Pull requests the user comments on join the review queue (view.comment-watch.js)
  AUTO_QUEUE: 'treehub.auto_queue'
};

const DEFAULTS = {
  TOKEN: '',
  HOVEROPEN: true,
  PR: true,
  COMMENTS: true,
  VIEW_FULL: true,
  VIEW_FULL_SPLIT: false,
  PR_FILTER: 'all',
  DOCK: 'left',
  LAZYLOAD: false,
  HOTKEYS: '⌘+⇧+s, ⌃+⇧+s',
  ICONS: true,
  POPUP: false,
  WIDTH: 232,
  SHOWN: false,
  PINNED: false,
  HUGE_REPOS: {},
  AUTO_QUEUE: true
};

const EVENT = {
  TOGGLE: 'treehub:toggle',
  TOGGLE_PIN: 'treehub:pin',
  LOC_CHANGE: 'treehub:location',
  LAYOUT_CHANGE: 'treehub:layout',
  REQ_START: 'treehub:start',
  REQ_END: 'treehub:end',
  STORE_CHANGE: 'treehub:storeChange',
  VIEW_READY: 'treehub:ready',
  VIEW_CLOSE: 'treehub:close',
  VIEW_SHOW: 'treehub:show',
  FETCH_ERROR: 'treehub:error',
  SIDEBAR_HTML_INSERTED: 'treehub:sidebarHtmlInserted',
  REPO_LOADED: 'treehub:repoLoaded',
  VIEWED_CHANGE: 'treehub:viewedChange',
  OPEN_SETTINGS: 'treehub:openSettings',
  CREDENTIAL_PROBLEM: 'treehub:credentialProblem'
};

window.STORE = STORE;
window.DEFAULTS = DEFAULTS;
window.EVENT = EVENT;
