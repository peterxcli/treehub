// GitHub requests of the background worker: the log of changes, statuses of queued pull requests, details of
// bookmarks, whether the user commented on a pull request, the user's activity, and the progress of their goals.
import {GITHUB_API} from '../config.ts';
import {
  DETAILS_BATCH_SIZE,
  FIRST_ASKED_PAGES,
  buildAskedQuery,
  buildDetailsQuery,
  readAskedPages,
  readDetails,
  type ActivityEntry,
  type AskedData,
  type AskedPage,
  type DetailNode,
  type DetailRequest,
  type DetailsData,
  type GitHubEvent
} from './activity.ts';
import {
  FIRST_GOALS_PAGES,
  LINKS_PAGE,
  buildGoalsQuery,
  buildLinksQuery,
  readGoalsPages,
  readLinks,
  scopeOf,
  type GoalsData,
  type LinkState,
  type LinksData,
  type Plan,
  type Progress
} from './goals.ts';
import {
  FIRST_LOG_PAGES,
  QUERY_BATCH_SIZE,
  buildLogQuery,
  buildQueueQuery,
  prKey,
  readLogPages,
  readQueueResult,
  toPRState,
  type LogPage,
  type LogQueryData,
  type PRRead,
  type PRRef,
  type QueueQueryResult
} from './status.ts';
import type {RepoDetails} from './storage.ts';

export class GitHubError extends Error {
  readonly status: number;
  /** The request and the response headers, to explain the error (lib/credentials.ts). */
  response?: {method: string; url: string; message: string; headers: Record<string, string>};

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GitHubError';
    this.status = status;
  }
}

// Headers GitHub lets browsers read (Access-Control-Expose-Headers) that explain refused requests
const EXPLAINING_HEADERS = [
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-resource',
  'x-oauth-scopes',
  'x-accepted-oauth-scopes',
  'x-github-sso',
  'retry-after'
];

const GRAPHQL = {method: 'POST', url: `${GITHUB_API}/graphql`};

function failure(status: number, message: string, response: Response, request = GRAPHQL): GitHubError {
  const error = new GitHubError(status, message);
  const headers: Record<string, string> = {};
  for (const name of EXPLAINING_HEADERS) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }
  error.response = {...request, message, headers};
  return error;
}

interface GraphQLResult<T> {
  data?: T | null;
  errors?: Array<{message: string; type?: string; path?: Array<string | number>}>;
}

async function graphql<T>(token: string, query: string): Promise<GraphQLResult<T>> {
  let response: Response;
  try {
    response = await fetch(GRAPHQL.url, {
      method: GRAPHQL.method,
      headers: {Authorization: `bearer ${token}`, 'Content-Type': 'application/json'},
      body: JSON.stringify({query})
    });
  } catch {
    throw new GitHubError(0, 'Cannot reach GitHub. Check your connection and try again.');
  }

  const json: (GraphQLResult<T> & {message?: string}) | null = await response.json().catch(() => null);
  if (response.status === 401) {
    const error = failure(401, 'GitHub rejected the access token. Please sign in again.', response);
    error.response!.message = (json && json.message) || 'Bad credentials';
    throw error;
  }
  if (!response.ok || !json) {
    throw failure(response.status, (json && json.message) || `GitHub failed (HTTP ${response.status}).`, response);
  }
  // Errors of the whole query come without data; others are per alias. GraphQL reports rate limits and
  // refusals (e.g. SAML single sign-on) with HTTP 200: they are told apart as 403s.
  if (!json.data && json.errors && json.errors.length) {
    const [first] = json.errors;
    const refused = first.type === 'RATE_LIMITED' || first.type === 'FORBIDDEN';
    throw failure(refused ? 403 : response.status, first.message, response);
  }
  return json;
}

/** Runs `task` over `items` with at most `limit` running at a time, keeping the order of results. */
async function mapLimit<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
  return results;
}

export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/** Errors that retrying with smaller requests cannot fix. */
function isFatal(err: unknown): boolean {
  return (
    !(err instanceof GitHubError) || err.status === 0 || err.status === 401 || err.status === 403 || /rate limit/i.test(err.message)
  );
}

/**
 * Reads `items` with one query per `size` of them, a few at a time: GitHub's secondary rate limits punish bursts.
 * A big query can time out on GitHub's side: it is split, down to single items, which `failed` is told of.
 */
async function readInBatches<T>(items: T[], size: number, read: (batch: T[]) => Promise<void>, failed: (item: T, err: Error) => void): Promise<void> {
  const readBatch = async (batch: T[]): Promise<void> => {
    try {
      await read(batch);
    } catch (err) {
      if (isFatal(err)) throw err;
      if (batch.length > 1) {
        const half = Math.ceil(batch.length / 2);
        await readBatch(batch.slice(0, half));
        await readBatch(batch.slice(half));
      } else {
        failed(batch[0], err as Error);
      }
    }
  };
  await mapLimit(chunk(items, size), 3, readBatch);
}

