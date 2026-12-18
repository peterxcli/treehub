<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref} from 'vue';
import {STALE_MS} from '../../config.ts';
import {groupSubjects, labelOf, summarize, type ActivityCommit, type ActivityEntry, type ActivitySubject} from '../../lib/activity.ts';
import type {ActivityStatus} from '../../lib/storage.ts';
import {fullTime, groupByDay, timeAgo} from '../format.ts';
import type {OcticonName} from '../icons.ts';
import {busy, clock, request, toast} from '../store.ts';
import Octicon from './Octicon.vue';

const PAGE_SIZE = 100;

interface Page {
  entries: ActivityEntry[];
  nextCursor?: string;
  status: ActivityStatus;
}

const entries = ref<ActivityEntry[]>([]);
const nextCursor = ref<string | undefined>();
const status = ref<ActivityStatus | null>(null);
const loading = ref(false);
// Whether older pages are shown too
let older = false;

/** Loads the latest page, keeping the older ones that are shown, or the next page. */
async function load(more = false) {
  if (loading.value || (more && !nextCursor.value)) return;
  loading.value = true;
  const page = await request<Page>('activityList', {
    type: 'treehub:listActivity',
    limit: PAGE_SIZE,
    cursor: more ? nextCursor.value : undefined
  });
  loading.value = false;
  if (!page) return;
  status.value = page.status;
  const latest = new Set(page.entries.map((entry) => entry.id));
  const kept = entries.value.filter((entry) => !latest.has(entry.id));
  entries.value = more ? [...kept, ...page.entries] : [...page.entries, ...(older ? kept : [])];
  if (more || !older) nextCursor.value = page.nextCursor;
  older = older || more;
}

/** Reads GitHub again, unless it was read more recently than `ifOlderThanMs`, and shows what is new. */
async function refresh(ifOlderThanMs?: number) {
  const latest = await request<ActivityStatus>('activity', {type: 'treehub:refreshActivity', ifOlderThanMs});
  if (!latest) return;
  const changed = !status.value || latest.checkedAt !== status.value.checkedAt;
  status.value = latest;
  if (changed) await load();
}

const onVisibilityChange = () => {
  if (document.visibilityState === 'visible') void refresh(STALE_MS);
};

onMounted(async () => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  await load();
  await refresh(STALE_MS);
});
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVisibilityChange));

const days = computed(() =>
  groupByDay(entries.value, (entry) => entry.at, clock.value).map((day) => ({
    label: day.label,
    summary: summarize(day.items),
    subjects: groupSubjects(day.items)
  }))
);

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'});

const subjectIcon = (subject: ActivitySubject): OcticonName =>
  subject.number ? (subject.issue ? 'issue-opened' : 'git-pull-request') : 'repo';

function subjectTitle(subject: ActivitySubject): string {
  if (!subject.number) return subject.repo;
  return subject.title || `${subject.issue ? 'Issue' : 'Pull request'} #${subject.number}`;
}

function icon(entry: ActivityEntry): OcticonName {
  switch (entry.kind) {
    case 'push':
    case 'branch_created':
      return 'git-commit';
    case 'pr_opened':
    case 'pr_reopened':
      return 'git-pull-request';
    case 'pr_merged':
      return 'git-merge';
    case 'pr_closed':
      return 'git-pull-request-closed';
    case 'review':
      if (entry.state === 'approved') return 'check';
      if (entry.state === 'changes_requested') return 'file-diff';
      return entry.comments && entry.comments === entry.replies ? 'reply' : 'code-review';
    case 'review_comment':
      return entry.comments === entry.replies ? 'reply' : 'comment';
    case 'comment':
    case 'commit_comment':
      return 'comment';
    case 'issue_opened':
    case 'issue_closed':
    case 'issue_reopened':
      return 'issue-opened';
    case 'tag_created':
    case 'release':
      return 'archive';
    case 'repo_created':
    case 'forked':
      return 'repo';
    case 'review_requested':
      return 'eye';
  }
}

/** The color of what an entry did to its pull request. */
function tone(entry: ActivityEntry): string | undefined {
  if (entry.kind === 'pr_merged') return 'merged';
  if (entry.kind === 'pr_closed' || entry.state === 'changes_requested') return 'closed';
  if (entry.kind === 'pr_opened' || entry.state === 'approved') return 'open';
  return entry.kind === 'review_requested' ? 'asked' : undefined;
}

// In the pull request, for a branch of a fork
const commitUrl = (entry: ActivityEntry, commit: ActivityCommit) =>
  `https://github.com/${entry.repo}/${entry.number ? `pull/${entry.number}/commits` : 'commit'}/${commit.oid}`;

