// The user's goals: a plan for a stretch of time, in phases, and how far they are, going by GitHub. Pure functions:
// what a plan means (its phases, what counts in each), what to ask GitHub and Jira, and how to read what there is to
// get done as text.
import {prKey, type PRRef} from './status.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
// GitHub's search may find a change only some time after it
const SEARCH_LAG_MS = 60 * 60 * 1000;

export interface Phase {
  /** Names its list, what to get done by then, in the document of the plan (see lib/lists.ts) */
  id: string;
  title: string;
  /** Its last day, YYYY-MM-DD: the next phase starts the day after */
  end: string;
}

/** Kept by the backend as JSON. */
export interface Plan {
  title: string;
  /** The first day, YYYY-MM-DD */
  start: string;
  /** Where its days start: how many minutes ahead of UTC the user was when they made the plan */
  utcOffset: number;
  /** Where pull requests count: "owner/name", or "owner" for all its repositories. None: everywhere */
  repos: string[];
  /** How many pull requests of the user to get merged in each phase; 0: no such goal */
  merged: number;
  /** How many pull requests of others to review in each phase; 0: no such goal */
  reviewed: number;
  phases: Phase[];
}

/** A pull request that counts, and since when: merged then, or reviewed then for the first time during the plan. */
export interface Counted {
  repo: string;
  number: number;
  title: string;
  at: string;
}

/** The state on GitHub of a pull request or an issue that the plan links to. */
export interface LinkState extends PRRef {
  title: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  issue?: boolean;
}

/** A pull request that Jira links an issue to. */
export interface IssuePull {
  url: string;
  /** What Jira says of it, if it says: GitHub tells of those it has (LinkState) */
  state?: 'open' | 'merged' | 'closed';
}

/** An issue in Jira that the plan links to, as it is there. */
export interface JiraIssue {
  /** What names it (see issueOf): its key in Apache's Jira, or after its site in Jira Cloud */
  key: string;
  /** Its number in its site of Jira Cloud, where what is linked to it in code is asked for by that */
  id?: string;
  title: string;
  /** Its status there, like "Patch Available" */
  status: string;
  /** What Jira takes that status for: "new" (to do), "indeterminate" (under way) or "done" */
  category: string;
  /** How it was resolved, like "Fixed" or "Duplicate" */
  resolution?: string;
  /** Who it is assigned to, by their name there: empty for no one */
  assignee?: string;
  /** The issue it is a subtask of */
  parent?: string;
  /** Its subtasks, in the order Jira has them in: there once they were read with it, though it may have none */
  subtasks?: string[];
  /** The pull requests that Jira links it to, once they were read, and when that was (ms) */
  pulls?: IssuePull[];
  pullsAt?: number;
  /** What Jira was asked of it (ASKED): one that was asked for less is read again, to have the rest */
  asked?: string;
}

/** The issues that a plan links to, as the backend keeps them for it. */
export interface Issues {
  /** The issues in Jira that the lists link to, and the subtasks of those in Apache's, as the browsers allowed to read them there pulled them */
  issues: JiraIssue[];
  /** Counts the pulls of the issues: one is saved from the version it started from */
  issuesVersion: number;
  /** Until when the issues have what changed in each Jira: by its site, "" for Apache's */
  issuesRead: Record<string, string>;
}

/** What GitHub says of what the lists of a plan link to, kept by the backend as JSON. */
export interface LinksRead {
  /** The states of the links, and of the pull requests of the issues in Jira that the lists link to: those that GitHub could tell of */
  links: LinkState[];
  /** What the lists linked to when it was read (signOf) */
  linked?: string;
}

/** What GitHub says of the user's goals, kept by the backend as JSON. */
export interface Progress extends LinksRead {
  /** What it was read for (scopeOf): the progress of a plan with other days or repositories isn't its own */
  scope: string;
  merged: Counted[];
  reviewed: Counted[];
}

export interface Goals extends Issues {
  plan?: Plan;
  /** Counts the changes of the plan; 0 without one */
  version: number;
  progress?: Progress;
  /** When the progress was read on GitHub */
  checkedAt?: string;
  /** Who the user shares the plan with: their logins on GitHub, in lower case. They read it, and write its lists */
  sharedWith: string[];
  /** Whose plans are shared with the user: their logins */
  others: string[];
}

/** What the lists of a plan link to: pull requests and issues on GitHub, and issues in Jira by what names them (issueOf). */
export interface Linked {
  refs: PRRef[];
  jira: string[];
}

/** What lists link to, as one text: the same for the same links. */
export const signOf = ({refs, jira}: Linked): string => [...refs.map(prKey), ...jira].sort().join(' ');

/** What lists linked to, from the text that says so: an issue in Jira has no "#" in what names it. */
export function linkedOf(sign: string): Linked {
  const linked: Linked = {refs: [], jira: []};
  for (const key of sign ? sign.split(' ') : []) {
    const [repo, number] = key.split('#');
    if (number) linked.refs.push({repo, number: Number(number)});
    else linked.jira.push(key);
  }
  return linked;
}

