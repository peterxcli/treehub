// What the background worker does for bookmarks and the review queue. The worker is the only writer of the
// shared state (lib/storage.ts), a copy of what the backend keeps, which every open page shows.
// - The queue follows GitHub like a replica follows a log: each pull reads what changed since the last one of any
//   browser, then saves it on the backend together with how far it read (see pull).
// - Changes of the user are optimistic: the copy changes at once, and is put right if the backend refuses. They are
//   made again when another browser changed the item meanwhile (see changeItem).
// - The user's activity on GitHub is read along with the queue, and saved on the backend (see pullActivity). So is
//   the progress of their goals (see pullGoals). What a sprint plan links to is read when the dashboard shows it
//   (see pullSprint).
import {applyDetails, detailRequests, eventKey, fitEntry, readEvents, type ActivityEntry, type GitHubEvent} from './activity.ts';
import * as api from './api.ts';
import {ApiError, ConflictError} from './api.ts';
import {signIn as authorize} from './auth.ts';
import {
  explainCredentialProblem,
  pastHalfLife,
  readSession,
  sessionNeedsRefresh,
  tokenFingerprint,
  type CredentialInfo,
  type CredentialProblem,
  type ResponseInfo
} from './credentials.ts';
import {
  GitHubError,
  chunk,
  fetchActivityDetails,
  fetchAsked,
  fetchEvents,
  fetchLinks,
  fetchLog,
  fetchProgress,
  fetchPullRequests,
  fetchRepos,
  fetchViewerActivity
} from './github.ts';
import {isFresh, issuesFor, linkedOf, refsFor, signOf, siteOf, type Goals, type Issues, type JiraIssue, type Linked, type Plan} from './goals.ts';
import {jiraAccess, readSite} from './jira.ts';
import {isFreshSprint, type SprintPlan, type SprintPlanInfo} from './sprints.ts';
import {
  knownOf,
  needsAttention,
  needsReviewAgain,
  prKey,
  shouldRead,
  stateToSave,
  type FinishedRef,
  type PRRef
} from './status.ts';
import {
  KEYS,
  load,
  personalToken,
  save,
  type Account,
  type ActivitySeen,
  type ActivityStatus,
  type Auth,
  type BookmarkEntry,
  type HistoryEntry,
  type HistorySettings,
  type Hub,
  type QueueEntry,
  type RefreshFailure,
  type RepoDetails,
  type TokenSeen
} from './storage.ts';

const REPO_TTL_MS = 30 * 60 * 1000;
// Records that GitHub accepted a token at most this often (unless its scopes change)
const TOKEN_SEEN_THROTTLE_MS = 10 * 60 * 1000;
// Viewing the same page again within this time isn't recorded again
const VIEW_THROTTLE_MS = 60 * 1000;
// While the history is paused, views aren't sent; asks again after this time (it may be resumed elsewhere)
const PAUSED_RECHECK_MS = 30 * 60 * 1000;
// Visiting a pull request again within this time does not record another visit.
const SEEN_THROTTLE_MS = 30 * 1000;
// GitHub's search may find a change only some time after it: each pull goes back this much further
const SEARCH_LAG_MS = 10 * 60 * 1000;
// A change gives up once other browsers changed the item this many times meanwhile
const MAX_CONFLICTS = 5;
// GitHub tells what a user did in the last 30 days, in 3 pages at most
const ACTIVITY_MS = 30 * 24 * 60 * 60 * 1000;
const EVENT_PAGES = 3;
// The events come the latest first, more or less: the pages after one that ends with this many known events have
// nothing new
const KNOWN_EVENTS = 30;
// How many entries and events this browser remembers it read: more than GitHub tells of
const MAX_SEEN = 1000;

const now = () => new Date().toISOString();
const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const sameLogin = (a: Auth | undefined, login: string) => !!a && a.account.login.toLowerCase() === login.toLowerCase();

// Read-modify-write updates of the stored state run one at a time. Tasks must not call exclusive() again.
let tail: Promise<unknown> = Promise.resolve();
function exclusive<T>(task: () => Promise<T>): Promise<T> {
  const run = tail.then(task, task);
  tail = run.catch(() => undefined);
  return run;
}

// Bumped by every local change of the hub, so that a listing fetched before the change does not undo it.
let hubVersion = 0;

async function requireAuth(): Promise<Auth> {
  const {auth} = await load();
  if (!auth) throw new ApiError(401, 'login_required', 'Sign in with GitHub to use bookmarks and the review queue.');

  // An expired session can't work anymore: sign out now and explain why, rather than wait for the server to refuse it
  const session = readSession(auth.session);
  if (session && session.expiresAt && Date.parse(session.expiresAt) <= Date.now()) {
    const problem = explainCredentialProblem(
      {service: 'treehub', status: 401, label: 'Checking your TreeHub sign-in'},
      {source: 'signin', login: auth.account.login, session: auth.session}
    );
    await clearAccount(problem);
    throw Object.assign(new ApiError(401, 'login_required', problem ? problem.title : 'Your TreeHub sign-in expired.'), {
      problem
    });
  }
  return renewSession(auth);
}

// The exchange of a session under way, if any
let renewing: Promise<Auth> | null = null;

/**
 * Exchanges a session past half its lifetime for a new one (valid 30 days from then), so that using TreeHub keeps
 * the user signed in. Not called within exclusive().
 */
function renewSession(auth: Auth): Promise<Auth> {
  if (!sessionNeedsRefresh(auth.session)) return Promise.resolve(auth);
  renewing =
    renewing ||
    (async () => {
      try {
        const session = await api.refreshSession(auth.session);
        return await exclusive(async () => {
          const {auth: current} = await load();
          // Signed out, or in again, meanwhile: that stands
          if (!current || current.session !== auth.session) return current || auth;
          const renewed = {...current, session};
          await save({auth: renewed});
          return renewed;
        });
      } catch {
        // The session is valid until it expires; the next request tries again (and one it doesn't allow anymore is
        // refused by the server, which signs out with the reason)
        return auth;
      } finally {
        renewing = null;
      }
    })();
  return renewing;
}

/** The token used to read GitHub: the one from signing in (renewed if due), else the one of the sidebar settings. */
async function githubToken(auth: Auth): Promise<string | undefined> {
  return (await renewGitHubToken(auth)).githubToken || (await personalToken());
}

