// Review queue statuses. Each status is an independent rule evaluated on GitHub data for one pull request,
// relative to the signed-in user (their GitHub handle), e.g. "new commits since your review".
// Pure functions only (no chrome.* or fetch) so they can be unit tested with Node.

export interface PRRef {
  repo: string; // "owner/name"
  number: number;
}

/**
 * Whether the user finished reviewing a queued pull request, merged or not (from the backend): as of when, and the
 * head commit it had then, if known. What comes later on GitHub is new to them.
 */
export interface FinishedMark {
  finishedAt?: string;
  finishedHeadOid?: string;
}

/** A queued pull request to mark as finished: as of what TreeHub last read of it on GitHub, unless told. */
export interface FinishedRef extends PRRef {
  asOf?: string;
  headOid?: string;
}

/** What the rules need of a queued pull request (QueueEntry in storage.ts). */
export interface QueuedPR extends PRRef, FinishedMark {
  title?: string;
  /** When the user last opened it. */
  lastSeenAt?: string;
  /** What was last read of it on GitHub, by any browser of the user. Absent until then. */
  state?: PRState;
}

export type StatusKey =
  | 'review_requested'
  | 'new_commits'
  | 'replies'
  | 'mentioned'
  | 'updated'
  | 'reviewed'
  | 'changes_requested'
  | 'approved'
  | 'approved_by_you'
  | 'checks_failing'
  | 'checks_pending'
  | 'checks_passing'
  | 'conflicts'
  | 'draft'
  | 'ready'
  | 'merged'
  | 'closed'
  | 'yours';

export type Tone = 'accent' | 'attention' | 'success' | 'danger' | 'done' | 'neutral';

export interface Status {
  key: StatusKey;
  label: string;
  tone: Tone;
  /** Whether it asks for the user's attention; some only until the user looks at it (see currentStatuses). */
  attention: boolean;
  /** ISO time the status refers to, e.g. when the latest reply was written. */
  at?: string;
  /** Users involved, e.g. who replied. */
  users?: string[];
  /** Where to look, e.g. the latest reply. */
  url?: string;
}

export type PRStateName = 'open' | 'draft' | 'merged' | 'closed';

/**
 * A pull request on GitHub, for the user. The TreeHub server keeps it as JSON for all their browsers, so it only
 * depends on GitHub, not on what the user did in TreeHub.
 */
export interface PRState {
  url: string;
  author: string | null;
  state: PRStateName;
  updatedAt: string;
  /** Its head commit. Absent if it was never read successfully. */
  headOid?: string;
  statuses: Status[];
  /** When it was read on GitHub, never before `updatedAt`: the clock of the browser may be behind GitHub's. */
  fetchedAt: string;
  /** Why GitHub could not return the pull request last time (removed, no access...); the rest is what it was before. */
  error?: string;
}

/** Order in which statuses are listed. */
export const STATUS_ORDER: StatusKey[] = [
  'review_requested',
  'new_commits',
  'replies',
  'mentioned',
  'updated',
  'changes_requested',
  'approved',
  'approved_by_you',
  'reviewed',
  'checks_failing',
  'checks_pending',
  'checks_passing',
  'conflicts',
  'draft',
  'ready',
  'merged',
  'closed',
  'yours'
];

/** Labels of the status filters in the dashboard. */
export const STATUS_FILTER_LABELS: Record<StatusKey, string> = {
  review_requested: 'Review requested',
  new_commits: 'New commits since your review',
  replies: 'Replies to you',
  mentioned: 'Mentioned',
  updated: 'Updated since you looked',
  reviewed: 'Reviewed by you (not approved)',
  changes_requested: 'Changes requested',
  approved: 'Approved',
  approved_by_you: 'Approved by you',
  checks_failing: 'Checks failing',
  checks_pending: 'Checks running',
  checks_passing: 'Checks passing',
  conflicts: 'Merge conflicts',
  draft: 'Draft',
  ready: 'Ready for review',
  merged: 'Merged',
  closed: 'Closed',
  yours: 'Your pull request'
};

// ---------- GitHub query ----------