/** Without a plan. */
export const NO_GOALS: Goals = {version: 0, issues: [], issuesVersion: 0, issuesRead: {}, sharedWith: [], others: []};

// ---------- Days ----------

const isDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && addDays(day, 0) === day;

/** The day `days` after a day (YYYY-MM-DD). */
export function addDays(day: string, days: number): string {
  const time = Date.parse(`${day}T00:00:00Z`) + days * DAY_MS;
  return Number.isNaN(time) ? '' : new Date(time).toISOString().slice(0, 10);
}

/** The day it is at a time, here. */
export function dayOf(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The day (YYYY-MM-DD) it is at a time, where the plan was made. */
export const dayAt = (time: number, plan: Plan): string => new Date(time + plan.utcOffset * 60 * 1000).toISOString().slice(0, 10);

/** A phase in time: its first and last day, and from the start of the one until the end of the other. */
export interface Span {
  title: string;
  first: string;
  last: string;
  from: number;
  to: number;
  days: number;
}

export function spansOf(plan: Plan): Span[] {
  const startOf = (day: string) => Date.parse(`${day}T00:00:00Z`) - plan.utcOffset * 60 * 1000;
  let first = plan.start;
  return plan.phases.map((phase, index) => {
    const next = addDays(phase.end, 1);
    const [from, to] = [startOf(first), startOf(next)];
    const span = {title: phase.title || `Phase ${index + 1}`, first, last: phase.end, from, to, days: (to - from) / DAY_MS};
    first = next;
    return span;
  });
}

// ---------- The plan ----------

/** As the backend allows (maxGoalsPlan in server/internal/api/goals.go). */
const MAX_PLAN_BYTES = 32 << 10;
const MAX_PHASES = 12;
const MAX_GOAL = 999;
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}(\/[A-Za-z0-9._-]{1,100})?$/;

const newId = () => crypto.randomUUID().slice(0, 8);

/** A plan to start from: 30 days from today. */
export const newPlan = (now: number): Plan => ({
  title: '',
  start: dayOf(now),
  // Not -0, which isn't the same once saved
  utcOffset: 0 - new Date(now).getTimezoneOffset(),
  repos: [],
  merged: 0,
  reviewed: 0,
  phases: [{id: newId(), title: '', end: addDays(dayOf(now), 29)}]
});

/** A phase to add to a plan: the 30 days after its last one. */
export const nextPhase = (plan: Plan): Phase => {
  const last = plan.phases[plan.phases.length - 1];
  return {id: newId(), title: '', end: addDays(last ? last.end : addDays(plan.start, -1), 30)};
};

/** Reads repositories as the user types them: "owner/name" or "owner", between spaces or commas. */
export const readRepos = (text: string): string[] => [...new Set(text.split(/[\s,]+/).filter(Boolean))];

/** What is wrong with a plan, to tell the user; undefined when it can be saved. */
export function checkPlan(plan: Plan): string | undefined {
  if (!isDay(plan.start)) return 'Choose the day the plan starts.';
  if (!plan.phases.length) return 'Add at least one phase.';
  if (plan.phases.length > MAX_PHASES) return `A plan has at most ${MAX_PHASES} phases.`;
  let before = addDays(plan.start, -1);
  for (const [index, phase] of plan.phases.entries()) {
    const name = phase.title || `Phase ${index + 1}`;
    if (!isDay(phase.end)) return `Choose the last day of "${name}".`;
    if (phase.end <= before) return `"${name}" must end ${index ? 'after the phase before it' : 'on the first day of the plan or later'}.`;
    before = phase.end;
  }
  for (const goal of [plan.merged, plan.reviewed]) {
    if (!Number.isInteger(goal) || goal < 0 || goal > MAX_GOAL) return `A goal is a number from 0 to ${MAX_GOAL}.`;
  }
  const odd = plan.repos.find((repo) => !REPO.test(repo));
  if (odd) return `"${odd}" isn't a repository ("owner/name") or an owner on GitHub.`;
  if (new TextEncoder().encode(JSON.stringify(plan)).length > MAX_PLAN_BYTES) return 'The plan is too long to save. Please shorten its names.';
  return undefined;
}

/** What the progress of a plan is read for: its days and its repositories. */
export const scopeOf = (plan: Plan): string =>
  [plan.start, plan.phases[plan.phases.length - 1].end, plan.utcOffset, ...plan.repos.map((repo) => repo.toLowerCase()).sort()].join(' ');

/** The progress that GitHub told of this plan, if any. */
export const progressOf = ({plan, progress}: Goals): Progress | undefined =>
  plan && progress && progress.scope === scopeOf(plan) ? progress : undefined;

/** Whether nothing more can count: the progress was read after the plan ended, late enough for GitHub's search. */
export function isOver(goals: Goals): boolean {
  if (!goals.plan || !goals.checkedAt || !progressOf(goals)) return false;
  return Date.parse(goals.checkedAt) - SEARCH_LAG_MS > windowOf(goals.plan).to;
}