/** The GitHub token from signing in, renewed if due, for the pages (src/core.api.js); null when signed out. */
export async function currentGitHubToken(): Promise<string | null> {
  const {auth} = await load();
  return (auth && (await renewGitHubToken(auth)).githubToken) || null;
}

// The renewal of the GitHub token under way, if any
let renewingGitHub: Promise<Auth> | null = null;

/**
 * Renews the GitHub token from signing in once past half its lifetime (also once expired), with its refresh token,
 * through the TreeHub server: GitHub OAuth Apps can make their tokens expire after 8 hours. Not called within
 * exclusive().
 */
function renewGitHubToken(auth: Auth): Promise<Auth> {
  const {githubRefreshToken, githubTokenExpiresAt, githubRefreshTokenExpiresAt} = auth;
  const due =
    githubRefreshToken &&
    githubTokenExpiresAt &&
    pastHalfLife(auth.githubTokenIssuedAt || auth.signedInAt, githubTokenExpiresAt) &&
    !(githubRefreshTokenExpiresAt && Date.parse(githubRefreshTokenExpiresAt) <= Date.now());
  if (!due) return Promise.resolve(auth);
  renewingGitHub =
    renewingGitHub ||
    (async () => {
      let change: Partial<Auth>;
      try {
        const token = await backend(api.refreshGitHubToken(auth.session, githubRefreshToken));
        change = {
          githubToken: token.accessToken,
          githubTokenIssuedAt: new Date().toISOString(),
          githubTokenExpiresAt: token.expiresAt,
          githubRefreshToken: token.refreshToken,
          githubRefreshTokenExpiresAt: token.refreshTokenExpiresAt
        };
      } catch (err) {
        // GitHub won't renew it anymore: stop asking. The token works until it expires; then GitHub refuses it and
        // the pages say to sign in again. Other failures: the next use tries again.
        if (!(err instanceof ApiError && err.code === 'github_refresh_refused')) return auth;
        change = {githubRefreshToken: undefined, githubRefreshTokenExpiresAt: undefined};
      }
      return exclusive(async () => {
        const {auth: current} = await load();
        // Signed out, or in again, meanwhile: that stands
        if (!current || current.githubRefreshToken !== githubRefreshToken) return current || auth;
        const renewed = {...current, ...change};
        await save({auth: renewed});
        return renewed;
      });
    })().finally(() => {
      renewingGitHub = null;
    });
  return renewingGitHub;
}

/**
 * Signs out locally when the backend rejects the session, so that the pages offer to sign in again, and explains
 * why (the error gets the explanation as `problem`, and the sign-in page shows it).
 */
async function backend<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (err) {
    if (err instanceof ApiError && err.isAuthError) {
      const {auth} = await load();
      // Signed out already, e.g. by another request refused at the same time: keep the explanation it saved
      if (!auth) throw err;
      const {method, url, serverMessage} = err.request || {};
      const problem = explainCredentialProblem(
        {service: 'treehub', status: 401, method, url, message: serverMessage},
        {source: 'signin', login: auth.account.login, session: auth.session}
      );
      await clearAccount(problem);
      throw Object.assign(err, {problem});
    }
    throw err;
  }
}

async function clearAccount(problem: CredentialProblem | null = null): Promise<void> {
  await exclusive(() => save({auth: null, hub: null, refreshFailure: null, signinProblem: problem}));
  // A deleted account starts over: its activity is read again
  await chrome.storage.local.remove(KEYS.activitySeen);
  await updateBadge();
}

// ---------- Credentials ----------

async function tokenOf(source: 'settings' | 'signin' | 'none', auth: Auth | undefined): Promise<string | undefined> {
  if (source === 'settings') return personalToken();
  return source === 'signin' && auth ? auth.githubToken : undefined;
}

async function credentialFor(source: 'settings' | 'signin' | 'none'): Promise<CredentialInfo> {
  const {auth} = await load();
  const token = await tokenOf(source, auth);
  let lastAccepted = null;
  if (token) {
    const values = await chrome.storage.local.get(KEYS.tokenSeen);
    lastAccepted = ((values[KEYS.tokenSeen] || {}) as TokenSeen)[await tokenFingerprint(token)] || null;
  }
  return {source, token, lastAccepted, login: auth && auth.account.login, session: auth && auth.session};
}

/** Hides the explanation of an unwanted sign-out (sidebar popup, toolbar status): the user saw it. */
export async function dismissSigninProblem(): Promise<void> {
  await exclusive(() => save({signinProblem: null}));
  await updateBadge();
}

/** Explains why GitHub refused a request of the content script (src/view.credentials.js). */
export async function explainResponse(
  response: ResponseInfo,
  source: 'settings' | 'signin' | 'none'
): Promise<CredentialProblem | null> {
  return explainCredentialProblem(response, await credentialFor(source));
}

/** Remembers that GitHub accepted the token of `source`, to tell when it stops being accepted. */
export async function recordTokenAccepted(source: 'settings' | 'signin', scopes?: string): Promise<void> {
  const token = await tokenOf(source, (await load()).auth);
  if (!token) return;
  const fingerprint = await tokenFingerprint(token);
  await exclusive(async () => {
    const values = await chrome.storage.local.get(KEYS.tokenSeen);
    const seen: TokenSeen = {...((values[KEYS.tokenSeen] || {}) as TokenSeen)};
    const previous = seen[fingerprint];
    const fresh = previous && Date.now() - Date.parse(previous.at) < TOKEN_SEEN_THROTTLE_MS;
    if (fresh && (!scopes || scopes === previous.scopes)) return;
    seen[fingerprint] = {at: now(), scopes: scopes || (previous && previous.scopes)};
    // Only the few latest tokens matter
    const latest = Object.entries(seen).sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at)).slice(0, 10);
    await chrome.storage.local.set({[KEYS.tokenSeen]: Object.fromEntries(latest)});
  });
}

async function updateHub(auth: Auth, change: (hub: Hub) => Hub): Promise<void> {
  hubVersion++;
  await exclusive(async () => {
    const {auth: current, hub} = await load();
    // Signed out (or in as someone else) meanwhile
    if (!sameLogin(current, auth.account.login)) return;
    const base = hub && hub.login === auth.account.login
      ? hub
      : {login: auth.account.login, bookmarks: [], queue: [], queueVersion: 0};
    await save({hub: change(base)});
  });
  await updateBadge();
}

