// How what a list links to shows, next to the link: its state on GitHub or in Apache's Jira, and its title for a
// link without a text of its own.
import {issueOf, pullOf, type JiraIssue, type LinkState, type Part} from '../lib/goals.ts';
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
// ... and an issue in Apache's Jira, by what Jira takes its status for: to do, under way or done
const JIRA_STATES: Record<string, Omit<Chip, 'label'>> = {
  new: {tone: 'tone-success', icon: 'issue-opened'},
  indeterminate: {tone: 'tone-accent', icon: 'dot-fill'},
  done: {tone: 'tone-done', icon: 'check-circle'}
};

/** How an issue in Apache's Jira shows: by its status, with how it was resolved when not by fixing it. */
export const jiraChip = ({status, category, resolution}: JiraIssue): Chip => ({
  label: resolution && resolution !== 'Fixed' ? `${status}: ${resolution}` : status,
  ...(JIRA_STATES[category] || {tone: '', icon: 'dot-fill'})
});

/** What GitHub and Jira said of what the lists link to: by pull request or issue (prKey), and by key in Jira. */
export interface Known {
  links: Map<string, LinkState>;
  issues: Map<string, JiraIssue>;
}

/** What to show next to a link: the state of what it is to, and its title when the link shows as its address does. */
export function toldOf({links, issues}: Known, part: Part): {title?: string; chip: Chip} | undefined {
  const ref = pullOf(part.url);
  const link = ref && links.get(prKey(ref));
  if (link) {
    const chip = (link.issue && ISSUE_STATES[link.state]) || PULL_STATES[link.state];
    return {chip, title: part.text === `${link.repo}#${link.number}` ? link.title : undefined};
  }
  const issue = issues.get(issueOf(part.url) || '');
  return issue && {chip: jiraChip(issue), title: part.text === issue.key ? issue.title : undefined};
}