/**
 * Whether GitHub needn't be asked again yet: the progress of the plan was read no longer ago than that, or after
 * nothing more could count.
 */
export const isFresh = (goals: Goals, withinMs: number): boolean =>
  !!goals.checkedAt && !!progressOf(goals) && (isOver(goals) || Date.now() - Date.parse(goals.checkedAt) < withinMs);

// ---------- What counts ----------

/** How many pull requests count in each phase. */
export function countByPhase(counted: Counted[], spans: Span[]): number[] {
  return spans.map(({from, to}) => counted.filter(({at}) => Date.parse(at) >= from && Date.parse(at) < to).length);
}

/** The phase a time is in, or -1 before the plan and after it. */
export const phaseAt = (spans: Span[], time: number): number => spans.findIndex(({from, to}) => time >= from && time < to);

/**
 * How many pull requests make the pace at a time: the goal of every phase before, and of the phase under way as much
 * as its time has passed.
 */
export function paceAt(spans: Span[], goal: number, time: number): number {
  return spans.reduce((sum, {from, to}) => sum + goal * Math.min(1, Math.max(0, (time - from) / (to - from))), 0);
}

// ---------- Asking GitHub ----------

/** The most pull requests that count as merged, and as reviewed: the progress has to fit on the backend. */
export const MAX_COUNTED = 200;
const MAX_TITLE = 80;
/** The most pull requests and issues on GitHub that are asked about for a plan. */
export const MAX_LINKS = 150;
/** The most issues of Jira that the backend keeps for a plan (maxGoalIssues in server/internal/api/goals.go). */
export const MAX_ISSUES = 200;

/** A title or a name, no longer than is kept of one. */
const clip = (told: string | undefined) => {
  const text = (told || '').trim();
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1).trim()}…` : text;
};

/** From when until when a plan goes. */
function windowOf(plan: Plan): {from: number; to: number} {
  const spans = spansOf(plan);
  return {from: spans[0].from, to: spans[spans.length - 1].to};
}

/** A time as GitHub's search takes it. */
const searchTime = (time: number) => `${new Date(time).toISOString().slice(0, 19)}Z`;

export interface GoalsPage {
  search: 'merged' | 'reviewed';
  after?: string;
}

export const FIRST_GOALS_PAGES: GoalsPage[] = [{search: 'merged'}, {search: 'reviewed'}];

/**
 * Asks for the pull requests of the user that were merged during the plan, and for those of others that the user
 * reviewed and that changed since it started, with when the user reviewed them: GitHub can't search for that.
 */
export function buildGoalsQuery(plan: Plan, me: string, pages: GoalsPage[]): string {
  const {from, to} = windowOf(plan);
  const where = plan.repos.map((repo) => ` ${repo.includes('/') ? 'repo' : 'user'}:${repo}`).join('');
  const queries = {
    merged: `is:pr is:merged author:@me merged:${searchTime(from)}..${searchTime(to)}`,
    reviewed: `is:pr reviewed-by:@me -author:@me updated:>=${searchTime(from)}`
  };
  const searches = pages.map(({search, after}) => {
    // The oldest first: the pages don't shift while they are read
    const query = JSON.stringify(`${queries[search]}${where} sort:created-asc`);
    return `  ${search}: search(type: ISSUE, query: ${query}, first: 100${after ? `, after: ${JSON.stringify(after)}` : ''}) { ...Counted }`;
  });
  return `query TreeHubGoals {\n${searches.join('\n')}\n}
