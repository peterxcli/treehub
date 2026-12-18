// The user's activity on GitHub, day by day: what they pushed, opened, reviewed and commented, and the reviews asked
// of them. It is read from GitHub's list of the user's events, completed with the commits of each push and the titles
// of the pull requests, then kept by the TreeHub server (see pullActivity in hub.ts).
// Pure functions only (no chrome.* or fetch) so they can be unit tested with Node.
import type {PRRef} from './status.ts';

export type ActivityKind =
  | 'push'
  | 'branch_created'
  | 'tag_created'
  | 'repo_created'
  | 'forked'
  | 'pr_opened'
  | 'pr_merged'
  | 'pr_closed'
  | 'pr_reopened'
  | 'review'
  | 'review_comment'
  | 'comment'
  | 'commit_comment'
  | 'issue_opened'
  | 'issue_closed'
  | 'issue_reopened'
  | 'release'
  | 'review_requested';

export interface ActivityCommit {
  oid: string;
  title: string;
}

/** Something that happened. The TreeHub server keeps it as JSON, for all the browsers of the user. */
export interface ActivityEntry {
  /** From GitHub's own id of it: saving it again changes nothing. */
  id: string;
  at: string;
  kind: ActivityKind;
  /** The repository of the pull request or issue it is about, else the one it happened in. */
  repo: string;
  /** The pull request or issue it is about. */
  number?: number;
  /** An issue rather than a pull request. */
  issue?: boolean;
  title?: string;
  /** Where to look on GitHub. */
  url: string;
  /** The branch pushed to or created. */
  branch?: string;
  /** The user's commits among those pushed, the latest first. At most MAX_COMMITS. */
  commits?: ActivityCommit[];
  /** How many they are. Absent when GitHub didn't tell. */
  commitCount?: number;
  /** There may be more commits than counted. */
  more?: boolean;
  /** Of a review. */
  state?: 'approved' | 'changes_requested' | 'commented';
  /** The comments on the code that came with a review, and how many of them answer other comments. */
  comments?: number;
  replies?: number;
  /** Who asked for the review. */
  by?: string;
  /** A tag, a release, a fork or a commit commented on. */
  name?: string;
}

const MAX_COMMITS = 20;
// How far the clock of a commit may be ahead of GitHub's
const CLOCK_SLACK_MS = 60 * 1000;
const MAX_TITLE_LENGTH = 200;
const MAX_COMMIT_TITLE_LENGTH = 100;
// The server keeps 4 KB per entry
const MAX_ENTRY_BYTES = 3800;

const cut = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);
const sameName = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();
const github = (path: string) => `https://github.com/${path}`;

// ---------- GitHub's events ----------

/** An event of GET /users/{login}/events. Its payload depends on its type. */
export interface GitHubEvent {
  id: string;
  type: string;
  created_at: string;
  repo: {name: string};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  payload: any;
}

/** The id of the entry of an event. */
export const eventKey = (event: {id: string}) => `event:${event.id}`;

/** An entry, and what is still to read on GitHub to complete it. */
export interface Lookup {
  entry: ActivityEntry;
  /** The commits of a push: from its head back to the commit the branch was at before. */
  push?: {repo: string; head: string; before: string};
  /**
   * The commits of a new branch: those `head` (a commit of the branch, else the branch as it is now) has more than the
   * default branch, and that were made by the time it was created.
   */
  created?: {repo: string; head: string};
  /** The title of the pull request. */
  pull?: PRRef;
}

const PR_ACTIONS: Record<string, ActivityKind> = {opened: 'pr_opened', merged: 'pr_merged', closed: 'pr_closed', reopened: 'pr_reopened'};
const ISSUE_ACTIONS: Record<string, ActivityKind> = {opened: 'issue_opened', closed: 'issue_closed', reopened: 'issue_reopened'};
const REVIEW_STATES = ['approved', 'changes_requested', 'commented'] as const;

const isCodeComment = (event: GitHubEvent) => event.type === 'PullRequestReviewCommentEvent' && event.payload.action === 'created';
const isReview = (event: GitHubEvent) => event.type === 'PullRequestReviewEvent' && event.payload.action === 'created';
/** The review a comment on the code came with, or the comment itself if GitHub doesn't tell. */
const reviewOf = ({payload}: GitHubEvent) => String(payload.comment.pull_request_review_id || `comment ${payload.comment.id}`);