const PR_FRAGMENT = `
fragment QueuePR on PullRequest {
  number
  title
  url
  state
  isDraft
  mergedAt
  closedAt
  updatedAt
  author { login }
  reviewDecision
  mergeable
  headRefOid
  viewerLatestReview { state submittedAt commit { oid } }
  viewerLatestReviewRequest { id }
  reviewRequests(first: 20) { nodes { requestedReviewer { __typename ... on User { login } } } }
  commits(last: 100) { totalCount nodes { commit { oid committedDate } } }
  lastCommit: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  reviewThreads(last: 40) { nodes { comments(last: 20) { nodes { author { login } createdAt url } } } }
  timelineItems(last: 100, itemTypes: [MENTIONED_EVENT, READY_FOR_REVIEW_EVENT, REVIEW_REQUESTED_EVENT]) {
    nodes {
      __typename
      ... on MentionedEvent { createdAt actor { login } }
      ... on ReadyForReviewEvent { createdAt }
      ... on ReviewRequestedEvent { createdAt requestedReviewer { __typename ... on User { login } } }
    }
  }
}`;

/** Pull requests fetched per GraphQL request. */
export const QUERY_BATCH_SIZE = 20;

/**
 * Builds one GraphQL query for several pull requests, each under the alias `pr<index>`.
 * Owners and names are validated by the backend, and JSON string syntax is valid GraphQL.
 */
export function buildQueueQuery(refs: PRRef[]): string {
  const fields = refs.map((ref, index) => {
    const [owner, name] = ref.repo.split('/');
    return `  pr${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
    pullRequest(number: ${Math.floor(ref.number)}) { ...QueuePR }
  }`;
  });
  return `query TreeHubQueue {\n${fields.join('\n')}\n}\n${PR_FRAGMENT}`;
}

// ---------- Parsing ----------

interface Login {
  login: string;
}

/** The subset of the GraphQL PullRequest used by the rules. */
export interface PRNode {
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  mergedAt: string | null;
  closedAt: string | null;
  updatedAt: string;
  author: Login | null;
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  headRefOid: string;
  viewerLatestReview: {state: string; submittedAt: string | null; commit: {oid: string} | null} | null;
  viewerLatestReviewRequest: {id: string} | null;
  reviewRequests: {nodes: Array<{requestedReviewer: {__typename: string; login?: string} | null}>};
  commits: {totalCount: number; nodes: Array<{commit: {oid: string; committedDate: string}}>};
  lastCommit: {nodes: Array<{commit: {statusCheckRollup: {state: string} | null}}>};
  reviewThreads: {nodes: Array<{comments: {nodes: Array<{author: Login | null; createdAt: string; url: string}>}}>};
  timelineItems: {
    nodes: Array<{
      __typename: string;
      createdAt?: string;
      actor?: Login | null;
      requestedReviewer?: {__typename: string; login?: string} | null;
    }>;
  };
}

export interface QueueQueryResult {
  data?: Record<string, {pullRequest: PRNode | null} | null> | null;
  errors?: Array<{message: string; path?: Array<string | number>}>;
}

/** Splits a batched GraphQL response per pull request (same order as the refs). */
export function readQueueResult(refs: PRRef[], result: QueueQueryResult): Array<PRNode | {error: string}> {
  return refs.map((ref, index) => {
    const alias = `pr${index}`;
    const node = result.data && result.data[alias] && result.data[alias].pullRequest;
    if (node) return node;
    const error = (result.errors || []).find((e) => e.path && e.path[0] === alias);
    return {error: error ? error.message : `Could not load ${ref.repo}#${ref.number}`};
  });
}

// ---------- The log of changes ----------
// GitHub's search, sorted by update, is read like a log of what happened on the pull requests of the user. How far it
// was read is kept by the backend, with the states it led to.

// Every status that puts a finished pull request back to review (needsReviewAgain) comes from one of these: replies
// and mentions (involves), commits after a review (reviewed-by) and review requests, also of the user's teams.
const LOGS = {involved: 'involves:@me', reviewed: 'reviewed-by:@me', requested: 'review-requested:@me'};

// GitHub doesn't return more results of a search
const MAX_LOG_LENGTH = 1000;

/** A page of one of the logs: the first one, or the one after a cursor. */
export interface LogPage {
  log: keyof typeof LOGS;
  after?: string;
}

export const FIRST_LOG_PAGES: LogPage[] = [{log: 'involved'}, {log: 'reviewed'}, {log: 'requested'}];