type Item = BookmarkEntry | QueueEntry;

const numberOf = (item: object) => ('number' in item && (item.number as number)) || 0;
const itemKey = (item: {repo: string; number?: number}) => `${item.repo.toLowerCase()}#${numberOf(item)}`;

/** Puts items in the copy as they are now, unless it has a later version of them already, or not anymore. */
function showItems(auth: Auth, items: Item[]): Promise<void> {
  const byKey = new Map(items.map((item) => [itemKey(item), item]));
  const bookmark = (shown: BookmarkEntry): BookmarkEntry => {
    const item = byKey.get(itemKey(shown)) as BookmarkEntry | undefined;
    if (!item || item.version < shown.version) return shown;
    return isLater(shown.details, item.details) ? {...item, details: shown.details} : item;
  };
  const queued = (shown: QueueEntry): QueueEntry => {
    const item = byKey.get(itemKey(shown)) as QueueEntry | undefined;
    if (!item || item.version < shown.version) return shown;
    // Pulled meanwhile
    return isLater(shown.state, item.state) ? {...item, state: shown.state, title: shown.title} : item;
  };
  return updateHub(auth, (h) => ({...h, bookmarks: h.bookmarks.map(bookmark), queue: h.queue.map(queued)}));
}

interface Read {
  fetchedAt: string;
}

/** Whether `a` was read on GitHub after `b`. */
const isLater = (a?: Read, b?: Read) => !!a && (!b || Date.parse(a.fetchedAt) > Date.parse(b.fetchedAt));

/**
 * Changes an item on the backend, showing it as `changed` meanwhile. `change` makes the request from the item it is
 * given, with its version: the one shown at first, then, each time another browser changed the item meanwhile, the item
 * as it is now. So it decides again whether and what to change, and returns null when there is nothing left to.
 */
async function changeItem<T extends Item>(auth: Auth, item: T, changed: T, change: (current: T) => Promise<T> | null): Promise<void> {
  let current = item;
  await showItems(auth, [changed]);
  try {
    for (let conflicts = 0; ; conflicts++) {
      try {
        const request = change(current);
        if (request) current = await backend(request);
        break;
      } catch (err) {
        if (!(err instanceof ConflictError && err.current) || conflicts >= MAX_CONFLICTS) throw err;
        current = err.current as T;
      }
    }
    await showItems(auth, [current]);
  } catch (err) {
    await showItems(auth, [current]);
    // Perhaps removed in another browser, or shown as changed with what was read of it meanwhile
    void sync().catch(() => undefined);
    throw err;
  }
}

// ---------- Account ----------

export async function signIn(devLogin?: string): Promise<Account> {
  const auth = await authorize(devLogin);
  await exclusive(async () => {
    const {auth: previous} = await load();
    // Data of another account must not show up
    await save(
      sameLogin(previous, auth.account.login)
        ? {auth, signinProblem: null}
        : {auth, hub: null, refreshFailure: null, signinProblem: null}
    );
  });
  await sync();
  pullSoon();
  return auth.account;
}

export async function signOut(everywhere = false): Promise<void> {
  const {auth} = await load();
  if (auth && everywhere) {
    try {
      await api.logoutAll(auth.session);
    } catch (err) {
      if (!(err instanceof ApiError && err.isAuthError)) throw err;
    }
  }
  await clearAccount();
}

/** Deletes the TreeHub account (bookmarks and queue included) from the backend, then signs out. */
export async function deleteAccount(): Promise<void> {
  const auth = await requireAuth();
  await backend(api.deleteAccount(auth.session));
  await clearAccount();
}

/** Downloads the bookmarks and the queue, with all that the pages show of them, e.g. what another browser changed. */
export async function sync(): Promise<void> {
  const auth = await requireAuth();
  const version = hubVersion;
  const [bookmarks, {queue, version: queueVersion, checkedAt}] = await backend(
    Promise.all([api.listBookmarks(auth.session), api.listQueue(auth.session)])
  );
  await exclusive(async () => {
    const {auth: current} = await load();
    // A toggle made meanwhile is newer than this listing; the next sync picks up both
    if (version !== hubVersion || !sameLogin(current, auth.account.login)) return;
    await save({hub: {login: auth.account.login, bookmarks, queue, queueVersion, checkedAt}});
  });
  await updateBadge();
}

// ---------- Bookmarks ----------

/** Bookmarks a repository or removes the bookmark. A note, when bookmarking, becomes its note. */
export async function setBookmark(repo: string, on: boolean, note?: string): Promise<void> {
  const auth = await requireAuth();
  const {hub} = await load();
  const known = hub && hub.bookmarks.find((b) => sameRepo(b.repo, repo));
  const text = (note || '').trim();
  const remove = () => updateHub(auth, (h) => ({...h, bookmarks: h.bookmarks.filter((b) => !sameRepo(b.repo, repo))}));
  const add = (bookmark: BookmarkEntry) =>
    updateHub(auth, (h) =>
      h.bookmarks.some((b) => sameRepo(b.repo, repo)) ? h : {...h, bookmarks: [bookmark, ...h.bookmarks]}
    );

  if (!on) {
    await remove();
    try {
      await backend(api.deleteBookmark(auth.session, repo));
    } catch (err) {
      if (known) await add(known);
      throw err;
    }
    return;
  }

  await add({repo, createdAt: now(), note: text || undefined, version: 0});
  let bookmark: BookmarkEntry;
  try {
    bookmark = await backend(api.putBookmark(auth.session, repo, text || undefined));
  } catch (err) {
    if (!known) await remove();
    throw err;
  }
  await showItems(auth, [bookmark]);
  // Bookmarked already, perhaps in another browser: it kept its note
  if (text) await setNote({repo}, text, '');
}