/**
 * The entries of the events that aren't `seen` yet (by {@link eventKey}) and happened since `from`, the oldest first,
 * each with what is left to read for it. Events that say little (labels, deleted branches, stars) are left out.
 */
export function readEvents(events: GitHubEvent[], seen: ReadonlySet<string>, from: number): Lookup[] {
  // GitHub doesn't list them in the order they happened
  const sorted = [...events].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const found = new Set<string>();
  const fresh = sorted.filter((event) => {
    const key = eventKey(event);
    if (seen.has(key) || found.has(key) || !(Date.parse(event.created_at) >= from)) return false;
    found.add(key);
    return true;
  });

  // Comments on the code come with a review, which says how many they are
  const comments = new Map<string, GitHubEvent[]>();
  const reviews = new Set<string>();
  for (const event of fresh) {
    try {
      if (isCodeComment(event)) comments.set(reviewOf(event), [...(comments.get(reviewOf(event)) || []), event]);
      if (isReview(event)) reviews.add(String(event.payload.review.id));
    } catch {
      // Not the payload expected of this type of event
    }
  }

  const lookups: Lookup[] = [];
  for (const event of fresh) {
    try {
      const lookup = readEvent(event, sorted, comments);
      if (lookup) lookups.push(lookup);
    } catch {
      // As above
    }
  }
  // Comments whose review isn't among the events, e.g. it was listed before them: they count on their own
  for (const [review, own] of comments) {
    if (reviews.has(review)) continue;
    const last = own[own.length - 1];
    const {number} = last.payload.pull_request;
    const entry: ActivityEntry = {
      id: eventKey(own[0]),
      at: last.created_at,
      kind: 'review_comment',
      repo: last.repo.name,
      number,
      url: last.payload.comment.html_url,
      ...countComments(own)
    };
    lookups.push({entry, pull: {repo: entry.repo, number}});
  }
  return lookups.sort((a, b) => Date.parse(a.entry.at) - Date.parse(b.entry.at));
}

function countComments(comments: GitHubEvent[]): Pick<ActivityEntry, 'comments' | 'replies'> {
  const replies = comments.filter((comment) => comment.payload.comment.in_reply_to_id).length;
  return comments.length ? {comments: comments.length, replies: replies || undefined} : {};
}

function readEvent(event: GitHubEvent, all: GitHubEvent[], comments: Map<string, GitHubEvent[]>): Lookup | undefined {
  const {payload} = event;
  const repo = event.repo.name;
  const entry = (kind: ActivityKind, url: string, more: Partial<ActivityEntry> = {}): ActivityEntry => ({
    id: eventKey(event),
    at: event.created_at,
    kind,
    repo,
    url,
    ...more
  });
  const pull = (number: number): PRRef => ({repo, number});

  switch (event.type) {
    case 'PushEvent': {
      const ref: string = payload.ref;
      if (!ref.startsWith('refs/heads/')) return undefined;
      const {head, before} = payload as {head: string; before: string};
      return {
        entry: entry('push', github(`${repo}/compare/${before}...${head}`), {branch: ref.slice('refs/heads/'.length)}),
        push: {repo, head, before}
      };
    }
    case 'CreateEvent': {
      const name: string | null = payload.ref;
      if (payload.ref_type === 'repository') return {entry: entry('repo_created', github(repo))};
      if (!name) return undefined;
      if (payload.ref_type === 'tag') return {entry: entry('tag_created', github(`${repo}/tree/${name}`), {name})};
      if (payload.ref_type !== 'branch') return undefined;
      const later = all.filter((other) => Date.parse(other.created_at) >= Date.parse(event.created_at));
      return {
        entry: entry('branch_created', github(`${repo}/tree/${name}`), {branch: name}),
        created: {repo, head: headWhenCreated(repo, name, later) || name}
      };
    }
    case 'ForkEvent':
      return {entry: entry('forked', payload.forkee.html_url, {name: payload.forkee.full_name})};
    case 'PullRequestEvent': {
      const kind = payload.action === 'closed' && payload.pull_request.merged ? 'pr_merged' : PR_ACTIONS[payload.action];
      const number: number = payload.number || payload.pull_request.number;
      if (!kind) return undefined;
      return {entry: entry(kind, github(`${repo}/pull/${number}`), {number}), pull: pull(number)};
    }
    case 'PullRequestReviewEvent': {
      const state = REVIEW_STATES.find((s) => s === String(payload.review.state).toLowerCase());
      if (!isReview(event) || !state) return undefined;
      const {number} = payload.pull_request;
      const own = comments.get(String(payload.review.id)) || [];
      // A single comment is where to look
      const url: string = own.length === 1 ? own[0].payload.comment.html_url : payload.review.html_url;
      return {entry: entry('review', url, {number, state, ...countComments(own)}), pull: pull(number)};
    }
    case 'IssueCommentEvent': {
      if (payload.action !== 'created') return undefined;
      const {number, title, pull_request: isPull} = payload.issue;
      return {entry: entry('comment', payload.comment.html_url, {number, title, issue: isPull ? undefined : true})};
    }
    case 'CommitCommentEvent':
      return {entry: entry('commit_comment', payload.comment.html_url, {name: String(payload.comment.commit_id).slice(0, 7)})};
    case 'IssuesEvent': {
      const kind = ISSUE_ACTIONS[payload.action];
      const {number, title, html_url: url} = payload.issue;
      return kind && {entry: entry(kind, url, {number, title, issue: true})};
    }
    case 'ReleaseEvent': {
      const {name, tag_name: tag, html_url: url} = payload.release;
      return payload.action === 'published' ? {entry: entry('release', url, {name: name || tag})} : undefined;
    }
  }
  return undefined;
}

