// Apache's Jira, read as anyone can read it: the issues that the user's plan links to.
import {APACHE_JIRA} from '../config.ts';
import {readJira, type JiraData, type JiraIssue} from './goals.ts';

/** What the user allows TreeHub, in the dashboard, to read it. */
export const JIRA_ACCESS = {origins: [new URL('/*', APACHE_JIRA).href]};
// Jira can be slow: the rest doesn't wait for it longer
const TIMEOUT_MS = 10 * 1000;

/** The issues that a search finds (jiraSearch in goals.ts). */
export async function fetchJira(search: string): Promise<JiraIssue[]> {
  // Without the user's cookies there: as anyone
  const response = await fetch(`${APACHE_JIRA}${search}`, {credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS)});
  if (!response.ok) throw new Error(`Apache's Jira answered ${response.status}.`);
  return readJira((await response.json()) as JiraData);
}