/** Reads on GitHub the details of the bookmarked repositories that have none or old ones, and saves them. */
export async function refreshRepos(force = false): Promise<void> {
  const {auth, hub} = await load();
  if (!auth || !hub) return;
  const token = await githubToken(auth);
  if (!token) return;

  const due = hub.bookmarks.filter(
    ({details}) => force || !details || Date.now() - Date.parse(details.fetchedAt) > REPO_TTL_MS
  );
  if (!due.length) return;

  const fetched = await fetchRepos(token, due.map((b) => b.repo));
  const read = due.flatMap(({repo, details}) => {
    const latest = fetched[repo.toLowerCase()];
    if (!latest) return [];
    return [{repo, details: latest.error && details ? {...details, error: latest.error, fetchedAt: latest.fetchedAt} : latest}];
  });
  for (const batch of chunk(read, api.SAVE_BATCH_SIZE)) {
    await backend(api.saveBookmarkDetails(auth.session, batch));
    const byRepo = new Map<string, RepoDetails>(batch.map(({repo, details}) => [repo.toLowerCase(), details]));
    await updateHub(auth, (h) => ({
      ...h,
      bookmarks: h.bookmarks.map((b) => {
        const details = byRepo.get(b.repo.toLowerCase());
        return isLater(details, b.details) ? {...b, details} : b;
      })
    }));
  }
}

// ---------- Review queue ----------

/** Queues a pull request, to review, or removes it from the queue. A note, when queueing, becomes its note. */
export async function setQueued(
  ref: PRRef,
  on: boolean,
  options: {title?: string; seen?: boolean; note?: string} = {}
): Promise<void> {
  const auth = await requireAuth();
  const key = prKey(ref);
  const {hub} = await load();
  const known = hub && hub.queue.find((e) => prKey(e) === key);
  const text = (options.note || '').trim();
  const remove = () => updateHub(auth, (h) => ({...h, queue: h.queue.filter((e) => prKey(e) !== key)}));
  const add = (entry: QueueEntry) =>
    updateHub(auth, (h) => (h.queue.some((e) => prKey(e) === key) ? h : {...h, queue: [entry, ...h.queue]}));

  if (!on) {
    await remove();
    try {
      await backend(api.deleteQueueItem(auth.session, ref));
    } catch (err) {
      if (known) await add(known);
      throw err;
    }
    return;
  }

  await add({repo: ref.repo, number: ref.number, title: options.title, note: text || undefined, addedAt: now(), version: 0});
  let entry: QueueEntry;
  try {
    entry = await backend(api.putQueueItem(auth.session, ref, options.title, text || undefined));
  } catch (err) {
    if (!known) await remove();
    throw err;
  }
  await showItems(auth, [entry]);
  // Queued while looking at it
  if (options.seen) await showItems(auth, [await backend(api.markSeen(auth.session, ref))]);
  if (entry.finishedAt) await setFinished(ref, false);
  else pullSoon([ref]);
  // Queued already, perhaps in another browser: it kept its note
  if (text) await setNote(ref, text, '');
}

const unfinished = (entry: QueueEntry): QueueEntry => ({...entry, finishedAt: undefined, finishedHeadOid: undefined});

/**
 * Marks a queued pull request as finished, or puts it back to review. Finished ones are only followed for what needs
 * the user again, which puts them back (see putBackFinished).
 */
export async function setFinished(ref: FinishedRef, finished: boolean): Promise<void> {
  const auth = await requireAuth();
  const {hub} = await load();
  const entry = hub && hub.queue.find((e) => prKey(e) === prKey(ref));
  if (!entry) throw new Error(`${ref.repo}#${ref.number} is not in your review queue anymore.`);

  if (finished) {
    // What the pages showed, also when made again: the user doesn't know of what another browser found meanwhile
    const {asOf, headOid} = ref.asOf ? ref : knownOf(entry, now());
    await changeItem(auth, entry, {...entry, finishedAt: asOf, finishedHeadOid: headOid}, (current) =>
      api.finishQueueItem(auth.session, {repo: ref.repo, number: ref.number, asOf, headOid}, current.version)
    );
    await putBackFinished(auth);
  } else {
    await changeItem(auth, entry, unfinished(entry), (current) =>
      current.finishedAt ? api.unfinishQueueItem(auth.session, ref, current.version) : null
    );
    // What was read of it may be old
    pullSoon([ref]);
  }
}

/** Puts back to review the finished pull requests in which something new needs the user's attention. */
async function putBackFinished(auth: Auth): Promise<void> {
  const {auth: current, hub} = await load();
  if (!hub || !sameLogin(current, auth.account.login)) return;
  for (const entry of hub.queue.filter(needsReviewAgain)) {
    // Unless the user finished it again in another browser, knowing that
    await changeItem(auth, entry, unfinished(entry), (latest) =>
      needsReviewAgain(latest) ? api.unfinishQueueItem(auth.session, latest, latest.version) : null
    );
  }
}

/** A bookmark (no number) or a queued pull request. */
export interface NoteTarget {
  repo: string;
  number?: number;
}

/**
 * Replaces the note of a bookmark or a queued pull request ('' removes it). `was` is the note the user changed: if
 * another browser wrote something else meanwhile, the user decides what to do rather than lose it.
 */
export async function setNote({repo, number}: NoteTarget, note: string, was?: string): Promise<void> {
  const auth = await requireAuth();
  const {hub} = await load();
  const text = note.trim();
  const item: Item | undefined =
    hub && (number === undefined ? hub.bookmarks.find((b) => sameRepo(b.repo, repo)) : hub.queue.find((e) => prKey(e) === prKey({repo, number})));
  if (!item) {
    throw new Error(number === undefined ? `${repo} is not bookmarked anymore.` : `${repo}#${number} is not in your review queue anymore.`);
  }
  const base = (was === undefined ? item.note || '' : was).trim();
  await changeItem<Item>(auth, item, {...item, note: text || undefined}, (current) => {
    const theirs = current.note || '';
    if (theirs === text) return null;
    if (theirs !== base) {
      const change = theirs ? `It is now “${theirs}”.` : 'It was removed.';
      throw new Error(`This note was changed in another tab or browser meanwhile. ${change} Save again to replace it with yours.`);
    }
    return 'number' in current
      ? api.setQueueItemNote(auth.session, current, current.version, text)
      : api.setBookmarkNote(auth.session, current.repo, current.version, text);
  });
}

/**
 * Queues a pull request the user commented on or reviewed since `since` (about when they opened it), unless it is
 * queued already. The sidebar asks when the user seems to have posted a comment on it. Returns whether it queued it.
 */