/**
 * A commit of a new branch, whose event doesn't tell where it was: the one before the user's next push to it, else
 * the head of the pull request opened from it. Either may be later than where the branch was created: others may
 * have pushed to it before, and GitHub tells the head of a pull request as it is now.
 */
function headWhenCreated(repo: string, branch: string, later: GitHubEvent[]): string | undefined {
  const push = later.find(({type, payload, repo: where}) => type === 'PushEvent' && where.name === repo && payload.ref === `refs/heads/${branch}`);
  if (push) return push.payload.before;
  for (const {type, payload} of later) {
    const head = type === 'PullRequestEvent' && payload.action === 'opened' && payload.pull_request && payload.pull_request.head;
    if (head && head.ref === branch && head.repo && String(head.repo.url).toLowerCase().endsWith(`/repos/${repo.toLowerCase()}`)) {
      return head.sha;
    }
  }
  return undefined;
}

// ---------- What the events don't tell ----------

/** Something to read on GitHub for some entries. */
export type DetailRequest =
  | {type: 'push' | 'created'; key: string; repo: string; head: string}
  | {type: 'pull'; key: string; repo: string; number: number};

/** Requests read per GraphQL query. */
export const DETAILS_BATCH_SIZE = 20;

const requestOf = ({push, created, pull}: Lookup): DetailRequest | undefined => {
  if (push) return {type: 'push', key: `push:${push.repo}@${push.head}`, repo: push.repo, head: push.head};
  if (created) return {type: 'created', key: `created:${created.repo}@${created.head}`, repo: created.repo, head: created.head};
  return pull && {type: 'pull', key: `pull:${pull.repo.toLowerCase()}#${pull.number}`, repo: pull.repo, number: pull.number};
};

/** What is to read for the lookups, each thing once. */
export function detailRequests(lookups: Lookup[]): DetailRequest[] {
  const requests = new Map<string, DetailRequest>();
  for (const lookup of lookups) {
    const request = requestOf(lookup);
    if (request) requests.set(request.key, request);
  }
  return [...requests.values()];
}

const DETAILS_FRAGMENTS = {
  Committed: 'fragment Committed on Commit { oid messageHeadline committedDate author { user { login } } committer { user { login } } }',
  OfPull: 'fragment OfPull on Commit { associatedPullRequests(first: 5) { nodes { number title headRefName repository { nameWithOwner } } } }'
};

/** Builds one GraphQL query for several requests, each under the alias `d<index>`. */
export function buildDetailsQuery(requests: DetailRequest[]): string {
  const fields = requests.map((request, index) => {
    const [owner, name] = request.repo.split('/');
    const repository = `  d${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)})`;
    if (request.type === 'pull') return `${repository} { pullRequest(number: ${Math.floor(request.number)}) { title } }`;
    const head = JSON.stringify(request.head);
    if (request.type === 'push') {
      return `${repository} { object(expression: ${head}) { ... on Commit { ...OfPull history(first: 30) { nodes { ...Committed } } } } }`;
    }
    return `${repository} {
    object(expression: ${head}) { ... on Commit { ...OfPull } }
    defaultBranchRef { compare(headRef: ${head}) { commits(last: 30) { totalCount nodes { ...Committed } } } }
  }`;
  });
  const query = `query TreeHubActivity {\n${fields.join('\n')}\n}`;
  // GitHub refuses a query with a fragment it doesn't use
  const fragments = Object.entries(DETAILS_FRAGMENTS).filter(([name]) => query.includes(`...${name}`));
  return [query, ...fragments.map(([, fragment]) => fragment)].join('\n');
}