fragment Counted on SearchResultItemConnection {
  pageInfo { hasNextPage endCursor }
  nodes {
    ... on PullRequest {
      number
      title
      mergedAt
      repository { nameWithOwner }
      reviews(author: ${JSON.stringify(me)}, last: 30) { nodes { submittedAt } }
    }
  }
}`;
}

export type GoalsData = Partial<
  Record<
    GoalsPage['search'],
    {
      pageInfo: {hasNextPage: boolean; endCursor?: string | null};
      nodes: Array<{
        number?: number;
        title?: string;
        mergedAt?: string | null;
        repository?: {nameWithOwner: string};
        reviews?: {nodes: Array<{submittedAt?: string | null} | null>};
      } | null>;
    }
  >
>;

/** Adds to the progress what the pages say counts. Returns the pages left to read. */
export function readGoalsPages(data: GoalsData, plan: Plan, progress: Progress): GoalsPage[] {
  const {from, to} = windowOf(plan);
  const during = (at: string | null | undefined): at is string => !!at && Date.parse(at) >= from && Date.parse(at) < to;
  const left: GoalsPage[] = [];
  for (const [name, page] of Object.entries(data)) {
    const search = name as GoalsPage['search'];
    for (const pr of page.nodes) {
      if (!pr || !pr.number || !pr.repository || progress[search].length >= MAX_COUNTED) continue;
      // A pending review has no time. GitHub's times are UTC, in one format: they sort as text
      const reviews = ((pr.reviews && pr.reviews.nodes) || []).map((review) => review && review.submittedAt).filter(during).sort();
      const at = search === 'merged' ? pr.mergedAt : reviews[0];
      if (during(at)) progress[search].push({repo: pr.repository.nameWithOwner, number: pr.number, title: clip(pr.title), at});
    }
    const {hasNextPage, endCursor} = page.pageInfo;
    if (hasNextPage && endCursor) left.push({search, after: endCursor});
  }
  return left;
}

const LINK = /^https?:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/(?:pull|issues)\/(\d+)(?![\w-])/i;

/** The pull request or issue on GitHub that an address is of, or in. */
export function pullOf(url: string | undefined): PRRef | undefined {
  const match = LINK.exec(url || '');
  return match ? {repo: match[1], number: Number(match[2])} : undefined;
}

/** The pull requests and issues on GitHub that lists link to, each once. */
export function linksOf(items: Item[]): PRRef[] {
  const refs = new Map<string, PRRef>();
  for (const {parts} of items) {
    for (const {url} of parts) {
      const ref = pullOf(url);
      if (ref) refs.set(prKey(ref), ref);
    }
  }
  return [...refs.values()].slice(0, MAX_LINKS);
}

/** The most of them that GitHub is asked about at once. */
export const LINKS_PAGE = 50;

export function buildLinksQuery(refs: PRRef[]): string {
  const fields = refs.map(({repo, number}, index) => {
    const [owner, name] = repo.split('/');
    return `  l${index}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) { issueOrPullRequest(number: ${number}) { ...Linked } }`;
  });
  return `query TreeHubLinks {\n${fields.join('\n')}\n}
fragment Linked on IssueOrPullRequest {
  __typename
  ... on PullRequest { title state isDraft }
  ... on Issue { title state }
}`;
}

export type LinksData = Record<
  string,
  {issueOrPullRequest: {__typename: string; title: string; state: string; isDraft?: boolean} | null} | null
>;

/** The states of the links that GitHub told of: one it can't read (a private repository, a wrong number) is left out. */
export function readLinks(refs: PRRef[], data: LinksData | null | undefined): LinkState[] {
  return refs.flatMap((ref, index) => {
    const repository = data && data[`l${index}`];
    const found = repository && repository.issueOrPullRequest;
    if (!found) return [];
    const state = found.state === 'OPEN' ? (found.isDraft ? 'draft' : 'open') : found.state === 'MERGED' ? 'merged' : 'closed';
    return [{...ref, title: clip(found.title), state, ...(found.__typename === 'Issue' ? {issue: true} : {})} satisfies LinkState];
  });
}

// ---------- Asking Jira ----------

const APACHE_LINK = /^https?:\/\/issues\.apache\.org\/jira\/browse\/([A-Z][A-Z0-9_]*-\d+)(?![\w-])/;
const CLOUD_LINK = /^https:\/\/([A-Za-z0-9][A-Za-z0-9-]*\.atlassian\.net)\/browse\/([A-Z][A-Z0-9_]*-\d+)(?![\w-])/;

/**
 * The issue in Jira that an address is of, as it is named wherever issues are kept: by its key in Apache's Jira
 * ("HDDS-1"), and in a site of Jira Cloud by its key after the site ("example.atlassian.net/TEAM-1").
 */
export function issueOf(url: string | undefined): string | undefined {
  const apache = APACHE_LINK.exec(url || '');
  if (apache) return apache[1];
  const cloud = CLOUD_LINK.exec(url || '');
  return cloud ? `${cloud[1].toLowerCase()}/${cloud[2]}` : undefined;
}

/** The site of Jira Cloud that an issue is in; none ("") for one in Apache's Jira. */
export const siteOf = (issue: string): string => issue.slice(0, Math.max(0, issue.indexOf('/')));

/** The key of an issue in its Jira. */
export const keyOf = (issue: string): string => issue.slice(issue.indexOf('/') + 1);

/** The address of an issue. */
export const issueUrl = (issue: string): string =>
  siteOf(issue) ? `https://${siteOf(issue)}/browse/${keyOf(issue)}` : `https://issues.apache.org/jira/browse/${issue}`;

/** The issues in Jira that lists link to, each once. */
export const jiraOf = (items: Item[]): string[] => [
  ...new Set(items.flatMap(({parts}) => parts.flatMap(({url}) => issueOf(url) || [])))
];

/** The subtasks of an issue that the goals have, in the order Jira has them in; then those it has since. */
export function subtasksOf(issues: Map<string, JiraIssue>, key: string): JiraIssue[] {
  const listed = ((issues.get(key) || {}).subtasks || []).flatMap((each) => issues.get(each) || []);
  return [...listed, ...[...issues.values()].filter((issue) => issue.parent === key && !listed.includes(issue))];
}

/**
 * The keys of the issues to keep for lists: those they link to, and the subtasks of these, as far as known (`issues`,
 * with what was just read).
 */
