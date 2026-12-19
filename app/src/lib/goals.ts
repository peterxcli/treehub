// The user's goals: a plan for a stretch of time, in phases, and how far they are, going by GitHub. Pure functions:
// what a plan means (its phases, what counts in each), what to ask GitHub and Apache's Jira, and how to read what
// there is to get done as text.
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
  /** Its list as text (see readItems), in a plan from before the lists were a document: what the document starts with */
  text?: string;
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

/** An issue in Apache's Jira that the plan links to, as it is there. */
export interface JiraIssue {
  key: string;
  title: string;
  /** Its status there, like "Patch Available" */
  status: string;
  /** What Jira takes that status for: "new" (to do), "indeterminate" (under way) or "done" */
  category: string;
  /** How it was resolved, like "Fixed" or "Duplicate" */
  resolution?: string;
  /** The issue it is a subtask of */
  parent?: string;
  /** Its subtasks, in the order Jira has them in: there once they were read with it, though it may have none */
  subtasks?: string[];
}

/** What GitHub says of a plan, kept by the backend as JSON. */
export interface Progress {
  /** What it was read for (scopeOf): the progress of a plan with other days or repositories isn't its own */
  scope: string;
  merged: Counted[];
  reviewed: Counted[];
  links: LinkState[];
  /** What the lists linked to when it was read (signOf): `links` has the states of those that GitHub could tell of */
  linked?: string;
}

export interface Goals {
  plan?: Plan;
  /** Counts the changes of the plan; 0 without one */
  version: number;
  progress?: Progress;
  /** When the progress was read on GitHub */
  checkedAt?: string;
  /** The issues in Apache's Jira that the lists link to, and their subtasks, as the browsers allowed to read it there pulled them */
  issues: JiraIssue[];
  /** Counts the pulls of the issues: one is saved from the version it started from */
  issuesVersion: number;
  /** Until when the issues have what changed in Jira */
  issuesCheckedAt?: string;
  /** Who the user shares the plan with: their logins on GitHub, in lower case. They read it, and write its lists */
  sharedWith: string[];
  /** Whose plans are shared with the user: their logins */
  others: string[];
}

/** What the lists of a plan link to: pull requests and issues on GitHub, and issues in Apache's Jira by their keys. */
export interface Linked {
  refs: PRRef[];
  jira: string[];
}

/** What lists link to, as one text: the same for the same links. */
export const signOf = ({refs, jira}: Linked): string => [...refs.map(prKey), ...jira].sort().join(' ');

/** Without a plan. */
export const NO_GOALS: Goals = {version: 0, issues: [], issuesVersion: 0, sharedWith: [], others: []};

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
const MAX_LINKS = 50;
/** The most issues of Jira that the backend keeps for a plan (maxGoalIssues in server/internal/api/goals.go). */
export const MAX_ISSUES = 200;

