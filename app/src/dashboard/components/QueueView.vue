<script setup lang="ts">
import {computed, ref, watch} from 'vue';
import {
  STATUS_FILTER_LABELS,
  STATUS_ORDER,
  currentStatuses,
  needsAttention,
  prKey,
  type Status,
  type StatusKey
} from '../../lib/status.ts';
import type {QueueEntry} from '../../lib/storage.ts';
import {fullTime, parsePullRequest, timeAgo} from '../format.ts';
import {busy, clock, request, state, toast} from '../store.ts';
import CredentialProblemCard from './CredentialProblemCard.vue';
import Octicon from './Octicon.vue';
import QueueRow from './QueueRow.vue';

type Scope = 'attention' | 'review' | 'finished' | 'all';
type Sort = 'activity' | 'updated' | 'added' | 'repo';

interface Row {
  key: string;
  entry: QueueEntry;
  statuses: Status[];
}

// Whether the user finished their review decides, not whether the pull request is merged. What needs attention is
// always among those to review.
const SCOPES: Array<{id: Scope; label: string}> = [
  {id: 'attention', label: 'Needs attention'},
  {id: 'review', label: 'To review'},
  {id: 'finished', label: 'Finished'},
  {id: 'all', label: 'All'}
];

const SORTS: Array<{id: Sort; label: string}> = [
  {id: 'activity', label: 'Needs attention first'},
  {id: 'updated', label: 'Recently updated'},
  {id: 'added', label: 'Recently added'},
  {id: 'repo', label: 'Repository'}
];

const remembered = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const remember = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Only a convenience
  }
};

const rows = computed<Row[]>(() =>
  ((state.hub && state.hub.queue) || []).map((entry) => ({key: prKey(entry), entry, statuses: currentStatuses(entry)}))
);
const checkedAt = computed(() => state.hub && state.hub.checkedAt);

function inScope(row: Row, scope: Scope): boolean {
  switch (scope) {
    case 'attention':
      return needsAttention(row.entry);
    case 'review':
      return !row.entry.finishedAt;
    case 'finished':
      return !!row.entry.finishedAt;
    default:
      return true;
  }
}

const counts = computed(() =>
  Object.fromEntries(SCOPES.map(({id}) => [id, rows.value.filter((row) => inScope(row, id)).length])) as Record<Scope, number>
);

// Until a scope is picked, show what needs attention, or else everything to review
const chosenScope = ref(remembered('treehub.queue.tab') as Scope | null);
const scope = computed<Scope>(() => chosenScope.value || (counts.value.attention ? 'attention' : 'review'));
function setScope(id: Scope) {
  chosenScope.value = id;
  remember('treehub.queue.tab', id);
}

const sort = ref<Sort>((remembered('treehub.queue.sort') as Sort | null) || 'activity');
watch(sort, (value) => remember('treehub.queue.sort', value));

// Statuses that rows must all have
const filters = ref<StatusKey[]>([]);
const scoped = computed(() => rows.value.filter((row) => inScope(row, scope.value)));
const hasStatus = (row: Row, key: StatusKey) => row.statuses.some((status) => status.key === key);

const available = computed(() =>
  STATUS_ORDER.map((key) => ({key, label: STATUS_FILTER_LABELS[key], count: scoped.value.filter((row) => hasStatus(row, key)).length}))
    .filter(({key, count}) => count > 0 || filters.value.includes(key))
);

function toggleFilter(key: StatusKey) {
  filters.value = filters.value.includes(key) ? filters.value.filter((k) => k !== key) : [...filters.value, key];
}

/** Latest time something happened on the pull request that TreeHub knows of. */
function activity(row: Row): number {
  const times = [row.entry.addedAt];
  if (row.entry.state) times.push(row.entry.state.updatedAt);
  for (const status of row.statuses) if (status.at) times.push(status.at);
  return Math.max(...times.map((time) => Date.parse(time) || 0));
}

const visible = computed(() => {
  const list = scoped.value.filter((row) => filters.value.every((key) => hasStatus(row, key)));
  const by = sort.value;
  return list.sort((a, b) => {
    if (by === 'activity') {
      const attention = Number(needsAttention(b.entry)) - Number(needsAttention(a.entry));
      return attention || activity(b) - activity(a);
    }
    if (by === 'updated') return activity(b) - activity(a);
    if (by === 'added') return Date.parse(b.entry.addedAt) - Date.parse(a.entry.addedAt);
    return a.entry.repo.localeCompare(b.entry.repo) || b.entry.number - a.entry.number;
  });
});