/** Reads pull requests and computes their statuses for `me`, by {@link prKey}. */
export async function fetchPullRequests(token: string, refs: PRRef[], me: string): Promise<Map<string, PRRead>> {
  const reads = new Map<string, PRRead>();
  const now = () => new Date().toISOString();
  await readInBatches(
    refs,
    QUERY_BATCH_SIZE,
    async (batch) => {
      const at = now();
      const result = await graphql<QueueQueryResult['data']>(token, buildQueueQuery(batch));
      readQueueResult(batch, result as QueueQueryResult).forEach((node, index) => {
        const read: PRRead = 'error' in node ? {at, error: node.error} : {at, state: toPRState(node, me, at), title: node.title.trim()};
        reads.set(prKey(batch[index]), read);
      });
    },
    (ref, err) => reads.set(prKey(ref), {at: now(), error: err.message})
  );
  return reads;
}

/**
 * Reads the log of the pull requests of the user (the token's) since a time: when those that changed were last
 * updated, by their lowercased URL. A request per 100, however many they follow. Undefined if it is too long.
 */
export async function fetchLog(token: string, since: string): Promise<Map<string, string> | undefined> {
  const changes = new Map<string, string>();
  let pages: LogPage[] | undefined = FIRST_LOG_PAGES;
  while (pages && pages.length) {
    const {data} = await graphql<LogQueryData>(token, buildLogQuery(since, pages));
    // Moving on without a page would miss its changes for good. (Errors about single pull requests, e.g. of an
    // organization that doesn't allow TreeHub, are fine: the token can't read those anyway.)
    if (!data || pages.some(({log}) => !data[log])) throw new GitHubError(200, 'GitHub did not say which pull requests changed.');
    pages = readLogPages(data, changes);
  }
  return pages && changes;
}

const REPO_FRAGMENT = `
fragment RepoMeta on Repository {
  nameWithOwner
  description
  stargazerCount
  pushedAt
  isPrivate
  isArchived
  primaryLanguage { name color }
  pullRequests(states: OPEN) { totalCount }
  issues(states: OPEN) { totalCount }
}`;

interface RepoNode {
  nameWithOwner: string;
  description: string | null;
  stargazerCount: number;
  pushedAt: string | null;
  isPrivate: boolean;
  isArchived: boolean;
  primaryLanguage: {name: string; color: string | null} | null;
  pullRequests: {totalCount: number};
  issues: {totalCount: number};
}

/** Fetches details of repositories ("owner/name"), by lowercased name. */
export async function fetchRepos(token: string, repos: string[]): Promise<Record<string, RepoDetails>> {
  const now = new Date().toISOString();
  const metas: Record<string, RepoDetails> = {};
  await mapLimit(chunk(repos, 50), 2, async (batch) => {
    const fields = batch.map((repo, index) => {
      const [owner, name] = repo.split('/');
      return `  r${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { ...RepoMeta }`;
    });
    const result = await graphql<Record<string, RepoNode | null>>(
      token,
      `query TreeHubRepos {\n${fields.join('\n')}\n}\n${REPO_FRAGMENT}`
    );
    batch.forEach((repo, index) => {
      const node = result.data && result.data[`r${index}`];
      const error = (result.errors || []).find((e) => e.path && e.path[0] === `r${index}`);
      metas[repo.toLowerCase()] = node
        ? {
            description: node.description,
            stars: node.stargazerCount,
            language: node.primaryLanguage,
            pushedAt: node.pushedAt,
            isPrivate: node.isPrivate,
            isArchived: node.isArchived,
            openPullRequests: node.pullRequests.totalCount,
            openIssues: node.issues.totalCount,
            fetchedAt: now
          }
        : {
            description: null,
            stars: 0,
            language: null,
            pushedAt: null,
            isPrivate: false,
            isArchived: false,
            openPullRequests: 0,
            openIssues: 0,
            fetchedAt: now,
            error: error ? error.message : 'Could not load this repository.'
          };
    });
  });
  return metas;
}

// ---------- The user's comments ----------

/** The user's comments and reviews of a pull request, newest last. */
export interface ActivityNode {
  title: string;
  comments: {nodes: Array<{viewerDidAuthor: boolean; createdAt: string}>};
  reviews: {nodes: Array<{viewerDidAuthor: boolean; state: string; submittedAt: string | null}>};
}

/** When the user last commented on the pull request or submitted a review of it: a pending review doesn't count. */
export function lastCommentedAt(pr: ActivityNode): string | undefined {
  const times = [
    ...pr.comments.nodes.filter((c) => c.viewerDidAuthor).map((c) => c.createdAt),
    ...pr.reviews.nodes
      .filter((r) => r.viewerDidAuthor && r.state !== 'PENDING' && r.submittedAt)
      .map((r) => r.submittedAt as string)
  ];
  // GitHub's times are UTC, in one format: they sort as text
  return times.sort().pop();
}