export async function queueIfCommented(ref: PRRef, since: string): Promise<boolean> {
  const key = prKey(ref);
  const isQueued = (h?: Hub | null) => !!h && h.queue.some((e) => prKey(e) === key);
  const {auth, hub} = await load();
  if (!auth || !hub || isQueued(hub)) return false;
  const token = await githubToken(auth);
  if (!token) return false;

  const activity = await fetchViewerActivity(token, ref);
  const commentedAt = activity && activity.lastCommentedAt;
  if (!commentedAt || Date.parse(commentedAt) < Date.parse(since)) return false;
  // Queued meanwhile, e.g. from the sidebar
  if (isQueued((await load()).hub)) return false;
  // Looking at it
  await setQueued(ref, true, {title: activity.title, seen: true});
  return true;
}

/** Searches the notes, titles and repositories of the bookmarks and the queue (see api.search). */
export async function search(text: string, limit?: number): Promise<api.SearchHit[]> {
  const auth = await requireAuth();
  return backend(api.search(auth.session, text, limit));
}

/**
 * Records a visit of a queued pull request, which settles its replies, mentions and updates.
 * @param force record it even if the last visit was just now (an explicit "mark as seen")
 */
export async function markSeen(ref: PRRef, force = false): Promise<void> {
  const {auth, hub} = await load();
  const key = prKey(ref);
  const entry = hub && hub.queue.find((e) => prKey(e) === key);
  if (!auth || !entry) return;
  if (!force && entry.lastSeenAt && Date.now() - Date.parse(entry.lastSeenAt) < SEEN_THROTTLE_MS) return;

  try {
    // The latest visit counts, whatever another browser changed
    await showItems(auth, [await backend(api.markSeen(auth.session, ref))]);
  } catch (err) {
    // Removed in another browser
    if (err instanceof ApiError && err.status === 404) return sync();
    throw err;
  }
  pullSoon([ref]);
}

export interface PullOptions {
  /** Only reads these again, without reading GitHub's log. */
  refs?: PRRef[];
  /** Only takes over the last pull of another browser if it is more recent than this. */
  ifOlderThanMs?: number;
}

// Pulls run one at a time, each from where the one before got to
let pulls: Promise<unknown> = Promise.resolve();

/**
 * Brings the queue up to date with GitHub:
 * 1. takes over the states of the pull requests, and how far GitHub's log was read, from the backend;
 * 2. reads the log from there, and the pull requests that may have changed;
 * 3. saves their new states and the new position on the backend, all at once. Without changes, only the position.
 * If another browser saved a pull between 1 and 3, the backend refuses this one. It isn't made again: the copy takes
 * over what the other browser saved, and the next pull goes on from there.
 */
export function pull(options: PullOptions = {}): Promise<void> {
  const run = pulls.then(() => runPull(options));
  pulls = run.catch(() => undefined);
  return run;
}

/** Pulls without making the user wait for it. */
function pullSoon(refs?: PRRef[]): void {
  pull({refs}).catch((err) => console.warn('[TreeHub] pull failed:', err));
}

async function runPull({refs, ifOlderThanMs}: PullOptions): Promise<void> {
  if (!(await load()).auth) return;
  await sync();
  const startedAt = now();
  const {auth, hub} = await load();
  if (!auth || !hub) return;

  const isRecent =
    ifOlderThanMs !== undefined && !!hub.checkedAt && Date.now() - Date.parse(hub.checkedAt) < ifOlderThanMs;
  let some: QueueEntry[] | undefined;
  if (refs) {
    const keys = new Set(refs.map(prKey));
    some = hub.queue.filter((entry) => keys.has(prKey(entry)));
  } else if (isRecent) {
    some = hub.queue.filter((entry) => !entry.state);
  }
  if (some && !some.length) return;
  // The activity and the goals along with the queue, but on their own: none waits for another, nor needs it to work
  const activity = some ? undefined : pullActivity(auth).catch((err) => console.warn('[TreeHub] reading your activity failed:', err));
  const goals = some ? undefined : pullGoals(auth, 0).catch((err) => console.warn('[TreeHub] reading the progress of your goals failed:', err));

  const {login} = auth.account;
  const source = auth.githubToken ? 'signin' : 'settings';
  let failure: RefreshFailure | null = null;
  try {
    const token = await githubToken(auth);
    if (!token) throw new Error('TreeHub has no GitHub token to read pull requests with. Please sign in again.');
    const due = some || (await findDue(token, hub));
    const reads = await fetchPullRequests(token, due, login);
    if (hub.queue.length) void recordTokenAccepted(source);
    const updates = due.flatMap((entry) => {
      const read = reads.get(prKey(entry));
      const update = read && stateToSave(entry, read);
      return update ? [{repo: entry.repo, number: entry.number, ...update}] : [];
    });
    // What changes from now on is for the next pull
    await saveUpdates(auth, hub, updates, some ? undefined : startedAt);
  } catch (err) {
    if (err instanceof ConflictError) {
      await sync().catch(() => undefined);
    } else {
      failure = {login, error: err instanceof Error ? err.message : String(err)};
      if (err instanceof GitHubError && err.response && (err.status === 401 || err.status === 403)) {
        const response = {service: 'github' as const, status: err.status, label: 'Refreshing your review queue', ...err.response};
        failure.problem = explainCredentialProblem(response, await credentialFor(source)) || undefined;
        if (failure.problem) failure.error = failure.problem.title;
      }
    }
  }

  await exclusive(async () => {
    if (sameLogin((await load()).auth, login)) await save({refreshFailure: failure});
  });
  await updateBadge();
  // If it fails, the next pull tries again: the states stay
  await putBackFinished(auth).catch((err) => console.warn('[TreeHub] putting back finished pull requests failed:', err));
  await Promise.all([activity, goals]);
}

/** The pull requests that may have changed since the last pull, going by GitHub's log (see shouldRead). */
async function findDue(token: string, {queue, checkedAt}: Hub): Promise<QueueEntry[]> {
  const time = Date.now();
  let changes: Map<string, string> | undefined = new Map();
  // The log is of no use if all are read anyway
  if (queue.some((entry) => !shouldRead(entry, new Map(), time))) {
    changes = checkedAt ? await fetchLog(token, new Date(Date.parse(checkedAt) - SEARCH_LAG_MS).toISOString()) : undefined;
  }
  return queue.filter((entry) => shouldRead(entry, changes, time));
}

