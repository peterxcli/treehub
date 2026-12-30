// The card of an issue in Jira, which shows with the pointer on a link to it: what a row has no room for.
import {issueUrl, keyOf, siteOf, type JiraIssue} from '../lib/goals.ts';
import {jiraChip, pullChip, type Chip, type Known} from './chips.ts';

/** What a line of a card says of the issue: text, or chips, of which one with an address opens it. */
export interface CardLine {
  label: string;
  text?: string;
  /** Said for lack of anything to say, like "Unassigned" */
  faint?: boolean;
  chips?: Array<Chip & {url?: string}>;
}

export interface Card {
  /** The issue as its Jira names it, where that Jira is, and the address of the issue there */
  key: string;
  host: string;
  url: string;
  title: string;
  lines: CardLine[];
}

type Said = Omit<CardLine, 'label'>;

const none = (text: string): Said => ({text, faint: true});

/**
 * What a card tells of an issue, a line each, in this order; nothing of what isn't known of it. To tell more, add a
 * line here. If that is of something which isn't read of an issue yet, see ASKED in lib/goals.ts.
 */
const LINES: Array<{label: string; of: (issue: JiraIssue, known: Known) => Said | undefined}> = [
  {label: 'Status', of: (issue) => ({chips: [jiraChip(issue)]})},
  {label: 'Assignee', of: ({assignee}) => (assignee === undefined ? undefined : assignee ? {text: assignee} : none('Unassigned'))},
  {label: 'Pull requests', of: ({pulls}, {links}) => pulls && (pulls.length ? {chips: pulls.map((pull) => pullChip(links, pull))} : none('None linked'))}
];

/** The card of an issue; none for one that isn't known. */
export function cardOf(known: Known, key: string): Card | undefined {
  const issue = known.issues.get(key);
  if (!issue) return undefined;
  const lines = LINES.flatMap(({label, of}) => {
    const said = of(issue, known);
    return said ? [{label, ...said}] : [];
  });
  return {key: keyOf(key), host: siteOf(key) || 'issues.apache.org', url: issueUrl(key), title: issue.title, lines};
}