/** Builds the query reading pages of the logs since a time. */
export function buildLogQuery(since: string, pages: LogPage[]): string {
  // To the second, as GitHub's times. The latest first: what changes while reading the pages moves to the start, so
  // it can't push others out of the pages left, and the next pull finds it.
  const updated = `updated:>=${new Date(since).toISOString().slice(0, 19)}Z sort:updated-desc`;
  const searches = pages.map(({log, after}) => {
    const query = JSON.stringify(`is:pr ${LOGS[log]} ${updated}`);
    return `  ${log}: search(type: ISSUE, query: ${query}, first: 100${after ? `, after: ${JSON.stringify(after)}` : ''}) { ...Log }`;
  });
  return `query TreeHubLog {\n${searches.join('\n')}\n}
fragment Log on SearchResultItemConnection {
  issueCount
  pageInfo { hasNextPage endCursor }
  nodes { ... on PullRequest { url updatedAt } }
}`;
}

export type LogQueryData = Partial<
  Record<
    LogPage['log'],
    {
      issueCount: number;
      pageInfo: {hasNextPage: boolean; endCursor?: string | null};
      nodes: Array<{url?: string; updatedAt?: string} | null>;
    }
  >
>;

/**
 * Adds to `changes` when the pull requests of the pages were last updated, by their lowercased URL. Returns the pages
 * left to read, or undefined if a log is too long for GitHub to return it all.
 */
export function readLogPages(data: LogQueryData, changes: Map<string, string>): LogPage[] | undefined {
  const left: LogPage[] = [];
  for (const [log, page] of Object.entries(data)) {
    if (page.issueCount > MAX_LOG_LENGTH) return undefined;
    for (const node of page.nodes) {
      if (node && node.url && node.updatedAt) changes.set(node.url.toLowerCase(), node.updatedAt);
    }
    const {hasNextPage, endCursor} = page.pageInfo;
    if (hasNextPage && endCursor) left.push({log: log as LogPage['log'], after: endCursor});
  }
  return left;
}

// GitHub records some events, like mentions, seconds after the update they came with
const SETTLE_MS = 60 * 1000;

// Pull requests without updates for this long aren't read, unless the log has them
const IDLE_MS = 90 * 24 * 60 * 60 * 1000;

const isSettled = (state: PRState) => Date.parse(state.fetchedAt) >= Date.parse(state.updatedAt) + SETTLE_MS;

/**
 * Whether a pull reads a pull request, given the changes of the log by the lowercased URL GitHub gave for them (the
 * repository may have been renamed). Without a log, at the first pull or if it is too long, all are read instead.
 * Never those last updated over 3 months ago, unless the log has them.
 */
export function shouldRead({state, finishedAt}: QueuedPR, changes: Map<string, string> | undefined, now: number): boolean {
  if (!state || state.error) return true;
  const updatedAt = changes && changes.get(state.url.toLowerCase());
  // Or read too shortly after the update to have shown everything
  if (updatedAt && (updatedAt !== state.updatedAt || !isSettled(state))) return true;
  if (Date.parse(state.updatedAt) < now - IDLE_MS) return false;
  // Those to review every time: their checks and merge conflicts change without updating them, so the log misses that
  return !finishedAt || !changes;
}

/** What a browser read of a pull request on GitHub, or why it could not. */
export type PRRead = {at: string} & ({state: PRState; title: string} | {error: string});

// The server keeps 8 KB per pull request
const MAX_ERROR_LENGTH = 500;

const contentOf = (state: PRState) => JSON.stringify({...state, fetchedAt: undefined});

/** What to save of a pull request after reading it; undefined when nothing changed. */
export function stateToSave(entry: QueuedPR, read: PRRead): {state: PRState; title?: string} | undefined {
  const {state} = entry;
  if ('error' in read) {
    const error = read.error.slice(0, MAX_ERROR_LENGTH);
    if (state && state.error === error) return undefined;
    const url = `https://github.com/${entry.repo}/pull/${entry.number}`;
    const unread: PRState = {url, author: null, state: 'open', updatedAt: read.at, statuses: [], fetchedAt: read.at};
    return {state: {...(state || unread), error}};
  }
  const title = read.title === entry.title ? undefined : read.title;
  if (state && title === undefined && isSettled(state) && contentOf(state) === contentOf(read.state)) return undefined;
  return {state: read.state, title};
}

// ---------- Rules ----------

const same = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();
const after = (a: string | null | undefined, b: string | null | undefined) => !!a && (!b || Date.parse(a) > Date.parse(b));
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

// "Updated" ignores activity within this margin of the last visit (e.g. the visit itself).
const SEEN_MARGIN_MS = 60 * 1000;

const inOrder = (statuses: Status[]) => statuses.sort((a, b) => STATUS_ORDER.indexOf(a.key) - STATUS_ORDER.indexOf(b.key));

