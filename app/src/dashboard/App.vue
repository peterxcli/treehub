<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref, watch} from 'vue';
import logo from '../../../icons/icon48.png';
import {STALE_MS} from '../config.ts';
import {needsAttention} from '../lib/status.ts';
import AccountMenu from './components/AccountMenu.vue';
import ActivityView from './components/ActivityView.vue';
import BookmarksView from './components/BookmarksView.vue';
import CredentialProblemCard from './components/CredentialProblemCard.vue';
import GoalsView from './components/GoalsView.vue';
import HistoryView from './components/HistoryView.vue';
import Octicon from './components/Octicon.vue';
import QueueView from './components/QueueView.vue';
import SearchView from './components/SearchView.vue';
import SignIn from './components/SignIn.vue';
import SprintsView from './components/SprintsView.vue';
import Toasts from './components/Toasts.vue';
import {init, loaded, problem, request, state} from './store.ts';

const VIEW_TITLES = {queue: 'Review queue', bookmarks: 'Bookmarks', activity: 'Activity', goals: 'Goals', sprints: 'Sprints', history: 'History', search: 'Search'};
type View = keyof typeof VIEW_TITLES;
// #queue, #bookmarks, #activity, #goals, #sprints?plan=…, #history, #search?q=…
const readView = (): View => {
  const hash = location.hash.slice(1).split('?')[0];
  return Object.hasOwn(VIEW_TITLES, hash) ? (hash as View) : 'queue';
};
const readParam = (name: string) => new URLSearchParams(location.hash.split('?')[1] || '').get(name) || '';
const view = ref<View>(readView());
const query = ref(readParam('q'));
const sprintPlan = ref(readParam('plan'));
const onHashChange = () => {
  view.value = readView();
  query.value = readParam('q');
  sprintPlan.value = readParam('plan');
};
/** Keeps the search in the address, for reloading and going back to it (without a history entry per letter). */
function setQuery(text: string) {
  query.value = text;
  history.replaceState(null, '', text ? `#search?q=${encodeURIComponent(text)}` : '#search');
}
/** Keeps the sprint plan that shows in the address, as the search. */
function setSprintPlan(id: string) {
  sprintPlan.value = id;
  history.replaceState(null, '', id ? `#sprints?plan=${encodeURIComponent(id)}` : '#sprints');
}
/** "/" searches, as on GitHub. */
function onKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement;
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey || !account.value) return;
  if (target.closest('input, textarea, select, [contenteditable]')) return;
  event.preventDefault();
  if (view.value === 'search') document.querySelector<HTMLInputElement>('.search-box input')?.focus();
  else location.hash = 'search';
}

const account = computed(() => state.auth && state.auth.account);
// Those to review
const queueCount = computed(() => (state.hub ? state.hub.queue.filter((entry) => !entry.finishedAt).length : 0));
const bookmarkCount = computed(() => (state.hub ? state.hub.bookmarks.length : 0));
const attentionCount = computed(() => (state.hub ? state.hub.queue.filter(needsAttention).length : 0));

/** Brings statuses up to date when the page is opened or shown again. */
function refreshIfStale() {
  if (state.auth) void request('refresh', {type: 'treehub:refresh', ifOlderThanMs: STALE_MS});
}
const onVisibilityChange = () => {
  if (document.visibilityState === 'visible') refreshIfStale();
};

onMounted(async () => {
  window.addEventListener('hashchange', onHashChange);
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('visibilitychange', onVisibilityChange);
  await init();
  refreshIfStale();
});
onBeforeUnmount(() => {
  window.removeEventListener('hashchange', onHashChange);
  document.removeEventListener('keydown', onKeydown);
  document.removeEventListener('visibilitychange', onVisibilityChange);
});

// Signing in (here or in the sidebar of another tab) shows fresh data
watch(
  () => account.value && account.value.login,
  (login, previous) => {
    if (login && previous !== undefined && login !== previous) refreshIfStale();
  }
);

watch(
  [attentionCount, view],
  ([count]) => (document.title = `${count ? `(${count}) ` : ''}${VIEW_TITLES[view.value]} · TreeHub`),
  {immediate: true}
);
</script>

<template>
  <header class="topbar">
    <a class="brand" href="#queue">
      <img :src="logo" alt="" width="24" height="24" />
      <span>TreeHub</span>
    </a>
    <div class="spacer" />
    <AccountMenu v-if="account" :account="account" />
  </header>

  <div class="layout">
    <nav v-if="account" class="tabs" aria-label="Sections">
      <a href="#queue" :class="{selected: view === 'queue'}" :aria-current="view === 'queue' ? 'page' : undefined">
        <Octicon name="code-review" />
        Review queue
        <span class="count" :class="{attention: attentionCount > 0}" :title="attentionCount ? `${attentionCount} need your attention` : undefined">
          {{ attentionCount || queueCount }}
        </span>
      </a>
      <a href="#bookmarks" :class="{selected: view === 'bookmarks'}" :aria-current="view === 'bookmarks' ? 'page' : undefined">
        <Octicon name="bookmark" />
        Bookmarks
        <span class="count">{{ bookmarkCount }}</span>
      </a>
      <a href="#activity" :class="{selected: view === 'activity'}" :aria-current="view === 'activity' ? 'page' : undefined">
        <Octicon name="git-commit" />
        Activity
      </a>
      <a href="#goals" :class="{selected: view === 'goals'}" :aria-current="view === 'goals' ? 'page' : undefined">
        <Octicon name="check-circle" />
        Goals
      </a>
      <a href="#sprints" :class="{selected: view === 'sprints'}" :aria-current="view === 'sprints' ? 'page' : undefined">
        <Octicon name="calendar" />
        Sprints
      </a>
      <a href="#history" :class="{selected: view === 'history'}" :aria-current="view === 'history' ? 'page' : undefined">
        <Octicon name="history" />
        History
      </a>
      <a href="#search" :class="{selected: view === 'search'}" :aria-current="view === 'search' ? 'page' : undefined" title="Search (/)">
        <Octicon name="search" />
        Search
      </a>
    </nav>
    <main>
      <template v-if="loaded">
        <SignIn v-if="!account" />
        <BookmarksView v-else-if="view === 'bookmarks'" />
        <ActivityView v-else-if="view === 'activity'" />
        <GoalsView v-else-if="view === 'goals'" />
        <SprintsView v-else-if="view === 'sprints'" :plan="sprintPlan" @open="setSprintPlan" />
        <HistoryView v-else-if="view === 'history'" />
        <SearchView v-else-if="view === 'search'" :query="query" @query="setQuery" />
        <QueueView v-else />
      </template>
    </main>
  </div>

  <Toasts />

  <div v-if="problem" class="modal-backdrop" @click.self="problem = null">
    <CredentialProblemCard :problem="problem" dismissible class="modal" @dismiss="problem = null" />
  </div>
</template>
