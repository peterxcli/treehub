// Client of the TreeHub backend. Messages are defined in server/proto/treehub/v1/api.proto; the server writes
// proto field names (snake_case) with encoding/json, which fromJson accepts.
import {create, fromJson, toJson, type DescMessage, type JsonValue, type MessageShape} from '@bufbuild/protobuf';
import {API_URL} from '../config.ts';
import {
  ActivityStatusSchema,
  BookmarkSchema,
  ErrorResponseSchema,
  FinishQueueItemRequestSchema,
  GitHubTokenSchema,
  GoalsSchema,
  HistorySettingsSchema,
  ListActivityResponseSchema,
  ListBookmarksResponseSchema,
  ListHistoryResponseSchema,
  ListQueueResponseSchema,
  MeResponseSchema,
  OkResponseSchema,
  PatchItemRequestSchema,
  PutBookmarkRequestSchema,
  PutGoalSharesRequestSchema,
  PutGoalsRequestSchema,
  PutQueueItemRequestSchema,
  PutSprintPlanRequestSchema,
  QueueItemSchema,
  RecordViewRequestSchema,
  RecordViewResponseSchema,
  RefreshSessionResponseSchema,
  SaveActivityRequestSchema,
  SaveBookmarkDetailsRequestSchema,
  SaveGoalIssuesRequestSchema,
  SaveGoalsProgressRequestSchema,
  SaveQueueUpdatesRequestSchema,
  SaveQueueUpdatesResponseSchema,
  SearchResponseSchema,
  SprintPlanSchema,
  SprintPlansSchema,
  type ActivityStatus as ActivityStatusMessage,
  type Bookmark,
  type GoalIssue,
  type Goals as GoalsMessage,
  type HistoryItem,
  type QueueItem,
  type SprintPlan as SprintPlanMessage,
  type User
} from '../gen/treehub/v1/api_pb.ts';
import type {ActivityEntry} from './activity.ts';
import type {Goals, Issues, JiraIssue, LinksRead, Plan, Progress} from './goals.ts';
import type {SprintPlan, SprintPlanInfo} from './sprints.ts';
import type {Account, ActivityStatus, BookmarkEntry, HistoryEntry, HistorySettings, QueueEntry, RepoDetails} from './storage.ts';
import type {FinishedRef, PRRef, PRState} from './status.ts';

export class ApiError extends Error {
  /** The request, and the server's own message, to explain the error (lib/credentials.ts). */
  request?: {method: string; url: string; serverMessage?: string};
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }

  /** The session is missing, expired or was revoked: the user has to sign in again. */
  get isAuthError(): boolean {
    return this.status === 401;
  }
}

/** Another browser made changes since the version a change was made from: nothing was changed. */
export class ConflictError extends ApiError {
  /** The item as it is now, when the change was one of an item. */
  readonly current?: QueueEntry | BookmarkEntry;

  constructor(current?: QueueEntry | BookmarkEntry) {
    super(409, 'version_conflict', 'This was changed in another browser meanwhile. Please try again.');
    this.name = 'ConflictError';
    this.current = current;
  }
}