/** Computes the independent statuses of a pull request for the signed-in user, by their GitHub handle. */
export function computeStatuses(pr: PRNode, me: string): Status[] {
  const statuses: Status[] = [];
  const open = pr.state === 'OPEN';
  const mine = same(pr.author && pr.author.login, me);
  const add = (status: Status) => statuses.push(status);

  // What asks for attention doesn't depend on whether it is still open: the user says when they are finished with it.

  // Review requested from me, directly or through a team
  const direct = pr.reviewRequests.nodes.some((node) => node.requestedReviewer && same(node.requestedReviewer.login, me));
  if (direct || pr.viewerLatestReviewRequest) {
    // Through a team: any team, as reading which one takes a scope the token lacks (read:org)
    const requests = pr.timelineItems.nodes.filter(
      ({__typename, requestedReviewer: to}) =>
        __typename === 'ReviewRequestedEvent' && to && (direct ? same(to.login, me) : to.__typename === 'Team')
    );
    const at = requests.length ? requests[requests.length - 1].createdAt : undefined;
    add({key: 'review_requested', label: 'Review requested', tone: 'accent', attention: true, at});
  }

  // My latest review (an approval is its own status), and commits pushed after it
  const review = pr.viewerLatestReview;
  if (review && !mine) {
    const at = review.submittedAt || undefined;
    if (review.state === 'APPROVED') {
      add({key: 'approved_by_you', label: 'Approved by you', tone: 'success', attention: false, at});
    } else {
      const labels: Record<string, [string, Tone]> = {
        CHANGES_REQUESTED: ['You requested changes', 'danger'],
        COMMENTED: ['You commented', 'neutral'],
        DISMISSED: ['Your review was dismissed', 'neutral']
      };
      const [label, tone] = labels[review.state] || ['You reviewed', 'neutral'];
      add({key: 'reviewed', label, tone, attention: false, at});
    }

    const reviewedOid = review.commit && review.commit.oid;
    if (reviewedOid && reviewedOid !== pr.headRefOid) {
      const commits = pr.commits.nodes;
      const index = commits.findIndex((node) => node.commit.oid === reviewedOid);
      const latest = commits.length ? commits[commits.length - 1].commit.committedDate : undefined;
      add({
        key: 'new_commits',
        // The reviewed commit is missing from the history after a force push
        label: index >= 0 ? `${plural(commits.length - index - 1, 'new commit')} since your review` : 'New commits since your review',
        tone: 'attention',
        attention: true,
        at: latest
      });
    }
  }

  // Replies after my last comment in each review thread I took part in
  const repliers = new Map<string, {at: string; url: string}>();
  for (const thread of pr.reviewThreads.nodes) {
    const comments = thread.comments.nodes;
    let myLast = -1;
    comments.forEach((comment, index) => {
      if (comment.author && same(comment.author.login, me)) myLast = index;
    });
    if (myLast < 0) continue;
    for (const comment of comments.slice(myLast + 1)) {
      if (!comment.author || same(comment.author.login, me)) continue;
      const known = repliers.get(comment.author.login);
      if (!known || after(comment.createdAt, known.at)) {
        repliers.set(comment.author.login, {at: comment.createdAt, url: comment.url});
      }
    }
  }
  if (repliers.size) {
    const replies = Array.from(repliers.entries()).sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at));
    const [, latest] = replies[0];
    add({
      key: 'replies',
      label: `Replies from ${replies.map(([login]) => '@' + login).join(', ')}`,
      tone: 'attention',
      attention: true,
      at: latest.at,
      users: replies.map(([login]) => login),
      url: latest.url
    });
  }

  // Last time I was @mentioned
  const mentions = pr.timelineItems.nodes
    .filter((item) => item.__typename === 'MentionedEvent' && item.actor && same(item.actor.login, me))
    .map((item) => item.createdAt as string)
    .sort();
  if (mentions.length) {
    const at = mentions[mentions.length - 1];
    add({key: 'mentioned', label: 'Mentioned you', tone: 'attention', attention: true, at});
  }

  // Review decision, whoever reviewed
  if (open && pr.reviewDecision === 'CHANGES_REQUESTED') {
    add({key: 'changes_requested', label: 'Changes requested', tone: 'danger', attention: false});
  } else if (open && pr.reviewDecision === 'APPROVED') {
    add({key: 'approved', label: 'Approved', tone: 'success', attention: false});
  }

  // Checks of the head commit
  const lastCommit = pr.lastCommit.nodes[0];
  const checks = lastCommit && lastCommit.commit.statusCheckRollup && lastCommit.commit.statusCheckRollup.state;
  if (open && (checks === 'FAILURE' || checks === 'ERROR')) {
    add({key: 'checks_failing', label: 'Checks failing', tone: 'danger', attention: false});
  } else if (open && (checks === 'PENDING' || checks === 'EXPECTED')) {
    add({key: 'checks_pending', label: 'Checks running', tone: 'neutral', attention: false});
  } else if (open && checks === 'SUCCESS') {
    add({key: 'checks_passing', label: 'Checks passing', tone: 'success', attention: false});
  }

  if (open && pr.mergeable === 'CONFLICTING') {
    add({key: 'conflicts', label: 'Merge conflicts', tone: 'danger', attention: false});
  }

  // Lifecycle
  if (pr.state === 'MERGED') {
    add({key: 'merged', label: 'Merged', tone: 'done', attention: false, at: pr.mergedAt || undefined});
  } else if (pr.state === 'CLOSED') {
    add({key: 'closed', label: 'Closed', tone: 'danger', attention: false, at: pr.closedAt || undefined});
  } else if (pr.isDraft) {
    add({key: 'draft', label: 'Draft', tone: 'neutral', attention: false});
  } else {
    const ready = pr.timelineItems.nodes.filter((item) => item.__typename === 'ReadyForReviewEvent');
    const at = ready.length ? ready[ready.length - 1].createdAt : undefined;
    add({key: 'ready', label: 'Ready for review', tone: 'success', attention: false, at});
  }

  if (mine) add({key: 'yours', label: 'Your pull request', tone: 'neutral', attention: false});

  return inOrder(statuses);
}