export interface CommitNode {
  oid: string;
  messageHeadline: string;
  committedDate: string;
  author: {user: {login: string} | null} | null;
  committer: {user: {login: string} | null} | null;
}

interface PullNode {
  number: number;
  title: string;
  headRefName: string;
  repository: {nameWithOwner: string};
}

/** What GitHub answered for a request. */
export interface DetailNode {
  pullRequest?: {title: string} | null;
  object?: {associatedPullRequests?: {nodes: PullNode[]}; history?: {nodes: CommitNode[]}} | null;
  defaultBranchRef?: {compare: {commits: {totalCount: number; nodes: CommitNode[]}} | null} | null;
}

export type DetailsData = Record<string, DetailNode | null>;

/** Adds what a query returned to `details`, by the key of its requests. Those GitHub can't read are left out. */
export function readDetails(requests: DetailRequest[], data: DetailsData | null | undefined, details: Map<string, DetailNode>): void {
  requests.forEach((request, index) => {
    const node = data && data[`d${index}`];
    if (node) details.set(request.key, node);
  });
}

/**
 * The commits of the user among those pushed: those they committed, else those they wrote (commits made on GitHub
 * are committed by GitHub), else those of nobody GitHub knows, e.g. made with an email that isn't of the user's
 * account. So merging the main branch into theirs, or rebasing on it, doesn't count the commits of others it brings.
 */
export function ownCommits(commits: CommitNode[], me: string): CommitNode[] {
  const loginOf = (person: CommitNode['author']) => (person && person.user ? person.user.login : undefined);
  const committed = commits.filter((commit) => sameName(loginOf(commit.committer), me));
  if (committed.length) return committed;
  const written = commits.filter((commit) => sameName(loginOf(commit.author), me));
  return written.length ? written : commits.filter((commit) => !loginOf(commit.author) && !loginOf(commit.committer));
}

/**
 * The entries of the lookups, completed with what was read on GitHub. A push without a commit of the user is left
 * out: it brought the commits of others along, e.g. to a fork.
 */
export function applyDetails(lookups: Lookup[], details: Map<string, DetailNode>, me: string): ActivityEntry[] {
  return lookups.flatMap((lookup) => {
    const request = requestOf(lookup);
    const node = request && details.get(request.key);
    const {entry, push} = lookup;
    if (!node) return [entry];
    if (lookup.pull) return [node.pullRequest ? {...entry, title: node.pullRequest.title} : entry];

    const completed = {...entry};
    let commits: CommitNode[] | undefined;
    let more = false;
    if (push && node.object && node.object.history) {
      // The latest first: down to where the branch was
      const {nodes} = node.object.history;
      const before = nodes.findIndex((commit) => commit.oid === push.before);
      commits = before < 0 ? nodes : nodes.slice(0, before);
      // Not there: a push of many commits, or one that rewrote the branch
      more = before < 0;
    } else if (!push && node.defaultBranchRef && node.defaultBranchRef.compare) {
      const {nodes, totalCount} = node.defaultBranchRef.compare.commits;
      // Those the branch had then: what was read may be where it got to later
      const until = Date.parse(entry.at) + CLOCK_SLACK_MS;
      commits = [...nodes].reverse().filter((commit) => !(Date.parse(commit.committedDate) > until));
      more = totalCount > nodes.length;
    }
    if (commits) {
      const own = ownCommits(commits, me);
      if (push && !own.length) return [];
      completed.commits = own.slice(0, MAX_COMMITS).map(({oid, messageHeadline}) => ({oid, title: cut(messageHeadline, MAX_COMMIT_TITLE_LENGTH)}));
      completed.commitCount = own.length;
      // All that were read are the user's: so may be those further back
      if (more && own.length === commits.length) completed.more = true;
    }

    // The pull request of the branch, perhaps in the repository it was forked from
    const pulls = (node.object && node.object.associatedPullRequests && node.object.associatedPullRequests.nodes) || [];
    const ofBranch = pulls.find((pr) => pr.headRefName === entry.branch);
    if (ofBranch) Object.assign(completed, {repo: ofBranch.repository.nameWithOwner, number: ofBranch.number, title: ofBranch.title});
    return [completed];
  });
}