/** Saves a pull made from the version of the queue in `hub`, on the backend then in the copy. */
async function saveUpdates(auth: Auth, hub: Hub, updates: api.QueueUpdate[], checkedAt?: string): Promise<void> {
  const batches = chunk(updates, api.SAVE_BATCH_SIZE);
  // Nothing changed: only tells the backend how far the log was read
  if (!batches.length && checkedAt) batches.push([]);
  let version = hub.queueVersion;
  for (const batch of batches) {
    // The position only moves with the last part: if one fails, the next pull reads the same part of the log again
    const isLast = batch === batches[batches.length - 1];
    const progress = await backend(
      api.saveQueueUpdates(auth.session, {version, checkedAt: isLast ? checkedAt : undefined}, batch)
    );
    version = progress.version;
    const byKey = new Map(batch.map((update) => [prKey(update), update]));
    await updateHub(auth, (h) => {
      // Synced meanwhile, with a later pull of another browser
      if (h.queueVersion > progress.version) return h;
      const queue = h.queue.map((entry) => {
        const update = byKey.get(prKey(entry));
        return update ? {...entry, state: update.state, title: update.title ?? entry.title} : entry;
      });
      return {...h, queue, queueVersion: progress.version, checkedAt: progress.checkedAt};
    });
  }
}

// ---------- History ----------

const recentViews = new Map<string, number>();
let pausedUntil = 0;

function notePaused(paused: boolean): void {
  pausedUntil = paused ? Date.now() + PAUSED_RECHECK_MS : 0;
}

/**
 * Records that the user viewed a repository or pull request (src/view.hub.js). Quietly does nothing when signed
 * out, while the history is paused, or for a page viewed again just now.
 */
export async function recordView(view: api.ViewRef, title?: string): Promise<void> {
  let auth: Auth;
  try {
    auth = await requireAuth();
  } catch {
    return;
  }
  if (Date.now() < pausedUntil) return;

  const key = `${view.kind}:${view.repo.toLowerCase()}#${view.number || 0}`;
  if (Date.now() - (recentViews.get(key) || 0) < VIEW_THROTTLE_MS) return;
  recentViews.set(key, Date.now());
  // Keep the map small in a long-lived worker
  if (recentViews.size > 500) recentViews.clear();

  const {paused} = await backend(api.recordView(auth.session, view, title));
  notePaused(paused);
}

export async function listHistory(options: {limit?: number; cursor?: string; kind?: 'repo' | 'pull'}): Promise<{
  entries: HistoryEntry[];
  nextCursor?: string;
}> {
  const auth = await requireAuth();
  return backend(api.listHistory(auth.session, options));
}

export async function deleteHistoryEntry(view: api.ViewRef): Promise<void> {
  const auth = await requireAuth();
  await backend(api.deleteHistoryEntry(auth.session, view));
  recentViews.delete(`${view.kind}:${view.repo.toLowerCase()}#${view.number || 0}`);
}

export async function clearHistory(): Promise<void> {
  const auth = await requireAuth();
  await backend(api.clearHistory(auth.session));
  recentViews.clear();
}

export async function getHistorySettings(): Promise<HistorySettings> {
  const auth = await requireAuth();
  const settings = await backend(api.getHistorySettings(auth.session));
  notePaused(settings.paused);
  return settings;
}

export async function setHistorySettings(settings: HistorySettings): Promise<HistorySettings> {
  const auth = await requireAuth();
  const stored = await backend(api.putHistorySettings(auth.session, settings));
  notePaused(stored.paused);
  return stored;
}

// ---------- Activity ----------

/**
 * Brings the activity on the backend up to date with GitHub, like the queue: reads what the user did (their events)
 * and the reviews asked of them since the last time, completes it (the commits of a push, the title of a pull
 * request), and saves it with how far it goes. The backend keeps one of each, whatever browser saves it, so this
 * needs no version: a browser only remembers what it read, not to read it again.
 * @param ifOlderThanMs leaves it as it is if it was brought up to date more recently than this
 */
async function pullActivity(auth: Auth, ifOlderThanMs?: number): Promise<ActivityStatus> {
  const startedAt = now();
  // The token right away: if it is due, it is renewed once for this and for the pull of the queue that goes with it
  const [status, token] = await Promise.all([backend(api.getActivityStatus(auth.session)), githubToken(auth)]);
  const checked = status.checkedAt ? Date.parse(status.checkedAt) : undefined;
  if (status.paused || (ifOlderThanMs !== undefined && checked !== undefined && Date.now() - checked < ifOlderThanMs)) return status;
  if (!token) throw new Error('TreeHub has no GitHub token to read your activity with. Please sign in again.');

  const {login} = auth.account;
  const stored = (await chrome.storage.local.get(KEYS.activitySeen))[KEYS.activitySeen] as ActivitySeen | undefined;
  const seen: ActivitySeen = stored && stored.login === login ? stored : {login, ids: []};
  const known = new Set(seen.ids);
  const from = status.from ? Date.parse(status.from) : 0;

  const events: GitHubEvent[] = [];
  let {etag} = seen;
  for (let page = 1; page <= EVENT_PAGES; page++) {
    const read = await fetchEvents(token, login, page, page === 1 ? seen.etag : undefined);
    // Nothing new since the last time
    if (!read) break;
    if (page === 1) etag = read.etag;
    events.push(...read.events);
    if (!read.events.slice(-KNOWN_EVENTS).some((event) => !known.has(eventKey(event)))) break;
  }
  const lookups = readEvents(events, known, from);
  const details = await fetchActivityDetails(token, detailRequests(lookups));
  // GitHub's search may find a change only some time after it
  const since = Math.max(from, checked === undefined ? Date.now() - ACTIVITY_MS : checked - SEARCH_LAG_MS);
  const asked = (await fetchAsked(token, login, since)).filter((entry) => !known.has(entry.id));

  const entries: ActivityEntry[] = [...applyDetails(lookups, details, login), ...asked].map(fitEntry);
  // The oldest first, and how far they go only with the last ones: if a part fails, the next pull reads them again
  const batches = chunk(entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)), api.ACTIVITY_BATCH_SIZE);
  if (!batches.length) batches.push([]);
  let saved = status;
  for (const batch of batches) {
    const isLast = batch === batches[batches.length - 1];
    saved = await backend(api.saveActivity(auth.session, batch, isLast ? startedAt : undefined));
  }
  const ids = [...new Set([...events.map(eventKey), ...asked.map((entry) => entry.id), ...seen.ids])].slice(0, MAX_SEEN);
  await chrome.storage.local.set({[KEYS.activitySeen]: {login, etag, ids} satisfies ActivitySeen});
  return saved;
}

