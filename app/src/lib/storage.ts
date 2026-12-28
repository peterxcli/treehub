// State shared by the background worker, the dashboard and the content script, kept in chrome.storage.local.
// Only the background worker writes it; the others read it and follow chrome.storage.onChanged.
// Keys start with "treehub." so the content script's store (src/core.storage.js) sees their changes.
import type {CredentialProblem} from './credentials.ts';
import type {QueuedPR} from './status.ts';

export const KEYS = {
  /** {@link Auth} of the signed-in user. */
  auth: 'treehub.auth',
  /** {@link Hub}: the user's bookmarks and review queue, with all that the pages show of them: a copy of the backend's. */
  hub: 'treehub.hub',
  /** {@link RefreshFailure}: why this browser could not refresh the review queue. */
  refreshFailure: 'treehub.refresh_failure',
  /** Why the user was signed out, e.g. an expired session: a {@link CredentialProblem}. */
  signinProblem: 'treehub.signin_problem',
  /** {@link TokenSeen}: when GitHub last accepted each token. */
  tokenSeen: 'treehub.token_seen',
  /** The sites of Jira Cloud that didn't know the user when a plan's issues were last read there: they aren't signed in to them in this browser. */
  jiraAway: 'treehub.jira_away',
  /** {@link ActivitySeen}: what this browser read of the user's activity on GitHub. */
  activitySeen: 'treehub.activity_seen',
  /** Personal access token entered in the sidebar settings (src/core.constants.js). */
  token: 'treehub.token'
} as const;

export interface Account {
  login: string;
  githubId: string;
  name?: string;
  avatarUrl?: string;
}

export interface Auth {
  /** TreeHub session (JWT) sent to the backend. */
  session: string;
  /** GitHub OAuth token (repo scope), kept only in this browser. Absent with the dev sign-in. */
  githubToken?: string;
  /**
   * When githubToken was issued and expires, if GitHub makes it expire (an option of the OAuth App: 8 hours), and
   * its refresh token (valid 6 months), to renew it through the TreeHub server (see renewGitHubToken in hub.ts).
   */
  githubTokenIssuedAt?: string;
  githubTokenExpiresAt?: string;
  githubRefreshToken?: string;
  githubRefreshTokenExpiresAt?: string;
  account: Account;
  signedInAt: string;
}

/** GitHub details of a bookmarked repository, which the backend keeps as JSON. */
export interface RepoDetails {
  description: string | null;
  stars: number;
  language: {name: string; color: string | null} | null;
  pushedAt: string | null;
  isPrivate: boolean;
  isArchived: boolean;
  openPullRequests: number;
  openIssues: number;
  fetchedAt: string;
  /** Why GitHub could not return the repository last time. */
  error?: string;
}

interface Versioned {
  /** Counts the changes of the user on the backend, which refuses one made from another version. 0 until it has it. */
  version: number;
}

export interface BookmarkEntry extends Versioned {
  repo: string; // "owner/name"
  createdAt: string;
  note?: string; // the user's
  /** Absent until a browser of the user read them. */
  details?: RepoDetails;
}

/** A queued pull request: to review, or finished (see FinishedMark). */
export interface QueueEntry extends QueuedPR, Versioned {
  addedAt: string;
  note?: string; // the user's
}

export interface Hub {
  login: string;
  bookmarks: BookmarkEntry[]; // newest first
  queue: QueueEntry[]; // newest first
  /** Counts the pulls of the queue from GitHub (see pull in hub.ts), by any browser. */
  queueVersion: number;
  /** Until when the changes on GitHub are in the states of the queue. Absent until the first pull. */
  checkedAt?: string;
}

/** Why the last pull of the review queue failed in this browser, e.g. an expired GitHub token. */
export interface RefreshFailure {
  login: string;
  error: string;
  /** Explanation of the failure when GitHub refused the credentials. */
  problem?: CredentialProblem;
}

/** A repository or pull request the user viewed, from the backend's history. */
export interface HistoryEntry {
  kind: 'repo' | 'pull';
  repo: string; // "owner/name"
  number: number; // 0 for a repository
  title?: string;
  firstViewedAt: string;
  lastViewedAt: string;
  viewCount: number;
}

export interface HistorySettings {
  /** Entries are kept this many days after their last view. */
  retentionDays: number;
  /** Views aren't recorded while paused. */
  paused: boolean;
}

/** How far the user's activity on GitHub is saved on the backend. */
export interface ActivityStatus {
  /** Until when. Absent before the first time. */
  checkedAt?: string;
  /** Nothing that happened before is saved: when the user last cleared or resumed it. */
  from?: string;
  /** Nothing is saved meanwhile. */
  paused: boolean;
}

/**
 * What this browser read of the activity of `login` on GitHub and saved: the ids of the latest entries and events
 * (see eventKey in activity.ts), not to read them again, and the ETag of the first page of the events.
 */
export interface ActivitySeen {
  login: string;
  etag?: string;
  ids: string[];
}

/** By token fingerprint (lib/credentials.ts): when GitHub last accepted the token, and its scopes then. */
export type TokenSeen = Record<string, {at: string; scopes?: string}>;

export interface State {
  auth?: Auth;
  hub?: Hub;
  refreshFailure?: RefreshFailure;
  signinProblem?: CredentialProblem;
  jiraAway?: string[];
}

const NAMES = {
  auth: KEYS.auth,
  hub: KEYS.hub,
  refreshFailure: KEYS.refreshFailure,
  signinProblem: KEYS.signinProblem,
  jiraAway: KEYS.jiraAway
} as const;

export async function load(): Promise<State> {
  const values = await chrome.storage.local.get(Object.values(NAMES));
  return {
    auth: values[KEYS.auth] as Auth | undefined,
    hub: values[KEYS.hub] as Hub | undefined,
    refreshFailure: values[KEYS.refreshFailure] as RefreshFailure | undefined,
    signinProblem: values[KEYS.signinProblem] as CredentialProblem | undefined,
    jiraAway: values[KEYS.jiraAway] as string[] | undefined
  };
}

export async function save(changes: Partial<{[K in keyof State]: State[K] | null}>): Promise<void> {
  const set: Record<string, unknown> = {};
  const remove: string[] = [];
  for (const [name, value] of Object.entries(changes)) {
    const key = NAMES[name as keyof typeof NAMES];
    if (value == null) remove.push(key);
    else set[key] = value;
  }
  if (remove.length) await chrome.storage.local.remove(remove);
  if (Object.keys(set).length) await chrome.storage.local.set(set);
}

/** The personal access token from the sidebar settings, used when there is no OAuth token (dev sign-in). */
export async function personalToken(): Promise<string | undefined> {
  const values = await chrome.storage.local.get(KEYS.token);
  return (values[KEYS.token] as string | undefined) || undefined;
}

/** Calls `listener` with the new state whenever one of the keys changes. */
export function subscribe(listener: (changes: Partial<State>) => void): () => void {
  const byKey = Object.fromEntries(Object.entries(NAMES).map(([name, key]) => [key, name]));
  const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== 'local') return;
    const update: Record<string, unknown> = {};
    for (const [key, change] of Object.entries(changes)) {
      if (byKey[key]) update[byKey[key]] = change.newValue;
    }
    if (Object.keys(update).length) listener(update as Partial<State>);
  };
  chrome.storage.onChanged.addListener(onChanged);
  return () => chrome.storage.onChanged.removeListener(onChanged);
}