async function call<T extends DescMessage>(
  schema: T,
  method: string,
  path: string,
  session: string,
  body?: JsonValue
): Promise<MessageShape<T>> {
  let response: Response;
  try {
    response = await fetch(API_URL + path, {
      method,
      headers: {
        Authorization: `Bearer ${session}`,
        ...(body === undefined ? {} : {'Content-Type': 'application/json'})
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch {
    throw new ApiError(0, 'network', 'Cannot reach the TreeHub server. Check your connection and try again.');
  }

  let json: JsonValue = null;
  try {
    json = await response.json();
  } catch {
    // Not JSON, e.g. an error page of a proxy
  }

  if (!response.ok) {
    const error =
      json && typeof json === 'object' ? fromJson(ErrorResponseSchema, json, {ignoreUnknownFields: true}) : null;
    if (error && error.error === 'version_conflict') {
      const {queueItem, bookmark} = error;
      throw new ConflictError(queueItem ? toQueueEntry(queueItem) : bookmark && toBookmarkEntry(bookmark));
    }
    const code = (error && error.error) || `http_${response.status}`;
    const failure = new ApiError(
      response.status,
      code,
      describe(code) || (error && error.message) || describe(`http_${response.status}`)!
    );
    failure.request = {method, url: API_URL + path, serverMessage: (error && error.message) || undefined};
    throw failure;
  }
  return fromJson(schema, json, {ignoreUnknownFields: true});
}

/** Message of a known error code; HTTP statuses of unknown codes read as `http_<status>`. */
function describe(code: string): string | undefined {
  switch (code) {
    case 'login_required':
      return 'Your TreeHub session expired or was ended. Please sign in again.';
    case 'limit_reached':
      return 'You reached the maximum number of items. Remove some and try again.';
    case 'invalid_repo':
      return 'This is not a valid repository name.';
    case 'invalid_number':
      return 'This is not a valid pull request number.';
    case 'not_found':
      return 'Not found.';
  }
  const status = code.startsWith('http_') && code.slice(5);
  return status ? `The TreeHub server failed (HTTP ${status}). Please try again later.` : undefined;
}

const repoPath = (repo: string) => repo.split('/').map(encodeURIComponent).join('/');
const prPath = (ref: PRRef) => `${repoPath(ref.repo)}/${ref.number}`;

export function toAccount(user: User): Account {
  return {login: user.login, githubId: user.githubId, name: user.name, avatarUrl: user.avatarUrl};
}

export function toBookmarkEntry(bookmark: Bookmark): BookmarkEntry {
  return {
    repo: bookmark.repo,
    createdAt: bookmark.createdAt,
    note: bookmark.note,
    version: bookmark.version,
    details: bookmark.details && JSON.parse(bookmark.details)
  };
}

export function toQueueEntry(item: QueueItem): QueueEntry {
  return {
    repo: item.repo,
    number: item.number,
    title: item.title,
    addedAt: item.addedAt,
    lastSeenAt: item.lastSeenAt,
    note: item.note,
    finishedAt: item.finishedAt,
    finishedHeadOid: item.finishedHeadOid,
    version: item.version,
    state: item.state && JSON.parse(item.state)
  };
}

export async function getMe(session: string): Promise<Account> {
  const {user} = await call(MeResponseSchema, 'GET', '/api/me', session);
  if (!user) throw new ApiError(500, 'internal', 'The TreeHub server returned no user.');
  return toAccount(user);
}

/** Deletes the user with their bookmarks and queue from the backend. */
export async function deleteAccount(session: string): Promise<void> {
  await call(OkResponseSchema, 'DELETE', '/api/me', session);
}

/** Revokes every session of the user, on all devices. */
export async function logoutAll(session: string): Promise<void> {
  await call(OkResponseSchema, 'POST', '/api/logout-all', session);
}

/** A GitHub token renewed with its refresh token, which GitHub replaces too (see renewGitHubToken in hub.ts). */
export interface RenewedGitHubToken {
  accessToken: string;
  expiresAt?: string;
  refreshToken?: string;
  refreshTokenExpiresAt?: string;
}

/** Renews an expiring GitHub token through the TreeHub server, which has the OAuth App's secret. */
export async function refreshGitHubToken(session: string, refreshToken: string): Promise<RenewedGitHubToken> {
  const token = await call(GitHubTokenSchema, 'POST', '/api/github/token', session, {refresh_token: refreshToken});
  if (!token.accessToken) throw new ApiError(500, 'internal', 'The TreeHub server returned no GitHub token.');
  return {
    accessToken: token.accessToken,
    expiresAt: token.expiresAt,
    refreshToken: token.refreshToken,
    refreshTokenExpiresAt: token.refreshTokenExpiresAt
  };
}

/** Exchanges a session for a new one, valid for 30 days from now (see renewSession in hub.ts). */
export async function refreshSession(session: string): Promise<string> {
  const {session: renewed} = await call(RefreshSessionResponseSchema, 'POST', '/api/session/refresh', session);
  if (!renewed) throw new ApiError(500, 'internal', 'The TreeHub server returned no session.');
  return renewed;
}

export async function listBookmarks(session: string): Promise<BookmarkEntry[]> {
  const {bookmarks} = await call(ListBookmarksResponseSchema, 'GET', '/api/bookmarks', session);
  return bookmarks.map(toBookmarkEntry);
}

/** Bookmarks a repository, with a note. Returns the bookmark as it is if it is there already. */
export async function putBookmark(session: string, repo: string, note?: string): Promise<BookmarkEntry> {
  const body = toJson(PutBookmarkRequestSchema, create(PutBookmarkRequestSchema, {note}), {useProtoFieldName: true});
  return toBookmarkEntry(await call(BookmarkSchema, 'PUT', `/api/bookmarks/${repoPath(repo)}`, session, body));
}

/**
 * Replaces the note of a bookmark ('' removes it). This and the other changes made from a version throw a
 * ConflictError, with the item as it is now, when it has another one.
 */
export async function setBookmarkNote(session: string, repo: string, version: number, note: string): Promise<BookmarkEntry> {
  const body = toJson(PatchItemRequestSchema, create(PatchItemRequestSchema, {note}), {useProtoFieldName: true});
  return toBookmarkEntry(await call(BookmarkSchema, 'PATCH', `/api/bookmarks/${repoPath(repo)}?version=${version}`, session, body));
}

export async function deleteBookmark(session: string, repo: string): Promise<void> {
  await call(OkResponseSchema, 'DELETE', `/api/bookmarks/${repoPath(repo)}`, session);
}

/** The most items saved per request. */
export const SAVE_BATCH_SIZE = 20;

/** Saves what was read on GitHub of bookmarked repositories; the latest read of each is kept. */
export async function saveBookmarkDetails(session: string, items: Array<{repo: string; details: RepoDetails}>): Promise<void> {
  const request = create(SaveBookmarkDetailsRequestSchema, {
    items: items.map(({repo, details}) => ({repo, details: JSON.stringify(details)}))
  });
  const body = toJson(SaveBookmarkDetailsRequestSchema, request, {useProtoFieldName: true});
  await call(OkResponseSchema, 'POST', '/api/bookmarks/details', session, body);
}

/** The version of the queue, which counts its pulls, and until when the changes on GitHub are in it. */
export interface QueueProgress {
  version: number;
  checkedAt?: string;
}

export async function listQueue(session: string): Promise<QueueProgress & {queue: QueueEntry[]}> {
  const {items, version, checkedAt} = await call(ListQueueResponseSchema, 'GET', '/api/queue', session);
  return {queue: items.map(toQueueEntry), version, checkedAt};
}

/** What a pull read of a pull request. Without a title, it keeps its own. */
export interface QueueUpdate extends PRRef {
  state: PRState;
  title?: string;
}

/**
 * Saves what was pulled from GitHub since the queue was at `from.version`: all of it, or nothing and a ConflictError
 * when another browser saved a pull since. `from.checkedAt` comes with the last part of a pull.
 */
export async function saveQueueUpdates(session: string, from: QueueProgress, updates: QueueUpdate[]): Promise<QueueProgress> {
  const request = create(SaveQueueUpdatesRequestSchema, {
    ...from,
    items: updates.map(({repo, number, title, state}) => ({repo, number, title, state: JSON.stringify(state)}))
  });
  const body = toJson(SaveQueueUpdatesRequestSchema, request, {useProtoFieldName: true});
  const {version, checkedAt} = await call(SaveQueueUpdatesResponseSchema, 'POST', '/api/queue/updates', session, body);
  return {version, checkedAt};
}

/** Queues a pull request, with a title and a note. Returns the item as it is if it is there already. */
export async function putQueueItem(session: string, ref: PRRef, title?: string, note?: string): Promise<QueueEntry> {
  const body = toJson(PutQueueItemRequestSchema, create(PutQueueItemRequestSchema, {title, note}), {
    useProtoFieldName: true
  });
  return toQueueEntry(await call(QueueItemSchema, 'PUT', `/api/queue/${prPath(ref)}`, session, body));
}

/** Replaces the note of a queued pull request ('' removes it). */
export async function setQueueItemNote(session: string, ref: PRRef, version: number, note: string): Promise<QueueEntry> {
  const body = toJson(PatchItemRequestSchema, create(PatchItemRequestSchema, {note}), {useProtoFieldName: true});
  return toQueueEntry(await call(QueueItemSchema, 'PATCH', `/api/queue/${prPath(ref)}?version=${version}`, session, body));
}

/**
 * A bookmark or queued pull request found by a search. In the *Match texts, the matching words are between
 * \u0002 and \u0003 (see markMatches in the dashboard).
 */
export interface SearchHit {
  kind: 'bookmark' | 'queue';
  repo: string;
  number: number; // 0 for a bookmark
  repoMatch: string;
  titleMatch?: string;
  noteMatch?: string;
}

/** The bookmarks and queued pull requests matching every word of the text, best first (BM25, on the server). */
export async function search(session: string, text: string, limit = 20): Promise<SearchHit[]> {
  const params = new URLSearchParams({q: text, limit: String(limit)});
  const {results} = await call(SearchResponseSchema, 'GET', `/api/search?${params}`, session);
  return results.map((r) => ({
    kind: r.kind === 'bookmark' ? 'bookmark' : 'queue',
    repo: r.repo,
    number: r.number,
    repoMatch: r.repoMatch,
    titleMatch: r.titleMatch,
    noteMatch: r.noteMatch
  }));
}

export async function deleteQueueItem(session: string, ref: PRRef): Promise<void> {
  await call(OkResponseSchema, 'DELETE', `/api/queue/${prPath(ref)}`, session);
}

/** Records that the user just looked at the pull request. */
export async function markSeen(session: string, ref: PRRef): Promise<QueueEntry> {
  return toQueueEntry(await call(QueueItemSchema, 'POST', `/api/queue/${prPath(ref)}/seen`, session));
}

/** Marks a queued pull request as finished (404 when it isn't queued). */
export async function finishQueueItem(session: string, ref: FinishedRef, version: number): Promise<QueueEntry> {
  const body = toJson(FinishQueueItemRequestSchema, create(FinishQueueItemRequestSchema, {asOf: ref.asOf, headOid: ref.headOid}), {
    useProtoFieldName: true
  });
  return toQueueEntry(await call(QueueItemSchema, 'PUT', `/api/queue/${prPath(ref)}/finished?version=${version}`, session, body));
}

/** Puts a finished pull request back to review (404 when it isn't queued). */
export async function unfinishQueueItem(session: string, ref: PRRef, version: number): Promise<QueueEntry> {
  return toQueueEntry(await call(QueueItemSchema, 'DELETE', `/api/queue/${prPath(ref)}/finished?version=${version}`, session));
}

// ---------- History ----------

/** A viewed repository (number 0) or pull request. */
export interface ViewRef {
  kind: 'repo' | 'pull';
  repo: string;
  number?: number;
}

const viewPath = (view: ViewRef) =>
  view.kind === 'pull' ? `/api/history/pulls/${prPath({repo: view.repo, number: view.number || 0})}` : `/api/history/repos/${repoPath(view.repo)}`;

export function toHistoryEntry(item: HistoryItem): HistoryEntry {
  return {
    kind: item.kind === 'pull' ? 'pull' : 'repo',
    repo: item.repo,
    number: item.number,
    title: item.title,
    firstViewedAt: item.firstViewedAt,
    lastViewedAt: item.lastViewedAt,
    viewCount: item.viewCount
  };
}

/** Records a view; `entry` is undefined when the user paused the history. */
export async function recordView(
  session: string,
  view: ViewRef,
  title?: string
): Promise<{entry?: HistoryEntry; paused: boolean}> {
  const body = toJson(RecordViewRequestSchema, create(RecordViewRequestSchema, {title}), {useProtoFieldName: true});
  const {item, paused} = await call(RecordViewResponseSchema, 'PUT', viewPath(view), session, body);
  return {entry: item && toHistoryEntry(item), paused};
}

/** A page of the history, last viewed first; pass `nextCursor` back for the next page. */
export async function listHistory(
  session: string,
  options: {limit?: number; cursor?: string; kind?: 'repo' | 'pull'} = {}
): Promise<{entries: HistoryEntry[]; nextCursor?: string}> {
  const params = new URLSearchParams();
  if (options.limit) params.set('limit', String(options.limit));
  if (options.cursor) params.set('cursor', options.cursor);
  if (options.kind) params.set('kind', options.kind);
  const query = params.toString();
  const {items, nextCursor} = await call(ListHistoryResponseSchema, 'GET', `/api/history${query ? `?${query}` : ''}`, session);
  return {entries: items.map(toHistoryEntry), nextCursor};
}

export async function deleteHistoryEntry(session: string, view: ViewRef): Promise<void> {
  await call(OkResponseSchema, 'DELETE', viewPath(view), session);
}

export async function clearHistory(session: string): Promise<void> {
  await call(OkResponseSchema, 'DELETE', '/api/history', session);
}

export async function getHistorySettings(session: string): Promise<HistorySettings> {
  const {retentionDays, paused} = await call(HistorySettingsSchema, 'GET', '/api/history/settings', session);
  return {retentionDays, paused};
}

export async function putHistorySettings(session: string, settings: HistorySettings): Promise<HistorySettings> {
  const body = toJson(HistorySettingsSchema, create(HistorySettingsSchema, settings), {useProtoFieldName: true});
  const stored = await call(HistorySettingsSchema, 'PUT', '/api/history/settings', session, body);
  return {retentionDays: stored.retentionDays, paused: stored.paused};
}

// ---------- Activity ----------

/** The most entries saved per request. */
export const ACTIVITY_BATCH_SIZE = 50;

const toActivityStatus = ({checkedAt, from, paused}: ActivityStatusMessage): ActivityStatus => ({checkedAt, from, paused});

/** A page of the activity, the latest first; pass `nextCursor` back for the next page. */
export async function listActivity(
  session: string,
  options: {limit?: number; cursor?: string} = {}
): Promise<{entries: ActivityEntry[]; nextCursor?: string; status: ActivityStatus}> {
  const params = new URLSearchParams();
  if (options.limit) params.set('limit', String(options.limit));
  if (options.cursor) params.set('cursor', options.cursor);
  const query = params.toString();
  const {items, nextCursor, status} = await call(ListActivityResponseSchema, 'GET', `/api/activity${query ? `?${query}` : ''}`, session);
  if (!status) throw new ApiError(500, 'internal', 'The TreeHub server did not say how far your activity is saved.');
  return {entries: items.map(({id, at, details}) => ({...JSON.parse(details), id, at})), nextCursor, status: toActivityStatus(status)};
}

/**
 * Saves what was read of the activity on GitHub; entries saved already stay as they are. `checkedAt` comes with the
 * last entries of a read: until when they are all there.
 */
export async function saveActivity(session: string, entries: ActivityEntry[], checkedAt?: string): Promise<ActivityStatus> {
  const request = create(SaveActivityRequestSchema, {
    checkedAt,
    items: entries.map((entry) => ({id: entry.id, at: entry.at, details: JSON.stringify(entry)}))
  });
  const body = toJson(SaveActivityRequestSchema, request, {useProtoFieldName: true});
  return toActivityStatus(await call(ActivityStatusSchema, 'POST', '/api/activity', session, body));
}

/** Deletes the activity, for good: what happened until now isn't saved again. */
export async function clearActivity(session: string): Promise<ActivityStatus> {
  return toActivityStatus(await call(ActivityStatusSchema, 'DELETE', '/api/activity', session));
}

export async function getActivityStatus(session: string): Promise<ActivityStatus> {
  return toActivityStatus(await call(ActivityStatusSchema, 'GET', '/api/activity/status', session));
}

/** Pauses the activity, or resumes it: what happened meanwhile stays out. */
export async function setActivityPaused(session: string, paused: boolean): Promise<ActivityStatus> {
  const body = toJson(ActivityStatusSchema, create(ActivityStatusSchema, {paused}), {useProtoFieldName: true});
  return toActivityStatus(await call(ActivityStatusSchema, 'PUT', '/api/activity/status', session, body));
}

// ---------- Goals ----------

/** The issues that a plan links to, as the backend tells of them. */
const toIssues = ({issues, issuesVersion, issuesRead}: {issues: GoalIssue[]; issuesVersion: number; issuesRead: string}): Issues => ({
  issues: issues.map(({key, state}) => ({...JSON.parse(state), key})),
  issuesVersion,
  issuesRead: JSON.parse(issuesRead || '{}')
});

const toGoals = (goals: GoalsMessage): Goals => ({
  plan: goals.plan ? JSON.parse(goals.plan) : undefined,
  version: goals.version,
  progress: goals.progress ? JSON.parse(goals.progress) : undefined,
  checkedAt: goals.checkedAt,
  ...toIssues(goals),
  sharedWith: goals.sharedWith,
  others: goals.others
});

const shares = (guests: string[]): JsonValue => toJson(PutGoalSharesRequestSchema, create(PutGoalSharesRequestSchema, {guests}), {useProtoFieldName: true});

const progressRead = (progress: LinksRead, checkedAt: string): JsonValue =>
  toJson(SaveGoalsProgressRequestSchema, create(SaveGoalsProgressRequestSchema, {progress: JSON.stringify(progress), checkedAt}), {useProtoFieldName: true});

/** A pull of the issues that a plan links to in Jira (see saveGoalIssues). */
export interface IssuesPull {
  /** The version of the issues that the pull was made from */
  version: number;
  /** Of all the issues to keep: the others go */
  keys: string[];
  /** Those that were read */
  read: JiraIssue[];
  /** Until when the issues have what changed in each Jira, from now on (issuesRead) */
  positions: Record<string, string>;
}

const issuesPull = ({version, keys, read, positions}: IssuesPull): JsonValue => {
  const request = create(SaveGoalIssuesRequestSchema, {
    version,
    read: JSON.stringify(positions),
    keys,
    items: read.map(({key, ...state}) => ({key, state: JSON.stringify(state)}))
  });
  return toJson(SaveGoalIssuesRequestSchema, request, {useProtoFieldName: true});
};

/**
 * The user's plan and how far they are with it; without a plan, only version 0, and whose plans are shared with
 * them.
 * @param of the login of another user, for the plan they share with this one. Refused if they don't
 */
export async function getGoals(session: string, of?: string): Promise<Goals> {
  return toGoals(await call(GoalsSchema, 'GET', `/api/goals${of ? `?of=${encodeURIComponent(of)}` : ''}`, session));
}

/** Saves the plan, changed from a version of it (0 for the first plan). */
export async function putGoals(session: string, plan: Plan, version: number): Promise<Goals> {
  const body = toJson(PutGoalsRequestSchema, create(PutGoalsRequestSchema, {plan: JSON.stringify(plan)}), {useProtoFieldName: true});
  return toGoals(await call(GoalsSchema, 'PUT', `/api/goals?version=${version}`, session, body));
}

/** Shares the plan with these users, by their logins on GitHub, instead of those it was shared with. */
export async function putGoalShares(session: string, guests: string[]): Promise<Goals> {
  return toGoals(await call(GoalsSchema, 'PUT', '/api/goals/shares', session, shares(guests)));
}

/**
 * Saves what was read on GitHub from `checkedAt` on, unless another browser saved a later read. Returns the goals as
 * they are then.
 */
export async function saveGoalsProgress(session: string, progress: Progress, checkedAt: string): Promise<Goals> {
  return toGoals(await call(GoalsSchema, 'PUT', '/api/goals/progress', session, progressRead(progress, checkedAt)));
}

/**
 * Saves a pull of the issues the plan links to in Jira: those that were read, and until when they have what changed
 * in each Jira. Of the issues the backend has, only those of `keys` stay. All of it is saved, or nothing and a
 * ConflictError when another browser saved a pull since the version it was made from.
 */
export async function saveGoalIssues(session: string, pull: IssuesPull): Promise<void> {
  await call(OkResponseSchema, 'POST', '/api/goals/issues', session, issuesPull(pull));
}

/** Deletes the plan, its progress and its issues. */
export async function deleteGoals(session: string): Promise<void> {
  await call(OkResponseSchema, 'DELETE', '/api/goals', session);
}

// ---------- Sprint plans ----------

const toSprintInfo = ({id, title, owner, createdAt}: SprintPlanMessage): SprintPlanInfo => ({id, title, owner, createdAt});

const toSprintPlan = (plan: SprintPlanMessage): SprintPlan => ({
  ...toSprintInfo(plan),
  progress: plan.progress ? JSON.parse(plan.progress) : undefined,
  checkedAt: plan.checkedAt,
  ...toIssues(plan),
  sharedWith: plan.sharedWith
});

const titled = (title: string): JsonValue => toJson(PutSprintPlanRequestSchema, create(PutSprintPlanRequestSchema, {title}), {useProtoFieldName: true});

/** The user's sprint plans, and those that others share with them: the newest first. */
export async function listSprints(session: string): Promise<SprintPlanInfo[]> {
  return (await call(SprintPlansSchema, 'GET', '/api/sprints', session)).plans.map(toSprintInfo);
}

export async function createSprint(session: string, title: string): Promise<SprintPlan> {
  return toSprintPlan(await call(SprintPlanSchema, 'POST', '/api/sprints', session, titled(title)));
}

/** A sprint plan of the user, or one that is shared with them. Refused (not_found) when it is neither. */
export async function getSprint(session: string, id: string): Promise<SprintPlan> {
  return toSprintPlan(await call(SprintPlanSchema, 'GET', `/api/sprints/${id}`, session));
}

export async function renameSprint(session: string, id: string, title: string): Promise<SprintPlan> {
  return toSprintPlan(await call(SprintPlanSchema, 'PUT', `/api/sprints/${id}`, session, titled(title)));
}

/** Deletes a sprint plan of the user, with its list. */
export async function deleteSprint(session: string, id: string): Promise<void> {
  await call(OkResponseSchema, 'DELETE', `/api/sprints/${id}`, session);
}

/** Shares a sprint plan with these users, by their logins on GitHub, instead of those it was shared with. */
export async function putSprintShares(session: string, id: string, guests: string[]): Promise<SprintPlan> {
  return toSprintPlan(await call(SprintPlanSchema, 'PUT', `/api/sprints/${id}/shares`, session, shares(guests)));
}

/** As saveGoalsProgress, for a sprint plan. */
export async function saveSprintProgress(session: string, id: string, progress: LinksRead, checkedAt: string): Promise<SprintPlan> {
  return toSprintPlan(await call(SprintPlanSchema, 'PUT', `/api/sprints/${id}/progress`, session, progressRead(progress, checkedAt)));
}

/** As saveGoalIssues, for a sprint plan. */
export async function saveSprintIssues(session: string, id: string, pull: IssuesPull): Promise<void> {
  await call(OkResponseSchema, 'POST', `/api/sprints/${id}/issues`, session, issuesPull(pull));
}
