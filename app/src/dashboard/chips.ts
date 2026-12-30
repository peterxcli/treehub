// How what a list links to shows, next to the link: its state on GitHub or in Jira, its title for a link without a
// text of its own, and for an issue in Jira the pull requests that Jira links it to.
import {issueOf, keyOf, pullNumber, pullOf, type IssuePull, type JiraIssue, type LinkState, type Part} from '../lib/goals.ts';
import {prKey} from '../lib/status.ts';
import type {OcticonName} from './icons.ts';

export interface Chip {
  label: string;
  tone: string;
  icon: OcticonName;
}

// How a linked pull request shows, as on GitHub
const PULL_STATES: Record<LinkState['state'], Chip> = {
  open: {label: 'Open', tone: 'tone-success', icon: 'git-pull-request'},
  draft: {label: 'Draft', tone: '', icon: 'git-pull-request-draft'},
  merged: {label: 'Merged', tone: 'tone-done', icon: 'git-merge'},
  closed: {label: 'Closed', tone: 'tone-danger', icon: 'git-pull-request-closed'}
};
// ... and an issue, which is open or closed
const ISSUE_STATES: Partial<typeof PULL_STATES> = {
  open: {label: 'Open', tone: 'tone-success', icon: 'issue-opened'},
  closed: {label: 'Closed', tone: 'tone-done', icon: 'check-circle'}
};
// ... and an issue in Jira, by what Jira takes its status for: to do, under way or done
const JIRA_STATES: Record<string, Omit<Chip, 'label'>> = {
  new: {tone: 'tone-success', icon: 'issue-opened'},
  indeterminate: {tone: 'tone-accent', icon: 'dot-fill'},
  done: {tone: 'tone-done', icon: 'check-circle'}
};

/** How an issue in Jira shows: by its status, with how it was resolved when not by fixing it. */
export const jiraChip = ({status, category, resolution}: JiraIssue): Chip => ({
  label: resolution && resolution !== 'Fixed' ? `${status}: ${resolution}` : status,
  ...(JIRA_STATES[category] || {tone: '', icon: 'dot-fill'})
});

/** What GitHub and Jira said of what the lists link to: by pull request or issue (prKey), and by key in Jira. */
export interface Known {
  links: Map<string, LinkState>;
  issues: Map<string, JiraIssue>;
  /** Those that GitHub or Jira is being asked about now, or is about to be, by the same */
  reading: Set<string>;
}

/** A pull request that Jira links an issue to: its number, with its state when GitHub or Jira said it, and its address. */
export interface PullChip extends Chip {
  url: string;
}

/** What shows next to a link. */
export interface Told {
  /** The title of what it is to, when the link shows as its address does */
  title?: string;
  /** Its state, once GitHub or Jira said it */
  chip?: Chip;
  /** Whether it is being read: that shows too */
  reading: boolean;
  /** For an issue in Jira: the pull requests that Jira links it to */
  pulls?: PullChip[];
}

/** How a pull request of an issue shows: GitHub knows the state of its own better than Jira, which may not say any. */
export function pullChip(links: Known['links'], {url, state}: IssuePull): PullChip {
  const ref = pullOf(url);
  const link = ref && links.get(prKey(ref));
  const found = link ? PULL_STATES[link.state] : state && PULL_STATES[state];
  const number = `#${pullNumber(url)}`;
  return found ? {...found, label: `${number} ${found.label}`, url} : {label: number, tone: '', icon: 'git-pull-request', url};
}

/** What to show next to a link; nothing when it isn't known what it is to, and isn't being asked. */
export function toldOf({links, issues, reading}: Known, part: Part): Told | undefined {
  const ref = pullOf(part.url);
  const key = ref ? prKey(ref) : issueOf(part.url);
  if (!key) return undefined;
  const link = ref && links.get(key);
  if (link) {
    const chip = (link.issue && ISSUE_STATES[link.state]) || PULL_STATES[link.state];
    return {chip, title: part.text === `${link.repo}#${link.number}` ? link.title : undefined, reading: reading.has(key)};
  }
  const issue = ref ? undefined : issues.get(key);
  if (issue) {
    const pulls = (issue.pulls || []).map((pull) => pullChip(links, pull));
    return {chip: jiraChip(issue), title: part.text === keyOf(issue.key) ? issue.title : undefined, reading: reading.has(key), ...(pulls.length ? {pulls} : {})};
  }
  return reading.has(key) ? {reading: true} : undefined;
}
