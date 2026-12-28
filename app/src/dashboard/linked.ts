// The lists of a plan that shows (the user's goals, or a sprint plan), with what they link to: the document they
// are in, what GitHub and Jira said of the links, which of them are being asked about, when to ask again, and which
// Jiras this browser can't read.
import {computed, onBeforeUnmount, ref, watch} from 'vue';
import {jiraOf, linksOf, signOf, siteOf, subtasksOf, type JiraIssue, type Linked, type LinksRead} from '../lib/goals.ts';
import {withSubtasks} from '../lib/items.ts';
import {jiraAccess} from '../lib/jira.ts';
import {readText, writeText} from '../lib/lists.ts';
import {prKey} from '../lib/status.ts';
import type {Known} from './chips.ts';
import type {Live} from './live.ts';
import {state} from './store.ts';

// What the lists link to is read once the user stopped writing for this long
const LINKED_MS = 2000;

/** A Jira that the lists link to and this browser can't read: the user didn't allow it here, or isn't signed in to it. */
export interface ClosedJira {
  /** The site of Jira Cloud; "" for Apache's Jira */
  site: string;
  /** Where it is, as the browser names it when it asks */
  host: string;
  /** How many issues the lists link to there */
  count: number;
  needs: 'access' | 'signin';
}

export function useLinked(plan: {
  /** The lists as the browsers share them, when the plan shows */
  live: () => Live | undefined;
  /** How each list is named in the document */
  names: () => string[];
  /** What the backend keeps of what the lists link to: the issues in Jira, and what GitHub said, once it was read */
  issues: () => JiraIssue[];
  read: () => LinksRead | undefined;
  /** Whether GitHub and Jira are this browser's to read for the plan: for its owner */
  mine: () => boolean;
  /** Reads them again */
  refresh: () => Promise<unknown>;
}) {
  const doc = computed(() => {
    const live = plan.live();
    return live ? live.doc.value : undefined;
  });

  /** Whether the lists are read, and the room isn't there: what the user writes waits. */
  const isAway = computed(() => !!doc.value && !plan.live()!.here.value);
  const others = computed(() => {
    const live = plan.live();
    return live ? live.peers.value : [];
  });

  /** The rows of each list, as they are now. */
  const lists = computed(() => {
    if (!doc.value) return undefined;
    void plan.live()!.changes.value;
    return plan.names().map((name) => readText(doc.value!.getText(name)));
  });

  /** What the lists link to: GitHub and Jira are asked about it. */
  const linked = computed<Linked | undefined>(() => {
    if (!lists.value) return undefined;
    const all = lists.value.flat();
    return {refs: linksOf(all), jira: jiraOf(all)};
  });

  // How many times GitHub and Jira are being asked now about what the lists link to, and whether they are about to be
  const asking = ref(0);
  const scheduled = ref(false);

  /** Counts a request that asks GitHub and Jira, while it runs. */
  async function during<T>(ask: () => Promise<T>): Promise<T> {
    asking.value++;
    try {
      return await ask();
    } finally {
      asking.value--;
    }
  }

  // The lists link to something else than GitHub was last asked about: time to ask
  let timer: ReturnType<typeof setTimeout> | undefined;
  watch(
    () => {
      const read = plan.mine() && linked.value && plan.read();
      return read && signOf(linked.value!) !== read.linked && signOf(linked.value!);
    },
    (changed) => {
      clearTimeout(timer);
      scheduled.value = !!changed;
      if (!changed) return;
      timer = setTimeout(() => {
        scheduled.value = false;
        void plan.refresh();
      }, LINKED_MS);
    }
  );
  onBeforeUnmount(() => clearTimeout(timer));

  // ---------- Jira ----------

  const sites = computed(() => [...new Set((linked.value ? linked.value.jira : []).map(siteOf))]);
  // Whether this browser may read each Jira: the user allows it here, once
  const allowed = ref<Record<string, boolean>>({});
  watch(
    () => sites.value.join(' '),
    async () => {
      const found = await Promise.all(sites.value.map(async (site) => [site, await chrome.permissions.contains(jiraAccess(site))] as const));
      allowed.value = Object.fromEntries(found);
    },
    {immediate: true}
  );

  /** The Jiras that the lists link to and this browser can't read. */
  const closed = computed<ClosedJira[]>(() =>
    sites.value.flatMap((site) => {
      const signedOut = !!site && (state.jiraAway || []).includes(site);
      if (!plan.mine() || !(allowed.value[site] === false || signedOut)) return [];
      const count = linked.value!.jira.filter((key) => siteOf(key) === site).length;
      return [{site, host: site || 'issues.apache.org', count, needs: allowed.value[site] === false ? 'access' : 'signin'}];
    })
  );

  /** Asks the user, by the browser, to let TreeHub read a Jira. */
  async function allow(site: string) {
    const granted = await chrome.permissions.request(jiraAccess(site));
    allowed.value = {...allowed.value, [site]: granted};
    if (granted) void plan.refresh();
  }

  /**
   * What GitHub and Jira are being asked about by this browser, or are about to be: the links to it show that. While
   * they are asked, that is all that the lists link to; before, what they weren't asked about yet. As one text, which
   * is the same as long as they are: the lists are drawn again when it changes, not whenever they are written in.
   */
  const beingRead = computed(() => {
    if (!plan.mine() || !linked.value || !(asking.value || scheduled.value)) return '';
    const shut = new Set(closed.value.map(({site}) => site));
    const all = [...linked.value.refs.map(prKey), ...linked.value.jira.filter((key) => !shut.has(siteOf(key)))];
    const read = plan.read();
    const asked = new Set(asking.value || !read || !read.linked ? [] : read.linked.split(' '));
    return all.filter((key) => !asked.has(key)).join(' ');
  });

  const issues = computed(() => new Map(plan.issues().map((issue) => [issue.key, issue])));
  const known = computed<Known>(() => {
    const read = plan.read();
    return {
      links: new Map((read ? read.links : []).map((link) => [prKey(link), link])),
      issues: issues.value,
      reading: new Set(beingRead.value ? beingRead.value.split(' ') : [])
    };
  });

  /**
   * Puts the subtasks of the issues that the lists link to under their items (see withSubtasks). One of the browsers
   * that have the lists open does: the one that came first.
   */
  watch([lists, issues, others], () => {
    const live = plan.live();
    const me = live && live.me.value;
    if (!lists.value || !me || !live.here.value || others.value.some(({id}) => id < me.id)) return;
    const open = (key: string) => subtasksOf(issues.value, key).map((issue) => ({key: issue.key, open: issue.category !== 'done'}));
    doc.value!.transact(() => {
      lists.value!.forEach((rows, index) => {
        const next = withSubtasks(rows, open);
        if (next) writeText(doc.value!.getText(plan.names()[index]), next);
      });
    });
  });

  return {doc, isAway, others, lists, linked, during, closed, allow, known};
}