/** Brings the activity up to date for the dashboard, which waits for it. Returns how far it is saved. */
export function refreshActivity(ifOlderThanMs?: number): Promise<ActivityStatus> {
  // After the pull under way, which may do the same
  const run = pulls.then(async () => pullActivity(await requireAuth(), ifOlderThanMs));
  pulls = run.catch(() => undefined);
  return run;
}

export async function listActivity(options: {limit?: number; cursor?: string}): Promise<{
  entries: ActivityEntry[];
  nextCursor?: string;
  status: ActivityStatus;
}> {
  const auth = await requireAuth();
  return backend(api.listActivity(auth.session, options));
}

export async function clearActivity(): Promise<ActivityStatus> {
  const auth = await requireAuth();
  return backend(api.clearActivity(auth.session));
}

export async function setActivityPaused(paused: boolean): Promise<ActivityStatus> {
  const auth = await requireAuth();
  return backend(api.setActivityPaused(auth.session, paused));
}

// ---------- Goals ----------

/**
 * Brings the progress of the user's plan on the backend up to date with GitHub: reads which pull requests count and
 * the states of what its lists link to, all of it each time, and saves it. The backend keeps the latest read,
 * whichever browser saves it: this needs no version. Along with it, pulls the issues the lists link to in Jira (see
 * pullIssues), whose pull requests GitHub is asked about too.
 * @param ifOlderThanMs leaves the progress as it is if it was read more recently than this, or once nothing more can
 *   count; without it, GitHub is read anyway
 * @param linked what the lists link to, from the dashboard, which has them open. Without it, what they linked to
 *   when one last told: the backend keeps the lists as a document, which only the dashboard reads
 */
async function pullGoals(auth: Auth, ifOlderThanMs?: number, linked?: Linked): Promise<Goals> {
  const startedAt = now();
  // The token right away, as for the activity
  const [goals, token] = await Promise.all([backend(api.getGoals(auth.session)), githubToken(auth)]);
  const {plan} = goals;
  if (!plan) return goals;
  if (ifOlderThanMs !== undefined && isFresh(goals, ifOlderThanMs)) return goals;
  if (!token) throw new Error('TreeHub has no GitHub token to read your progress with. Please sign in again.');
  // Also of a plan that had other days or repositories then: its lists are the same
  const sign = linked ? signOf(linked) : goals.progress && goals.progress.linked;
  const told = linked || linkedOf(sign || '');
  const save = (pull: api.IssuesPull) => api.saveGoalIssues(auth.session, pull);
  // No dashboard told of the lists yet: nothing to read of them, nor to remove
  const [progress, issues] = await Promise.all([fetchProgress(token, auth.account.login, plan), sign === undefined ? goals.issues : pullIssues(goals, told.jira, save)]);
  progress.links = await fetchLinks(token, refsFor(told, issues));
  progress.linked = sign;
  // With the issues as they are then
  return backend(api.saveGoalsProgress(auth.session, progress, startedAt));
}

/**
 * Brings the issues that the lists of a plan link to in Jira (`keys`) up to date on the backend, as a pull does the
 * queue, with the subtasks of those in Apache's Jira and the pull requests that Jira links each to:
 * 1. takes the issues, and how far each Jira was read, from the backend (`from`);
 * 2. asks each Jira that this browser may read (the user allowed it, and is signed in to it if it is a site of Jira
 *    Cloud) for the issues that the backend lacks, and for those of the others that changed since (see readSite);
 * 3. saves them and the new positions on the backend, all at once. Without changes, only the positions; and nothing
 *    when no Jira was read, and no issue is to remove.
 * If another browser saved a pull between 1 and 3, the backend refuses this one, which isn't made again: the next
 * pull goes on from there. A Jira that isn't read, or doesn't answer, is no reason not to read the others, nor
 * GitHub: its issues stay as they are. Returns the issues as they are then.
 */
async function pullIssues(from: Issues, keys: string[], keep: (pull: api.IssuesPull) => Promise<void>): Promise<JiraIssue[]> {
  // Nothing to read, nor to remove
  if (!keys.length && !from.issues.length) return [];
  // What changes from now on is for the next pull
  const startedAt = now();
  const sites = [...new Set(keys.map(siteOf))];
  const positions: Record<string, string> = {};
  const read: JiraIssue[] = [];
  const away: string[] = [];
  await Promise.all(
    sites.map(async (site) => {
      if (from.issuesRead[site]) positions[site] = from.issuesRead[site];
      if (!(await chrome.permissions.contains(jiraAccess(site)))) return;
      const of = (key: string) => siteOf(key) === site;
      try {
        const found = await readSite(site, keys.filter(of), from.issues.filter(({key}) => of(key)), from.issuesRead[site], Date.parse(startedAt));
        if (!found) return void away.push(site);
        read.push(...found);
        positions[site] = startedAt;
      } catch (err) {
        console.warn(`[TreeHub] reading ${site || "Apache's Jira"} failed:`, err);
      }
    })
  );
  // For the dashboard to say so. A site that the lists don't link to anymore, or that the user doesn't allow, isn't asked
  await exclusive(async () => {
    const {jiraAway = []} = await load();
    const stillAway = [...jiraAway.filter((site) => !sites.includes(site)), ...away].sort();
    if (stillAway.join() !== jiraAway.join()) await save({jiraAway: stillAway});
  });

  const fresh = new Set(read.map(({key}) => key));
  const latest = [...from.issues.filter(({key}) => !fresh.has(key)), ...read];
  const kept = new Set(issuesFor(keys, latest));
  // No Jira was read, and no issue goes: nothing to save
  const told = (all: Record<string, string>) => JSON.stringify(Object.entries(all).sort());
  if (told(positions) === told(from.issuesRead) && from.issues.every(({key}) => kept.has(key))) return from.issues;
  try {
    await backend(keep({version: from.issuesVersion, keys: [...kept], read: read.filter(({key}) => kept.has(key)), positions}));
  } catch (err) {
    if (!(err instanceof ConflictError)) console.warn('[TreeHub] saving what Jira said failed:', err);
    return from.issues;
  }
  return latest.filter(({key}) => kept.has(key));
}

