// Jira, read by the browser: the issues that the user's plans link to, and the pull requests of these. Apache's Jira
// is read as anyone can read it. A site of Jira Cloud is read as the user who is signed in to it in this browser,
// with their cookies there: TreeHub has no other access to it, and only asks, never changes anything.
import {APACHE_JIRA} from '../config.ts';
import {
  cloudIssue,
  cloudSearch,
  devKinds,
  devPulls,
  devSummary,
  hasAll,
  jiraSearch,
  keyOf,
  pullsDue,
  pullsOf,
  readDevPulls,
  readJira,
  readRemoteLinks,
  remoteLinks,
  type IssuePull,
  type JiraData,
  type JiraFound,
  type JiraIssue
} from './goals.ts';

/** Where a Jira answers: Apache's (no site), or a site of Jira Cloud. */
const baseOf = (site: string): string => (site ? `https://${site}` : APACHE_JIRA);

/** What the user allows TreeHub, in the dashboard, to read a Jira. */
export const jiraAccess = (site: string): {origins: string[]} => ({origins: [new URL('/*', baseOf(site)).href]});

// Jira can be slow: the rest doesn't wait for it longer
const TIMEOUT_MS = 10 * 1000;
// How many requests a Jira gets at once
const AT_ONCE = 4;

/** A Jira that answered, but not what was asked. */
export class JiraError extends Error {
  readonly status: number;

  constructor(site: string, status: number) {
    super(`${site || "Apache's Jira"} answered ${status}.`);
    this.name = 'JiraError';
    this.status = status;
  }
}

const refused = (err: unknown, ...statuses: number[]): boolean => err instanceof JiraError && statuses.includes(err.status);

async function ask<T>(site: string, path: string): Promise<T> {
  const response = await fetch(`${baseOf(site)}${path}`, {
    credentials: site ? 'include' : 'omit',
    headers: {Accept: 'application/json'},
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (!response.ok) throw new JiraError(site, response.status);
  return (await response.json()) as T;
}

/** What `read` makes of each, a few at a time, in their order. */
async function each<T, R>(all: T[], read: (one: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const work = async () => {
    while (next < all.length) {
      const at = next++;
      results[at] = await read(all[at]);
    }
  };
  await Promise.all(Array.from({length: Math.min(AT_ONCE, all.length)}, work));
  return results;
}

/**
 * The issues of a site of Jira Cloud that a pull needs: all of those that aren't known yet with what is asked of one
 * (`known` has the others), each asked for by itself, as the site refuses to search for a key it doesn't know; and
 * of the others those that changed since. Undefined when the site doesn't know the user: they aren't signed in to it
 * in this browser.
 */
async function readCloud(site: string, keys: string[], known: Set<string>, since: string | undefined, time: number): Promise<JiraIssue[] | undefined> {
  try {
    await ask(site, '/rest/api/3/myself');
  } catch (err) {
    if (refused(err, 401, 403)) return undefined;
    throw err;
  }
  const one = async (key: string): Promise<JiraIssue[]> => {
    try {
      return readJira({issues: [await ask<JiraFound>(site, cloudIssue(key))]}, site);
    } catch (err) {
      // No such issue, or none for this user
      if (refused(err, 400, 403, 404)) return [];
      throw err;
    }
  };
  const old = keys.filter((key) => since && known.has(key));
  const fresh = keys.filter((key) => !old.includes(key));
  let changed: JiraIssue[] = [];
  try {
    let page: string | undefined;
    while (old.length) {
      const data = await ask<JiraData>(site, cloudSearch(old, since!, time, page));
      changed.push(...readJira(data, site));
      page = data.nextPageToken || undefined;
      if (!page) break;
    }
  } catch (err) {
    // One of them is gone: each by itself, then
    if (!refused(err, 400)) throw err;
    changed = (await each(old, one)).flat();
  }
  return [...(await each(fresh, one)).flat(), ...changed];
}

/**
 * The pull requests that a Jira links an issue to: those among what it links to elsewhere, and in Jira Cloud those of
 * its development panel. Undefined when the Jira didn't answer, to ask again.
 */
async function readPulls(site: string, issue: JiraIssue): Promise<IssuePull[] | undefined> {
  /** What a request tells, or nothing when the Jira refuses it: a site may not have such links. */
  const told = async (path: string): Promise<unknown> => {
    try {
      return await ask(site, path);
    } catch (err) {
      if (refused(err, 400, 403, 404)) return undefined;
      throw err;
    }
  };
  try {
    const pulls = readRemoteLinks(await told(remoteLinks(issue.key)));
    for (const kind of site && issue.id ? devKinds(await told(devSummary(issue.id))) : []) {
      pulls.push(...readDevPulls(await told(devPulls(issue.id!, kind))));
    }
    return pullsOf(pulls);
  } catch (err) {
    console.warn(`[TreeHub] reading the pull requests of ${keyOf(issue.key)} failed:`, err);
    return undefined;
  }
}

/**
 * What a pull reads of one Jira (see pullIssues in lib/hub.ts): the issues that the lists link to there (`keys`)
 * which aren't known yet, with their subtasks in Apache's, and those that changed since the last pull (`since`); each
 * with the pull requests that Jira links it to, which are also read for the issues whose are due (see pullsDue).
 * Returns the issues that are to save. Undefined when the user isn't signed in to the site.
 * @param keys of the issues the lists link to in this Jira: not none
 * @param known the issues of this Jira that the backend has
 */
export async function readSite(site: string, keys: string[], known: JiraIssue[], since: string | undefined, time: number): Promise<JiraIssue[] | undefined> {
  const before = new Map(known.map((issue) => [issue.key, issue]));
  const whole = new Set(known.filter(hasAll).map(({key}) => key));
  const read = site ? await readCloud(site, keys, whole, since, time) : readJira(await ask<JiraData>(site, jiraSearch(keys, known, since, time)));
  if (!read) return undefined;
  // As it was just read, with the pull requests it had until they are read again
  const latest = new Map<string, JiraIssue>();
  for (const issue of read) {
    const {pulls, pullsAt} = before.get(issue.key) || {};
    latest.set(issue.key, pulls ? {...issue, pulls, pullsAt} : issue);
  }
  const due = keys.flatMap((key) => {
    const issue = latest.get(key) || before.get(key);
    return issue && (latest.has(key) || pullsDue(issue, time)) ? [issue] : [];
  });
  await each(due, async (issue) => {
    const pulls = await readPulls(site, issue);
    if (pulls) latest.set(issue.key, {...issue, pulls, pullsAt: time});
  });
  return [...latest.values()];
}