// What the user settles by looking at it
const SETTLED_BY_LOOKING: StatusKey[] = ['replies', 'mentioned'];

/** The statuses of a queued pull request now, depending on when the user last opened it. */
export function currentStatuses({state, lastSeenAt}: QueuedPR): Status[] {
  if (!state) return [];
  const statuses = state.statuses.map((status) =>
    SETTLED_BY_LOOKING.includes(status.key) ? {...status, attention: after(status.at, lastSeenAt)} : status
  );
  if (!state.error && lastSeenAt && Date.parse(state.updatedAt) > Date.parse(lastSeenAt) + SEEN_MARGIN_MS) {
    statuses.push({key: 'updated', label: 'Updated since you looked', tone: 'accent', attention: true, at: state.updatedAt});
  }
  return inOrder(statuses);
}

export function stateOf(pr: PRNode): PRStateName {
  if (pr.state === 'MERGED') return 'merged';
  if (pr.state === 'CLOSED') return 'closed';
  return pr.isDraft ? 'draft' : 'open';
}

/** The state of a pull request read on GitHub. */
export function toPRState(node: PRNode, me: string, now: string): PRState {
  return {
    url: node.url,
    author: node.author ? node.author.login : null,
    state: stateOf(node),
    updatedAt: node.updatedAt,
    headOid: node.headRefOid,
    statuses: computeStatuses(node, me),
    fetchedAt: after(node.updatedAt, now) ? node.updatedAt : now
  };
}

/** Whether a queued pull request needs the user's attention: only until they finish reviewing it, even once merged. */
export function needsAttention(entry: QueuedPR): boolean {
  return !entry.finishedAt && currentStatuses(entry).some((status) => status.attention);
}

/**
 * Whether a finished pull request goes back to review: something that came after the user finished needs their
 * attention. Any other activity ("updated", e.g. merging it or a comment to someone else) doesn't count.
 */
export function needsReviewAgain(entry: QueuedPR): boolean {
  const {finishedAt, finishedHeadOid, state} = entry;
  // Read before the user finished: nothing new in it
  if (!finishedAt || !state || !after(state.fetchedAt, finishedAt)) return false;
  return currentStatuses(entry).some(({key, attention, at}) => {
    if (!attention || key === 'updated') return false;
    // Commits may be older than their push
    if (key === 'new_commits' && finishedHeadOid && state.headOid) return state.headOid !== finishedHeadOid;
    return after(at, finishedAt);
  });
}

/** What the user knows of a queued pull request: what was last read of it, as the pages show nothing else. */
export function knownOf({state}: QueuedPR, now: string): Pick<FinishedRef, 'asOf' | 'headOid'> {
  return state ? {asOf: state.fetchedAt, headOid: state.headOid} : {asOf: now};
}

/** Key of a pull request in caches: "owner/name#number", lowercased. */
export function prKey(ref: PRRef): string {
  return `${ref.repo.toLowerCase()}#${ref.number}`;
}