export function issuesFor(keys: string[], issues: JiraIssue[]): string[] {
  const linked = new Set(keys);
  const subtasks = issues.flatMap((issue) => [...(linked.has(issue.key) ? issue.subtasks || [] : []), ...(issue.parent && linked.has(issue.parent) ? [issue.key] : [])]);
  return [...new Set([...keys, ...subtasks])].slice(0, MAX_ISSUES);
}

// Jira's clock isn't the browser's: what changed up to this long before the last pull is read again
const JIRA_LAG_MS = 60 * 60 * 1000;

/**
 * Since how many minutes before now Jira is asked what changed, having been read until `since`. In minutes, which
 * Jira takes the same whatever its time zone.
 */
const minutesSince = (since: string, time: number) => Math.max(1, Math.ceil((time - Date.parse(since) + JIRA_LAG_MS) / (60 * 1000)));

/**
 * What a Jira is asked of an issue: its title, its status and how it was resolved, and what its card tells besides
 * (dashboard/card.ts). To read more of the issues, name it here and take it in readJira: those that were read without
 * it are read again then, which Jira wouldn't tell of otherwise until they change.
 */
export const ASKED = 'summary,status,resolution,assignee';

/** Whether an issue has all that is asked of one now. */
export const hasAll = (issue: JiraIssue): boolean => issue.asked === ASKED;

/**
 * Where Apache's Jira tells what a pull of its issues needs, at once: all of the issues that are lacking, with their
 * subtasks, and of the others and their subtasks those that changed since the last pull, or came since. Unchecked,
 * Jira leaves out a key it doesn't know, instead of telling of none.
 * @param keys of the issues the lists link to: not none
 * @param issues those kept, of this Jira
 * @param since until when it was read for them; never, without
 */
export function jiraSearch(keys: string[], issues: JiraIssue[], since: string | undefined, time: number): string {
  const known = new Map(issues.map((issue) => [issue.key, issue]));
  const has = (key: string) => {
    const issue = known.get(key);
    return !!issue && hasAll(issue);
  };
  // An issue is lacking until it is there with its subtasks, and they all have what is asked of one now: one that
  // was read before, or without them, is read again, as what didn't change since isn't otherwise
  const isWhole = (key: string) => !!since && has(key) && !!known.get(key)!.subtasks && known.get(key)!.subtasks!.every(has);
  const fresh = keys.filter((key) => !isWhole(key));
  const read = keys.filter(isWhole);
  const withSubtasks = (all: string[]) => `key in (${all.join(',')}) OR parent in (${all.join(',')})`;
  const asked = [fresh.length ? withSubtasks(fresh) : '', read.length ? `((${withSubtasks(read)}) AND updated >= -${minutesSince(since!, time)}m)` : ''];
  return `/rest/api/2/search?${new URLSearchParams({
    jql: asked.filter(Boolean).join(' OR '),
    // ... and what it is a subtask of, and its subtasks
    fields: `${ASKED},parent,subtasks`,
    maxResults: String(MAX_ISSUES),
    validateQuery: 'false'
  })}`;
}

/** Where a site of Jira Cloud tells of one issue. It refuses a search for a key it doesn't know: such is asked by itself. */
export const cloudIssue = (issue: string): string => `/rest/api/3/issue/${keyOf(issue)}?fields=${ASKED}`;

/**
 * Where a site of Jira Cloud tells which of its issues changed since it was read until `since`: a page of them, the
 * first or the one after `page`.
 * @param keys of issues it knows: not none
 */
export const cloudSearch = (keys: string[], since: string, time: number, page?: string): string =>
  `/rest/api/3/search/jql?${new URLSearchParams({
    jql: `key in (${keys.map(keyOf).join(',')}) AND updated >= -${minutesSince(since, time)}m`,
    fields: ASKED,
    maxResults: '100',
    ...(page ? {nextPageToken: page} : {})
  })}`;

/** An issue as a Jira tells of it. */
export interface JiraFound {
  id?: string;
  key: string;
  fields: {
    summary?: string;
    status: {name: string; statusCategory: {key: string}};
    resolution?: {name: string} | null;
    assignee?: {displayName?: string} | null;
    parent?: {key: string} | null;
    subtasks?: Array<{key: string}> | null;
  };
}

export interface JiraData {
  issues?: JiraFound[];
  /** Of Jira Cloud: what names the page after this one, when there is one */
  nextPageToken?: string | null;
}

/**
 * The issues that Jira told of. Those of a site of Jira Cloud (`site`) are named after it, and come with their number
 * there, and without subtasks: only Apache's are read with theirs.
 */
export const readJira = (data: JiraData, site = ''): JiraIssue[] =>
  (data.issues || []).map(({id, key, fields: {summary, status, resolution, assignee, parent, subtasks}}) => ({
    key: site ? `${site}/${key}` : key,
    title: clip(summary),
    status: status.name,
    category: status.statusCategory.key,
    ...(resolution ? {resolution: resolution.name} : {}),
    assignee: clip(assignee ? assignee.displayName : ''),
    asked: ASKED,
    ...(site
      ? {...(id ? {id: String(id)} : {}), subtasks: []}
      : {
          ...(parent ? {parent: parent.key} : {}),
          // Also when it has none: they were read. No more than are kept, with their issue
          subtasks: (subtasks || []).slice(0, MAX_ISSUES).map((each) => each.key)
        })
  }));