/** The entry as the server takes it: with texts and commits cut to fit. */
export function fitEntry(entry: ActivityEntry): ActivityEntry {
  const fitted = {...entry};
  if (fitted.title) fitted.title = cut(fitted.title.trim(), MAX_TITLE_LENGTH);
  const bytes = () => new TextEncoder().encode(JSON.stringify(fitted)).length;
  while (fitted.commits && fitted.commits.length > 1 && bytes() > MAX_ENTRY_BYTES) fitted.commits = fitted.commits.slice(0, -1);
  return fitted;
}

// ---------- Reviews asked of the user ----------
// Someone else's doing, so not among the user's events: they are read on the pull requests that ask for the user's
// review, or that the user reviewed, and changed since.

const ASKED = {requested: 'review-requested:@me', reviewed: 'reviewed-by:@me'};

export interface AskedPage {
  search: keyof typeof ASKED;
  after?: string;
}

export const FIRST_ASKED_PAGES: AskedPage[] = [{search: 'requested'}, {search: 'reviewed'}];

export function buildAskedQuery(since: number, pages: AskedPage[]): string {
  const updated = `updated:>=${new Date(since).toISOString().slice(0, 19)}Z sort:updated-desc`;
  const searches = pages.map(({search, after}) => {
    const query = JSON.stringify(`is:pr ${ASKED[search]} ${updated}`);
    return `  ${search}: search(type: ISSUE, query: ${query}, first: 50${after ? `, after: ${JSON.stringify(after)}` : ''}) { ...Asked }`;
  });
  return `query TreeHubAsked {\n${searches.join('\n')}\n}
fragment Asked on SearchResultItemConnection {
  pageInfo { hasNextPage endCursor }
  nodes {
    ... on PullRequest {
      number
      title
      url
      repository { nameWithOwner }
      timelineItems(last: 20, itemTypes: [REVIEW_REQUESTED_EVENT]) {
        nodes { ... on ReviewRequestedEvent { id createdAt actor { login } requestedReviewer { ... on User { login } } } }
      }
    }
  }
}`;
}

export type AskedData = Partial<
  Record<
    AskedPage['search'],
    {
      pageInfo: {hasNextPage: boolean; endCursor?: string | null};
      nodes: Array<{
        number?: number;
        title?: string;
        url?: string;
        repository?: {nameWithOwner: string};
        timelineItems?: {
          nodes: Array<{id?: string; createdAt?: string; actor?: {login: string} | null; requestedReviewer?: {login?: string} | null} | null>;
        };
      } | null>;
    }
  >
>;

/**
 * Adds to `entries` the reviews that others asked of the user since a time, by their id. Returns the pages left to
 * read.
 */
export function readAskedPages(data: AskedData, me: string, since: number, entries: Map<string, ActivityEntry>): AskedPage[] {
  const left: AskedPage[] = [];
  for (const [search, page] of Object.entries(data)) {
    for (const pr of page.nodes) {
      if (!pr || !pr.number || !pr.url || !pr.repository || !pr.timelineItems) continue;
      for (const asked of pr.timelineItems.nodes) {
        if (!asked || !asked.id || !asked.createdAt || !(Date.parse(asked.createdAt) >= since)) continue;
        const by = asked.actor ? asked.actor.login : undefined;
        if (!sameName(asked.requestedReviewer && asked.requestedReviewer.login, me) || sameName(by, me)) continue;
        const id = `asked:${asked.id}`;
        entries.set(id, {
          id,
          at: asked.createdAt,
          kind: 'review_requested',
          repo: pr.repository.nameWithOwner,
          number: pr.number,
          title: pr.title,
          url: pr.url,
          by
        });
      }
    }
    const {hasNextPage, endCursor} = page.pageInfo;
    if (hasNextPage && endCursor) left.push({search: search as AskedPage['search'], after: endCursor});
  }
  return left;
}

// ---------- Showing it ----------