// ---------- Actions ----------

const input = ref('');
const note = ref('');

async function add() {
  const pr = parsePullRequest(input.value);
  if (!pr) {
    toast('Enter the URL of a pull request, or owner/repo#123.', {error: true});
    return;
  }
  const queued = rows.value.find((row) => row.key === prKey(pr));
  if (queued) {
    if (queued.entry.finishedAt) await putBack(queued);
    else toast(`${pr.repo}#${pr.number} is already in your queue.`);
    // Keeps a note typed for it, to put it there
    if (!note.value.trim()) input.value = '';
    return;
  }
  const submitted = {input: input.value, note: note.value};
  const result = await request('add', {
    type: 'treehub:setQueued',
    repo: pr.repo,
    number: pr.number,
    on: true,
    note: note.value.trim() || undefined
  });
  if (result !== undefined) {
    // Unless the next one is being typed already
    if (input.value === submitted.input) input.value = '';
    if (note.value === submitted.note) note.value = '';
    toast(`Added ${pr.repo}#${pr.number} to your queue.`);
  }
}

async function saveNote(row: Row, text: string, was?: string): Promise<boolean> {
  const {repo, number} = row.entry;
  const result = await request(`row:${row.key}`, {type: 'treehub:setNote', repo, number, note: text, was});
  if (result !== undefined) toast(text ? 'Note saved.' : 'Note removed.');
  return result !== undefined;
}

function submitOnCtrlEnter(event: KeyboardEvent) {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    void add();
  }
}

async function remove(row: Row) {
  const {repo, number, title, note, finishedAt, finishedHeadOid} = row.entry;
  const result = await request(`row:${row.key}`, {type: 'treehub:setQueued', repo, number, on: false});
  if (result === undefined) return;
  const undo = async () => {
    const restored = await request('undo', {type: 'treehub:setQueued', repo, number, on: true, title, note});
    // Finished as it was
    if (restored === undefined || !finishedAt) return;
    await request('undo', {type: 'treehub:setFinished', repo, number, asOf: finishedAt, headOid: finishedHeadOid, finished: true});
  };
  toast(`Removed ${repo}#${number} from your queue.`, {action: {label: 'Undo', run: () => void undo()}});
}

async function finish(row: Row) {
  const {repo, number} = row.entry;
  const result = await request(`row:${row.key}`, {type: 'treehub:setFinished', repo, number, finished: true});
  if (result === undefined) return;
  toast(`Finished reviewing ${repo}#${number}.`, {
    action: {label: 'Undo', run: () => void request('undo', {type: 'treehub:setFinished', repo, number, finished: false})}
  });
}

async function putBack(row: Row) {
  const {repo, number} = row.entry;
  const result = await request(`row:${row.key}`, {type: 'treehub:setFinished', repo, number, finished: false});
  if (result !== undefined) toast(`${repo}#${number} is back to review.`);
}

async function markSeen(row: Row) {
  const {repo, number} = row.entry;
  await request(`row:${row.key}`, {type: 'treehub:seen', repo, number, force: true});
}

async function refresh() {
  await request('refresh', {type: 'treehub:refresh'});
}
</script>