// ---------- The pull requests of an issue ----------

/** The most pull requests that are kept for an issue, and the longest address of one. */
const MAX_PULLS = 5;
const MAX_PULL_URL = 300;
// The pull requests of an issue that isn't done are read again once they were read this long ago: Jira doesn't
// always say that an issue changed when one is linked to it
const PULLS_MS = 60 * 60 * 1000;
// A pull request on GitHub or GitHub Enterprise, on Bitbucket, or a merge request on GitLab
const PULL_URL = /^https?:\/\/[^/\s?#]+\/[^\s?#]+?\/(?:pull|pull-requests|merge_requests)\/(\d+)(?![\w-])/;

/** The number of the pull request that an address is of, wherever the code is kept. */
export const pullNumber = (url: string): string | undefined => (PULL_URL.exec(url) || [])[1];

/** Where a Jira tells what an issue links to elsewhere: Apache's has the pull requests on GitHub there. */
export const remoteLinks = (issue: string): string => `/rest/api/2/issue/${keyOf(issue)}/remotelink`;

/** The pull requests among what an issue links to elsewhere. */
export const readRemoteLinks = (data: unknown): IssuePull[] =>
  (Array.isArray(data) ? data : []).flatMap((link: {object?: {url?: unknown}} | null) => {
    const url = link && link.object && link.object.url;
    return typeof url === 'string' && pullNumber(url) ? [{url}] : [];
  });

/**
 * Where a site of Jira Cloud tells which kinds of code hosts have pull requests for an issue (by its number there),
 * and where it tells those of one kind. It is what the page of the issue asks to show them: Jira doesn't document it.
 */
export const devSummary = (id: string): string => `/rest/dev-status/latest/issue/summary?issueId=${encodeURIComponent(id)}`;
export const devPulls = (id: string, kind: string): string =>
  `/rest/dev-status/latest/issue/detail?${new URLSearchParams({issueId: id, applicationType: kind, dataType: 'pullrequest'})}`;

/** The kinds of code hosts that have pull requests for an issue, going by what devSummary told. */
export function devKinds(data: unknown): string[] {
  const {summary} = (data || {}) as {summary?: {pullrequest?: {byInstanceType?: Record<string, unknown> | null} | null} | null};
  return Object.keys((summary && summary.pullrequest && summary.pullrequest.byInstanceType) || {});
}

const DEV_STATES: Record<string, IssuePull['state']> = {OPEN: 'open', MERGED: 'merged', DECLINED: 'closed'};

/** The pull requests that devPulls told of, each with its state when Jira says one that is known. */
export function readDevPulls(data: unknown): IssuePull[] {
  const {detail} = (data || {}) as {detail?: Array<{pullRequests?: Array<{url?: unknown; status?: unknown} | null> | null} | null> | null};
  return (Array.isArray(detail) ? detail : []).flatMap((each) =>
    ((each && Array.isArray(each.pullRequests) && each.pullRequests) || []).flatMap((pull) => {
      if (!pull || typeof pull.url !== 'string' || !pullNumber(pull.url)) return [];
      const state = DEV_STATES[String(pull.status).toUpperCase()];
      return [{url: pull.url, ...(state ? {state} : {})}];
    })
  );
}

/** The pull requests of an issue to keep: each once, with its state if any told it, and no more than fit. */
export function pullsOf(told: IssuePull[]): IssuePull[] {
  const pulls = new Map<string, IssuePull>();
  for (const pull of told) {
    const known = pulls.get(pull.url);
    if (pull.url.length <= MAX_PULL_URL && (!known || !known.state)) pulls.set(pull.url, pull);
  }
  return [...pulls.values()].slice(0, MAX_PULLS);
}

/**
 * Whether the pull requests of an issue are to read: they never were, or they were a while ago and the issue isn't
 * done, so that more may come.
 */
export const pullsDue = (issue: JiraIssue, time: number): boolean =>
  !issue.pulls || (issue.category !== 'done' && time - (issue.pullsAt || 0) > PULLS_MS);

/** The pull requests on GitHub of the issues that lists link to (`keys`), each once: GitHub tells their states. */
export function pullRefs(keys: string[], issues: JiraIssue[]): PRRef[] {
  const linked = new Set(keys);
  const refs = new Map<string, PRRef>();
  for (const issue of issues) {
    for (const {url} of (linked.has(issue.key) && issue.pulls) || []) {
      const ref = pullOf(url);
      if (ref) refs.set(prKey(ref), ref);
    }
  }
  return [...refs.values()];
}

/** What to ask GitHub about for lists: what they link to there, and the pull requests of the issues they link to. */
export function refsFor(linked: Linked, issues: JiraIssue[]): PRRef[] {
  const refs = new Map([...linked.refs, ...pullRefs(linked.jira, issues)].map((ref) => [prKey(ref), ref]));
  return [...refs.values()].slice(0, MAX_LINKS);
}

// ---------- What to get done ----------

/**
 * A piece of a line: text, which may be bold or code, or a link when it has an address (see pullOf and issueOf for
 * what it may be to).
 */
export interface Part {
  text: string;
  url?: string;
  /** Of a link: what it says of what it is to, which shows with the pointer on it */
  title?: string;
  bold?: boolean;
  code?: boolean;
}

/** What a line without a checkbox is, when not a remark: a bullet of the list, or a heading, from the largest. */
export type Kind = 'bullet' | 'h1' | 'h2' | 'h3';

/**
 * A line of what to get done: an item of the list, with a checkbox; a bullet of it, without; a heading; or a remark.
 * The user writes the lines as they show (lib/items.ts), in a document (lib/lists.ts). As text, which is how they
 * are copied and put in, they are as in Markdown: a line that starts with "-", "*" or a number is a bullet, and an
 * item when it goes on with "[ ]", done with "[x]"; one that is indented further is under the one before. A line that
 * starts with "#" is a heading. Any other line is a remark. In a line, "**" is around what is bold, "`" around code,
 * and a link is "[its text](its address)", with what it says of the address after it if anything ("[its
 * text](its address "its title")"), or its address alone.
 */
export interface Item {
  depth: number;
  /** Of an item: whether it is ticked */
  done?: boolean;
  /** Of a line without a checkbox; none for a remark */
  kind?: Kind;
  parts: Part[];
  /**
   * The subtasks that were put under the item already, of the issue in Jira that it links to: their keys, between
   * spaces. One that the user took away doesn't come back (see withSubtasks in lib/items.ts).
   */
  subs?: string;
}

/** Whether a line is of the list: an item or a bullet, which may be under another. A heading and a remark are at the edge. */
export const isListed = (item: Pick<Item, 'done' | 'kind'>): boolean => item.done !== undefined || item.kind === 'bullet';

const BULLET = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\](?:\s+|$))?(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
// A line between two parts of a text ("---"): not one of the rows
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
// What the user escaped ("\[") doesn't start a link, nor end what is bold: it hides in these while they are found
const HIDDEN = '[]()*`"';
/** Without the "\" before what the user escaped: but in code, where it is what it is. */
const hide = (text: string) =>
  text.replace(/`[^`]+`|\\([!-/:-@[-`{-~])/g, (found, char?: string) =>
    char === undefined ? found : HIDDEN.includes(char) ? String.fromCharCode(0xe000 + HIDDEN.indexOf(char)) : char
  );