/** What happened on a pull request, an issue or a repository in a day. */
export interface ActivitySubject {
  key: string;
  repo: string;
  number?: number;
  issue?: boolean;
  title?: string;
  url: string;
  entries: ActivityEntry[];
}

/** Answering comments on the code, rather than reviewing it. */
const isReply = ({comments, replies}: ActivityEntry) => !!comments && comments === replies;

/**
 * Groups the entries of a day by what they are about, in their order. Answers to several comments of a pull request,
 * one after the other, count as one entry: on GitHub, each is a review of its own.
 */
export function groupSubjects(entries: ActivityEntry[]): ActivitySubject[] {
  const subjects = new Map<string, ActivitySubject>();
  for (const entry of entries) {
    const {repo, number, issue} = entry;
    const key = `${repo.toLowerCase()}#${number || 0}`;
    let subject = subjects.get(key);
    if (!subject) {
      const url = number ? github(`${repo}/${issue ? 'issues' : 'pull'}/${number}`) : github(repo);
      subjects.set(key, (subject = {key, repo, number, issue, url, entries: []}));
    }
    subject.title = subject.title || entry.title;
    const last = subject.entries[subject.entries.length - 1];
    if (last && isReply(last) && isReply(entry)) {
      const answers = last.comments! + entry.comments!;
      subject.entries[subject.entries.length - 1] = {...last, comments: answers, replies: answers};
    } else {
      subject.entries.push(entry);
    }
  }
  return [...subjects.values()];
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function commitsOf({commitCount, more}: ActivityEntry): string {
  if (commitCount === undefined) return 'commits';
  return more ? `${commitCount}+ commits` : plural(commitCount, 'commit');
}

/** What an entry says, without what its subject shows already (the pull request, the repository). */
export function labelOf(entry: ActivityEntry): string {
  const {kind, branch = '', name = '', comments = 0} = entry;
  const withComments = comments ? ` with ${plural(comments, 'comment')}` : '';
  switch (kind) {
    case 'push':
      return `Pushed ${commitsOf(entry)}${entry.number ? '' : ` to ${branch}`}`;
    case 'branch_created':
      return `Created the branch ${branch}${entry.commitCount ? ` with ${commitsOf(entry)}` : ''}`;
    case 'tag_created':
      return `Created the tag ${name}`;
    case 'repo_created':
      return 'Created the repository';
    case 'forked':
      return `Forked it to ${name}`;
    case 'pr_opened':
      return 'Opened the pull request';
    case 'pr_merged':
      return 'Merged it';
    case 'pr_closed':
      return 'Closed it';
    case 'pr_reopened':
      return 'Reopened it';
    case 'review':
      if (entry.state === 'approved') return `Approved${withComments}`;
      if (entry.state === 'changes_requested') return `Requested changes${withComments}`;
      return isReply(entry) ? `Replied to ${plural(comments, 'comment')}` : `Reviewed${withComments}`;
    case 'review_comment':
      if (isReply(entry)) return `Replied to ${plural(comments, 'comment')}`;
      return `Commented on the code${comments > 1 ? ` ${comments} times` : ''}`;
    case 'comment':
      return 'Commented';
    case 'commit_comment':
      return `Commented on the commit ${name}`;
    case 'issue_opened':
      return 'Opened the issue';
    case 'issue_closed':
      return 'Closed it';
    case 'issue_reopened':
      return 'Reopened it';
    case 'release':
      return `Published the release ${name}`;
    case 'review_requested':
      return entry.by ? `${entry.by} asked for your review` : 'Your review was asked for';
  }
}

/** The entries in a few numbers: "5 commits", "2 reviews"... */
export function summarize(entries: ActivityEntry[]): string[] {
  const count = (...kinds: ActivityKind[]) => entries.filter((entry) => kinds.includes(entry.kind)).length;
  const sum = (value: (entry: ActivityEntry) => number | undefined) => entries.reduce((total, entry) => total + (value(entry) || 0), 0);
  const parts = [
    plural(sum((entry) => entry.commitCount), 'commit'),
    `${plural(count('pr_opened'), 'pull request')} opened`,
    plural(entries.filter((entry) => entry.kind === 'review' && !isReply(entry)).length, 'review'),
    plural(count('comment', 'commit_comment') + sum((entry) => entry.comments), 'comment'),
    plural(count('review_requested'), 'review request')
  ];
  return parts.filter((part) => !part.startsWith('0 '));
}