<template>
  <section class="page">
    <div class="page-head">
      <div>
        <h1>Review queue</h1>
        <p class="muted">
          Pull requests you are following, with what changed for you.
          <template v-if="checkedAt">
            Updated <time :datetime="checkedAt" :title="fullTime(checkedAt)">{{ timeAgo(checkedAt, clock) }}</time>.
          </template>
        </p>
      </div>
      <button type="button" class="btn" :disabled="busy.refresh" @click="refresh">
        <Octicon name="sync" :class="{spin: busy.refresh}" />
        {{ busy.refresh ? 'Refreshing…' : 'Refresh' }}
      </button>
    </div>

    <form class="add" @submit.prevent="add">
      <div class="add-form">
        <Octicon name="plus" class="add-icon" />
        <input
          v-model="input"
          type="text"
          placeholder="Add a pull request: paste its URL or type owner/repo#123"
          aria-label="Pull request to add"
          spellcheck="false"
          autocomplete="off"
        />
        <button type="submit" class="btn btn-primary" :disabled="busy.add || !input.trim()">Add</button>
      </div>
      <textarea
        v-if="input.trim() || note"
        v-model="note"
        class="add-note"
        rows="2"
        maxlength="2000"
        placeholder="Note (optional): why you follow it, what to check… You can search notes."
        aria-label="Note"
        @keydown="submitOnCtrlEnter"
      />
    </form>

    <CredentialProblemCard v-if="state.refreshFailure && state.refreshFailure.problem" :problem="state.refreshFailure.problem">
      <button type="button" class="btn" :disabled="busy.refresh" @click="refresh">Retry</button>
    </CredentialProblemCard>
    <div v-else-if="state.refreshFailure" class="flash flash-error">
      <Octicon name="alert" />
      <span>{{ state.refreshFailure.error }}</span>
      <button type="button" class="btn btn-sm" :disabled="busy.refresh" @click="refresh">Retry</button>
    </div>

    <template v-if="rows.length">
      <div class="queue-controls">
        <div class="segmented" role="tablist" aria-label="Show">
          <button
            v-for="item in SCOPES"
            :key="item.id"
            type="button"
            role="tab"
            :aria-selected="scope === item.id"
            :class="{selected: scope === item.id, attention: item.id === 'attention' && counts.attention > 0}"
            @click="setScope(item.id)"
          >
            {{ item.label }} <span class="count">{{ counts[item.id] }}</span>
          </button>
        </div>
        <label class="sort">
          <span class="muted">Sort</span>
          <select v-model="sort">
            <option v-for="item in SORTS" :key="item.id" :value="item.id">{{ item.label }}</option>
          </select>
        </label>
      </div>

      <div v-if="available.length" class="filters" aria-label="Filter by status">
        <Octicon name="filter" class="muted" />
        <button
          v-for="item in available"
          :key="item.key"
          type="button"
          class="filter"
          :class="{selected: filters.includes(item.key)}"
          :aria-pressed="filters.includes(item.key)"
          @click="toggleFilter(item.key)"
        >
          {{ item.label }} <span class="count">{{ item.count }}</span>
        </button>
        <button v-if="filters.length" type="button" class="link" @click="filters = []">Clear</button>
      </div>

      <ul v-if="visible.length" class="pr-list">
        <QueueRow
          v-for="row in visible"
          :key="row.key"
          :entry="row.entry"
          :statuses="row.statuses"
          :busy="busy[`row:${row.key}`]"
          :save-note="(note, was) => saveNote(row, note, was)"
          @remove="remove(row)"
          @seen="markSeen(row)"
          @finish="finish(row)"
          @unfinish="putBack(row)"
        />
      </ul>
      <div v-else class="blankslate">
        <template v-if="filters.length">
          <h2>No pull requests match these filters</h2>
          <button type="button" class="btn" @click="filters = []">Clear filters</button>
        </template>
        <template v-else-if="scope === 'attention'">
          <Octicon name="check-circle" :size="32" class="success" />
          <h2>You are all caught up</h2>
          <p>Nothing in your queue needs your attention right now.</p>
        </template>
        <template v-else-if="scope === 'review'">
          <Octicon name="check-circle" :size="32" class="success" />
          <h2>Nothing left to review</h2>
          <p>You finished reviewing every pull request of your queue.</p>
        </template>
        <template v-else-if="scope === 'finished'">
          <h2>Nothing finished yet</h2>
          <p>
            Click <Octicon name="check-circle" /> on a pull request once you are done reviewing it, merged or not. It comes
            back by itself if you get a review request, a reply or a mention, or if commits are pushed after your review.
          </p>
        </template>
        <template v-else>
          <h2>Nothing here</h2>
          <p>No pull requests of your queue are in this list.</p>
        </template>
      </div>
    </template>

    <div v-else class="blankslate">
      <Octicon name="code-review" :size="32" />
      <h2>Your review queue is empty</h2>
      <p>
        On a pull request, click <Octicon name="code-review" /> in the TreeHub sidebar to follow it here, or paste its
        link above. TreeHub then tells you about review requests, new commits since your review, replies, mentions and
        more.
      </p>
    </div>
  </section>
</template>