const show = (text: string) => text.replace(/[\uE000-\uE006]/g, (char) => HIDDEN[char.charCodeAt(0) - 0xe000]);
// What a link says of its address, after it: "title", 'title' or (title)
const TITLE = String.raw`"(?<quoted>[^"]*)"|'(?<single>[^']*)'|\((?<bracketed>[^()]*)\)`;
// "[text](address)" or "[text](address "title")", whose text may have brackets of its own ("[KEY-1: [draft] A
// title](…)"), or an address alone
const LINKS = String.raw`\[(?<label>(?:[^[\]]|\[[^[\]]*\])*)\]\(\s*<?(?<to>https?:\/\/[^\s)>]+)>?(?:\s+(?:${TITLE}))?\s*\)|(?<address>https?:\/\/[^\s<>]+)`;
// "`code`" and "**bold**", which starts and ends on what isn't a space, and has code in it whole
const MARKS = String.raw`\x60(?<code>[^\x60]+)\x60|\*\*(?=\S)(?<bold>(?:\x60[^\x60]+\x60|[^\x60])+?)(?<=\S)\*\*`;

/** How to show a link without a text of its own: "owner/name#12", the key of a Jira issue, or the address without "https://". */
export function labelOf(url: string): string {
  const ref = pullOf(url);
  if (ref) return `${ref.repo}#${ref.number}`;
  const issue = /\/browse\/([A-Z][A-Z0-9_]*-\d+)\/?$/.exec(url);
  return issue ? issue[1] : url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

/**
 * The parts of a text in which what was escaped is hidden: what `found` finds in it (links, and what is bold or
 * code), each as what it is, and the text between. All of them `as` what they are in (bold, or of a link).
 */
function readIn(text: string, found: string, as: Omit<Part, 'text'>): Part[] {
  const parts: Part[] = [];
  const part = (said: string, {url, title, bold, code}: Omit<Part, 'text'>): Part => ({
    text: said,
    ...(url ? {url} : {}),
    ...(url && title ? {title} : {}),
    ...(bold ? {bold} : {}),
    ...(code ? {code} : {})
  });
  const add = (said: string) => said && parts.push(part(show(said), as));
  let last = 0;
  for (const match of text.matchAll(new RegExp(found, 'g'))) {
    // What a part before took of it (an address, without what ends a sentence) isn't found again
    if (match.index < last) continue;
    add(text.slice(last, match.index));
    last = match.index + match[0].length;
    const {code, bold, label, to, address, quoted, single, bracketed} = match.groups as Record<string, string | undefined>;
    if (code !== undefined) {
      parts.push(part(code, {...as, code: true}));
    } else if (bold !== undefined) {
      parts.push(...readIn(bold, found, {...as, bold: true}));
    } else {
      // The end of a sentence isn't part of an address
      const url = show(to || address!.replace(/[.,;:!?)\]*\x60]+$/, ''));
      if (!to) last = match.index + url.length;
      const text = (label || '').trim();
      const title = show(quoted ?? single ?? bracketed ?? '').trim();
      // In the text of a link, an address is what it says
      if (!text || /^https?:\/\//.test(show(text))) parts.push(part(labelOf(url), {...as, url, title}));
      else parts.push(...readIn(text, MARKS, {...as, url, title}));
    }
  }
  add(text.slice(last));
  return parts;
}