const hiddenCommits = (entry: ActivityEntry) => (entry.commitCount || 0) - (entry.commits ? entry.commits.length : 0);

async function setPaused(paused: boolean) {
  const stored = await request<ActivityStatus>('activityStatus', {type: 'treehub:setActivityPaused', paused});
  if (!stored) return;
  status.value = stored;
  if (!paused) await refresh();
}

async function clearAll() {
  const confirmed = window.confirm(
    'Clear your activity?\n\nAll of it is deleted from the TreeHub server. What you did on GitHub until now is not added again.'
  );
  if (!confirmed) return;
  const stored = await request<ActivityStatus>('clearActivity', {type: 'treehub:clearActivity'});
  if (!stored) return;
  status.value = stored;
  entries.value = [];
  nextCursor.value = undefined;
  older = false;
  toast('Activity cleared.');
}
</script>

<template>
  <section class="page">
    <div class="page-head">
      <div>
        <h1>Activity</h1>
        <p class="muted">
          What you did on GitHub, day by day: your commits, pull requests, reviews and comments, and the reviews asked
          of you. Kept for a year.
          <template v-if="status && status.checkedAt">
            Updated
            <time :datetime="status.checkedAt" :title="fullTime(status.checkedAt)">{{ timeAgo(status.checkedAt, clock) }}</time>.
          </template>
        </p>
      </div>
      <div v-if="status" class="history-settings">
        <button type="button" class="btn" :disabled="busy.activity || status.paused" @click="refresh()">
          <Octicon name="sync" :class="{spin: busy.activity}" />
          {{ busy.activity ? 'Refreshing…' : 'Refresh' }}
        </button>
        <button type="button" class="btn" :disabled="busy.activityStatus" @click="setPaused(!status.paused)">
          {{ status.paused ? 'Resume' : 'Pause' }}
        </button>
        <button type="button" class="btn" :disabled="busy.clearActivity || !entries.length" @click="clearAll">
          <Octicon name="trash" /> Clear
        </button>
      </div>
    </div>

    <div v-if="status && status.paused" class="flash">
      <Octicon name="history" />
      <span>Paused: what you do on GitHub isn't added to your activity, also not later.</span>
    </div>

    <div v-for="day in days" :key="day.label" class="history-group">
      <h2 class="history-day">
        {{ day.label }}
        <span class="activity-summary muted">{{ day.summary.join(' · ') }}</span>
      </h2>
      <ul class="pr-list">
        <li v-for="subject in day.subjects" :key="subject.key" class="pr activity-row">
          <span class="pr-state"><Octicon :name="subjectIcon(subject)" /></span>
          <div class="pr-main">
            <a class="pr-title" :href="subject.url" target="_blank" rel="noopener">{{ subjectTitle(subject) }}</a>
            <div v-if="subject.number" class="pr-meta">
              <a :href="`https://github.com/${subject.repo}`" target="_blank" rel="noopener">{{ subject.repo }}</a>
              <span>#{{ subject.number }}</span>
            </div>
            <ul class="activity-lines">
              <li v-for="entry in subject.entries" :key="entry.id" class="activity-line">
                <time class="history-time muted" :datetime="entry.at" :title="fullTime(entry.at)">{{ time(entry.at) }}</time>
                <span class="pr-state" :class="tone(entry)"><Octicon :name="icon(entry)" /></span>
                <div>
                  <a :href="entry.url" target="_blank" rel="noopener">{{ labelOf(entry) }}</a>
                  <ul v-if="entry.commits && entry.commits.length" class="activity-commits">
                    <li v-for="commit in entry.commits" :key="commit.oid">
                      <a :href="commitUrl(entry, commit)" target="_blank" rel="noopener"><code>{{ commit.oid.slice(0, 7) }}</code></a>
                      {{ commit.title }}
                    </li>
                    <li v-if="hiddenCommits(entry) > 0">and {{ hiddenCommits(entry) }} more</li>
                  </ul>
                </div>
              </li>
            </ul>
          </div>
        </li>
      </ul>
    </div>

    <div v-if="nextCursor" class="load-more">
      <button type="button" class="btn" :disabled="loading" @click="load(true)">
        {{ loading ? 'Loading…' : 'Show older' }}
      </button>
    </div>

    <div v-if="status && !entries.length" class="blankslate">
      <Octicon name="history" :size="32" />
      <h2>{{ busy.activity ? 'Reading your activity on GitHub…' : 'No activity yet' }}</h2>
      <p>
        While you are signed in, TreeHub keeps what you do on GitHub, so that you can look back at each day here.
        {{ status.from ? 'It goes on from when you last cleared or resumed it.' : 'It starts with what GitHub still tells of the last 30 days.' }}
      </p>
    </div>
  </section>
</template>