const clip = (title: string | undefined) => {
  const text = (title || '').trim();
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

// ---------- Asking Apache's Jira ----------

const JIRA_LINK = /^https?:\/\/issues\.apache\.org\/jira\/browse\/([A-Z][A-Z0-9_]*-\d+)(?![\w-])/;

/** The key of the issue in Apache's Jira that an address is of. */
export const issueOf = (url: string | undefined): string | undefined => (JIRA_LINK.exec(url || '') || [])[1];

/** The address of an issue in Apache's Jira. */
export const issueUrl = (key: string): string => `https://issues.apache.org/jira/browse/${key}`;

/** The keys of the issues in Apache's Jira that lists link to, each once. */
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
 * Where Jira tells what a pull of the issues needs, at once: all of the issues that the goals lack, with their
 * subtasks, and of the others and their subtasks those that changed since the last pull, or came since. Unchecked,
 * Jira leaves out a key it doesn't know, instead of telling of none.
 * @param keys of the issues the lists link to: not none
 */
export function jiraSearch(keys: string[], {issues, issuesCheckedAt}: Goals, time: number): string {
  const known = new Map(issues.map((issue) => [issue.key, issue]));
  // The goals lack an issue until they have it with its subtasks: one that was read before those were, or without
  // them, is read again, as what didn't change since isn't otherwise
  const isWhole = (key: string) => {
    const issue = known.get(key);
    return !!issue && !!issue.subtasks && issue.subtasks.every((each) => known.has(each));
  };
  const fresh = keys.filter((key) => !isWhole(key));
  const read = keys.filter(isWhole);
  // In minutes before now, which Jira takes the same whatever its time zone. Issues that were read have a time
  const minutes = () => Math.max(1, Math.ceil((time - Date.parse(issuesCheckedAt!) + JIRA_LAG_MS) / (60 * 1000)));
  const withSubtasks = (all: string[]) => `key in (${all.join(',')}) OR parent in (${all.join(',')})`;
  const asked = [fresh.length ? withSubtasks(fresh) : '', read.length ? `((${withSubtasks(read)}) AND updated >= -${minutes()}m)` : ''];
  return `/rest/api/2/search?${new URLSearchParams({
    jql: asked.filter(Boolean).join(' OR '),
    fields: 'summary,status,resolution,parent,subtasks',
    maxResults: String(MAX_ISSUES),
    validateQuery: 'false'
  })}`;
}

export interface JiraData {
  issues?: Array<{
    key: string;
    fields: {
      summary?: string;
      status: {name: string; statusCategory: {key: string}};
      resolution?: {name: string} | null;
      parent?: {key: string} | null;
      subtasks?: Array<{key: string}> | null;
    };
  }>;
}

export const readJira = (data: JiraData): JiraIssue[] =>
  (data.issues || []).map(({key, fields: {summary, status, resolution, parent, subtasks}}) => ({
    key,
    title: clip(summary),
    status: status.name,
    category: status.statusCategory.key,
    ...(resolution ? {resolution: resolution.name} : {}),
    ...(parent ? {parent: parent.key} : {}),
    // Also when it has none: they were read. No more than are kept, with their issue
    subtasks: (subtasks || []).slice(0, MAX_ISSUES).map((each) => each.key)
  }));

// ---------- What to get done ----------

/** A piece of a line: text, or a link when it has an address (see pullOf and issueOf for what it may be to). */
export interface Part {
  text: string;
  url?: string;
}

/**
 * A line of what to get done in a phase: an item of the list, or a remark. The user writes the lines as they show
 * (lib/items.ts), in a document (lib/lists.ts). As text, which is how they are copied and put in, a line that starts
 * with "-", "*" or a number is an item, done when it goes on with "[x]", and under the item before when it is indented
 * further. Any other line is a remark.
 */
export interface Item {
  depth: number;
  /** Undefined for a remark */
  done?: boolean;
  parts: Part[];
  /**
   * The subtasks that were put under the item already, of the issue in Jira that it links to: their keys, between
   * spaces. One that the user took away doesn't come back (see withSubtasks in lib/items.ts).
   */
  subs?: string;
}

const BULLET = /^(\s*)([-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*)$/;
// What the user escaped ("\[") doesn't start a link: it hides in these while the links are found
const HIDDEN = '[]()';
const hide = (text: string) =>
  text.replace(/\\([!-/:-@[-`{-~])/g, (_, char: string) => (HIDDEN.includes(char) ? String.fromCharCode(0xe000 + HIDDEN.indexOf(char)) : char));
const show = (text: string) => text.replace(/[\uE000-\uE003]/g, (char) => HIDDEN[char.charCodeAt(0) - 0xe000]);
// "[text](address)", whose text may have brackets of its own ("[KEY-1: [draft] A title](…)"), or an address alone
const LINKS = /\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*<?(https?:\/\/[^\s)>]+)>?\s*\)|https?:\/\/[^\s<>]+/g;

/** How to show a link without a text of its own: "owner/name#12", the key of a Jira issue, or the address without "https://". */
export function labelOf(url: string): string {
  const ref = pullOf(url);
  if (ref) return `${ref.repo}#${ref.number}`;
  const issue = /\/browse\/([A-Z][A-Z0-9_]*-\d+)\/?$/.exec(url);
  return issue ? issue[1] : url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

export function readParts(text: string): Part[] {
  const parts: Part[] = [];
  const hidden = hide(text);
  let last = 0;
  for (const match of hidden.matchAll(LINKS)) {
    // The end of a sentence isn't part of an address
    const url = show(match[2] || match[0].replace(/[.,;:!?)\]]+$/, ''));
    const end = match.index + (match[2] ? match[0].length : url.length);
    if (match.index > last) parts.push({text: show(hidden.slice(last, match.index))});
    const label = show(match[1] || '').trim();
    parts.push({text: !label || /^https?:\/\//.test(label) ? labelOf(url) : label, url});
    last = end;
  }
  if (last < hidden.length) parts.push({text: show(hidden.slice(last))});
  return parts;
}

export function readItems(text: string): Item[] {
  const items: Item[] = [];
  // How far the items above are indented, the outermost first
  const indents: number[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    const bullet = BULLET.exec(raw);
    if (!bullet) {
      indents.length = 0;
      items.push({depth: 0, parts: readParts(raw.trim())});
      continue;
    }
    const indent = bullet[1].replace(/\t/g, '    ').length;
    while (indents.length && indent < indents[indents.length - 1]) indents.pop();
    if (!indents.length || indent > indents[indents.length - 1]) indents.push(indent);
    items.push({depth: indents.length - 1, done: !!bullet[3] && bullet[3] !== ' ', parts: readParts(bullet[4])});
  }
  return items;
}

/** The text that readParts reads parts from: a link with its text, which its text and its address can't end. */
export const writeParts = (parts: Part[]): string =>
  parts
    .map(({text, url}) =>
      url
        ? `[${text.replace(/[\\[\]]/g, '\\$&')}](${url.replace(/[\s<>\\]/g, encodeURI).replace(/\(/g, '%28').replace(/\)/g, '%29')})`
        : text.replace(/\\/g, '\\\\')
    )
    .join('');

/**
 * The text that readItems reads lines from, each with what it is under and whether it is done. A line without text
 * is left out. A remark that starts like an item ("- ", "1. ") is kept from being one.
 */
export function writeItems(items: Item[]): string {
  const lines: string[] = [];
  for (const {depth, done, parts} of items) {
    const text = writeParts(parts).trim();
    if (!text) continue;
    lines.push(done === undefined ? text.replace(/^(?=[-*+]\s)|^(\d+)(?=[.)]\s)/, '$1\\') : `${'  '.repeat(depth)}- [${done ? 'x' : ' '}] ${text}`);
  }
  return lines.join('\n');
}