/** The parts of a line of text. */
export const readParts = (text: string): Part[] => readIn(hide(text), `${MARKS}|${LINKS}`, {});

/**
 * The parts of text as the user types it, where "\", "*" and "`" are nothing but themselves: its addresses are
 * links, and so is "[text](address)".
 */
export const readTyped = (text: string): Part[] => readIn(text, LINKS, {});

export function readItems(text: string): Item[] {
  const items: Item[] = [];
  // How far the items above are indented, the outermost first
  const indents: number[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim() || RULE.test(raw)) continue;
    const heading = HEADING.exec(raw);
    const bullet = BULLET.exec(raw);
    if (heading || !bullet) {
      indents.length = 0;
      const kind = heading ? (`h${Math.min(3, heading[1].length)}` as Kind) : undefined;
      items.push({depth: 0, ...(kind ? {kind} : {}), parts: readParts(heading ? heading[2] : raw.trim())});
      continue;
    }
    const indent = bullet[1].replace(/\t/g, '    ').length;
    while (indents.length && indent < indents[indents.length - 1]) indents.pop();
    if (!indents.length || indent > indents[indents.length - 1]) indents.push(indent);
    const depth = indents.length - 1;
    const parts = readParts(bullet[4]);
    items.push(bullet[3] === undefined ? {depth, kind: 'bullet', parts} : {depth, done: bullet[3] !== ' ', parts});
  }
  return items;
}

/** Text that reads as itself: with "\" before itself, and before what would start what is bold, or code. */
const escaped = (text: string) => text.replace(/\\|\*\*|\x60/g, (found) => found.replace(/./g, '\\$&'));

function writePart({text, url, title, code}: Part): string {
  const said = code ? `\x60${text}\x60` : escaped(text);
  if (!url) return said;
  const address = url.replace(/[\s<>\\]/g, encodeURI).replace(/\(/g, '%28').replace(/\)/g, '%29');
  return `[${said.replace(/[[\]]/g, '\\$&')}](${address}${title ? ` "${title.replace(/["\\]/g, '\\$&')}"` : ''})`;
}

/**
 * The text that readParts reads parts from: a link with its text, which its text and its address can't end; and what
 * is bold between "**", all that follows each other at once, without the spaces around it.
 */
export function writeParts(parts: Part[]): string {
  let text = '';
  for (let at = 0; at < parts.length; ) {
    let end = at + 1;
    while (parts[at].bold && end < parts.length && parts[end].bold) end++;
    const said = parts.slice(at, end).map(writePart).join('');
    text += parts[at].bold ? said.replace(/^(\s*)(.*?)(\s*)$/s, (_, before: string, bold: string, after: string) => (bold ? `${before}**${bold}**${after}` : said)) : said;
    at = end;
  }
  return text;
}

/**
 * The text that readItems reads lines from, each with what it is, what it is under and whether it is done. A line
 * without text is left out. A remark that starts like a bullet or a heading ("- ", "1. ", "# ") is kept from being
 * one, a bullet from being an item, and "#" at the end of a heading from closing it. A remark and a heading are apart
 * from the lines around them by an empty line, as Markdown wants.
 */
export function writeItems(items: Item[]): string {
  const lines: string[] = [];
  let listed = true;
  for (const item of items) {
    const text = writeParts(item.parts).trim();
    if (!text) continue;
    if (lines.length && !(listed && isListed(item))) lines.push('');
    listed = isListed(item);
    const indent = '  '.repeat(item.depth);
    if (item.done !== undefined) lines.push(`${indent}- [${item.done ? 'x' : ' '}] ${text}`);
    else if (item.kind === 'bullet') lines.push(`${indent}- ${text.replace(/^(?=\[[ xX]\](?:\s|$))/, '\\')}`);
    else if (item.kind) lines.push(`${'#'.repeat(Number(item.kind[1]))} ${text.replace(/(?<=\s)#+$/, '\\$&')}`);
    else lines.push(text.replace(/^(?=[-*+]\s|#{1,6}\s|([-*_])(?:\s*\1){2,}\s*$)|^(\d+)(?=[.)]\s)/, '$2\\'));
  }
  return lines.join('\n');
}