/** Brings the progress up to date for the dashboard, which waits for it and tells what its lists link to. Returns the goals. */
export function refreshGoals(ifOlderThanMs?: number, linked?: Linked): Promise<Goals> {
  // After the pull under way, which may do the same
  const run = pulls.then(async () => pullGoals(await requireAuth(), ifOlderThanMs, linked));
  pulls = run.catch(() => undefined);
  return run;
}

/** The user's goals, or those of a user who shares their plan with them (`of`). */
export async function getGoals(of?: string): Promise<Goals> {
  const auth = await requireAuth();
  return backend(api.getGoals(auth.session, of));
}

/** Shares the user's plan with these users, and no others. */
export async function shareGoals(guests: string[]): Promise<Goals> {
  const auth = await requireAuth();
  return backend(api.putGoalShares(auth.session, guests));
}

/** Saves the plan as the user changed it from a version of it. Refused if another browser changed it meanwhile. */
export async function saveGoals(plan: Plan, version: number): Promise<Goals> {
  const auth = await requireAuth();
  return backend(api.putGoals(auth.session, plan, version));
}

export async function deleteGoals(): Promise<void> {
  const auth = await requireAuth();
  await backend(api.deleteGoals(auth.session));
}

// ---------- Sprint plans ----------

/**
 * Brings what a sprint plan of the user links to up to date on the backend, as pullGoals does for the lists of their
 * goals: the issues in Jira (see pullIssues), and the states on GitHub of its links and of the pull requests of
 * these issues. A plan that another user shares is theirs to read: it comes back as it is.
 * @param ifOlderThanMs leaves the plan as it is if GitHub was read for it more recently than this
 * @param linked what its list links to, from the dashboard, which has it open
 */
async function pullSprint(auth: Auth, id: string, ifOlderThanMs: number | undefined, linked: Linked): Promise<SprintPlan> {
  const startedAt = now();
  const [plan, token] = await Promise.all([backend(api.getSprint(auth.session, id)), githubToken(auth)]);
  if (!sameLogin(auth, plan.owner)) return plan;
  if (ifOlderThanMs !== undefined && isFreshSprint(plan, ifOlderThanMs)) return plan;
  if (!token) throw new Error('TreeHub has no GitHub token to read what your plan links to. Please sign in again.');
  const issues = await pullIssues(plan, linked.jira, (pull) => api.saveSprintIssues(auth.session, id, pull));
  const links = await fetchLinks(token, refsFor(linked, issues));
  return backend(api.saveSprintProgress(auth.session, id, {links, linked: signOf(linked)}, startedAt));
}

/** Brings a sprint plan up to date for the dashboard, which waits for it and tells what its list links to. */
export function refreshSprint(id: string, ifOlderThanMs: number | undefined, linked: Linked): Promise<SprintPlan> {
  // After the pull under way, as for the goals
  const run = pulls.then(async () => pullSprint(await requireAuth(), id, ifOlderThanMs, linked));
  pulls = run.catch(() => undefined);
  return run;
}

/** The user's sprint plans, and those that others share with them. */
export async function listSprints(): Promise<SprintPlanInfo[]> {
  const auth = await requireAuth();
  return backend(api.listSprints(auth.session));
}

export async function getSprint(id: string): Promise<SprintPlan> {
  const auth = await requireAuth();
  return backend(api.getSprint(auth.session, id));
}

export async function createSprint(title: string): Promise<SprintPlan> {
  const auth = await requireAuth();
  return backend(api.createSprint(auth.session, title));
}

export async function renameSprint(id: string, title: string): Promise<SprintPlan> {
  const auth = await requireAuth();
  return backend(api.renameSprint(auth.session, id, title));
}

/** Shares a sprint plan of the user with these users, and no others. */
export async function shareSprint(id: string, guests: string[]): Promise<SprintPlan> {
  const auth = await requireAuth();
  return backend(api.putSprintShares(auth.session, id, guests));
}

export async function deleteSprint(id: string): Promise<void> {
  const auth = await requireAuth();
  await backend(api.deleteSprint(auth.session, id));
}

/**
 * Shows on the toolbar icon how many queued pull requests need attention, or a problem: GitHub refusing the token
 * (red), or a sign-out the user didn't ask for (orange).
 */
export async function updateBadge(): Promise<void> {
  const {auth, hub, refreshFailure, signinProblem} = await load();
  const count = auth && hub && hub.login === auth.account.login ? hub.queue.filter(needsAttention).length : 0;
  await chrome.action.setBadgeTextColor({color: '#ffffff'});
  // Signed out without asking (e.g. the session expired): nothing is recorded or synced until signing in again
  if (!auth && signinProblem) {
    await chrome.action.setBadgeBackgroundColor({color: '#bf8700'});
    await chrome.action.setBadgeText({text: '!'});
    await chrome.action.setTitle({title: `TreeHub: ${signinProblem.title}. Sign in again to keep your data in sync.`});
    return;
  }
  // GitHub refusing the credentials comes first: statuses can't be trusted
  const problem = auth && refreshFailure && refreshFailure.login === auth.account.login ? refreshFailure.problem : undefined;
  if (problem) {
    await chrome.action.setBadgeBackgroundColor({color: '#d1242f'});
    await chrome.action.setBadgeText({text: '!'});
    await chrome.action.setTitle({title: `TreeHub: ${problem.title}`});
    return;
  }
  await chrome.action.setBadgeBackgroundColor({color: '#0969da'});
  await chrome.action.setBadgeText({text: count ? String(count) : ''});
  await chrome.action.setTitle({
    title: count ? `TreeHub: ${count} pull request${count === 1 ? ' needs' : 's need'} your attention` : 'TreeHub'
  });
}