/**
 * The title of a pull request and when the user (the token's) last commented on it or reviewed it; null when
 * there is no such pull request.
 */
export async function fetchViewerActivity(
  token: string,
  ref: PRRef
): Promise<{title: string; lastCommentedAt?: string} | null> {
  const [owner, name] = ref.repo.split('/');
  const result = await graphql<{repository: {pullRequest: ActivityNode | null} | null}>(
    token,
    `query TreeHubViewerActivity {
  repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
    pullRequest(number: ${Math.floor(ref.number)}) {
      title
      comments(last: 30) { nodes { viewerDidAuthor createdAt } }
      reviews(last: 30) { nodes { viewerDidAuthor state submittedAt } }
    }
  }
}`
  );
  const pr = result.data && result.data.repository && result.data.repository.pullRequest;
  return pr ? {title: pr.title, lastCommentedAt: lastCommentedAt(pr)} : null;
}

// ---------- The user's activity (lib/activity.ts) ----------

/**
 * A page (1 to 3) of what the user did in the last 30 days, the latest first, more or less: at most 100 events, with
 * those of private repositories for the user's own token. Undefined when it is still as it was with `etag`.
 */
export async function fetchEvents(
  token: string,
  login: string,
  page: number,
  etag?: string
): Promise<{events: GitHubEvent[]; etag?: string} | undefined> {
  const request = {method: 'GET', url: `${GITHUB_API}/users/${encodeURIComponent(login)}/events?per_page=100&page=${page}`};
  let response: Response;
  try {
    response = await fetch(request.url, {
      headers: {Authorization: `bearer ${token}`, Accept: 'application/vnd.github+json', ...(etag ? {'If-None-Match': etag} : {})}
    });
  } catch {
    throw new GitHubError(0, 'Cannot reach GitHub. Check your connection and try again.');
  }
  if (response.status === 304) return undefined;
  const json: GitHubEvent[] | {message?: string} | null = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(json)) {
    const message = (json && !Array.isArray(json) && json.message) || `GitHub failed (HTTP ${response.status}).`;
    throw failure(response.status, message, response, request);
  }
  return {events: json, etag: response.headers.get('etag') || undefined};
}

/** Reads what the entries of the activity are missing, by the key of each request. What GitHub can't tell is left out. */
export async function fetchActivityDetails(token: string, requests: DetailRequest[]): Promise<Map<string, DetailNode>> {
  const details = new Map<string, DetailNode>();
  await readInBatches(
    requests,
    DETAILS_BATCH_SIZE,
    async (batch) => readDetails(batch, (await graphql<DetailsData>(token, buildDetailsQuery(batch))).data, details),
    () => undefined
  );
  return details;
}

/** The reviews asked of the user (the token's) since a time. */
export async function fetchAsked(token: string, me: string, since: number): Promise<ActivityEntry[]> {
  const entries = new Map<string, ActivityEntry>();
  let pages: AskedPage[] = FIRST_ASKED_PAGES;
  while (pages.length) {
    const {data} = await graphql<AskedData>(token, buildAskedQuery(since, pages));
    // As for the log: moving on without a page would miss its requests for good
    if (!data || pages.some(({search}) => !data[search])) throw new GitHubError(200, 'GitHub did not say which reviews were asked of you.');
    pages = readAskedPages(data, me, since, entries);
  }
  return [...entries.values()];
}

// ---------- The user's goals (lib/goals.ts) ----------

/**
 * How far the user (the token's) is with a plan: their pull requests that were merged and those they reviewed during
 * it. Without the states of what its lists link to (see fetchLinks).
 */
export async function fetchProgress(token: string, me: string, plan: Plan): Promise<Progress> {
  const progress: Progress = {scope: scopeOf(plan), merged: [], reviewed: [], links: []};
  let pages = FIRST_GOALS_PAGES;
  while (pages.length) {
    const {data} = await graphql<GoalsData>(token, buildGoalsQuery(plan, me, pages));
    // Going on without a page would count too few
    if (!data || pages.some(({search}) => !data[search])) throw new GitHubError(200, 'GitHub did not say which pull requests count for your goals.');
    pages = readGoalsPages(data, plan, progress);
  }
  return progress;
}

/** The states of the pull requests and issues that the lists of a plan link to. */
export async function fetchLinks(token: string, refs: PRRef[]): Promise<LinkState[]> {
  const pages = await Promise.all(chunk(refs, LINKS_PAGE).map(async (page) => readLinks(page, (await graphql<LinksData>(token, buildLinksQuery(page))).data)));
  return pages.flat();
}
