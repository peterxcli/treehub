<script setup lang="ts">
// Sprint plans: what to get done over some sprints, each plan written as one list whose headings are the sprints
// (lib/sprints.ts). The list is live, as those of the goals are; its owner's browser reads on GitHub and in Jira what
// it links to, and the backend keeps that for all who have the plan.
import {computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch} from 'vue';
import {STALE_MS} from '../../config.ts';
import {dayOf} from '../../lib/goals.ts';
import {MAX_SPRINT_PLANS, MAX_SPRINT_TITLE, countOf, isFreshSprint, sectionsOf, type Section, type SprintPlan, type SprintPlanInfo} from '../../lib/sprints.ts';
import {fullTime, shortDay, timeAgo} from '../format.ts';
import {useLinked} from '../linked.ts';
import {Live} from '../live.ts';
import {busy, clock, request, state} from '../store.ts';
import ItemsEditor from './ItemsEditor.vue';
import JiraAccess from './JiraAccess.vue';
import Octicon from './Octicon.vue';
import PeersHere from './PeersHere.vue';
import ShareForm from './ShareForm.vue';

// How the list of a plan is named in its document
const LIST = 'plan';

const props = defineProps<{
  /** Which plan the address says to show; none for the first there is */
  plan: string;
}>();
const emit = defineEmits<{open: [id: string]}>();

// The user's plans, and those shared with them
const plans = ref<SprintPlanInfo[] | null>(null);
// The plan that shows, once it is read
const plan = ref<SprintPlan | null>(null);
// Its list, with the others who have it open
const live = shallowRef<Live>();
// The name being written: of a new plan, or of the one that shows (`id`)
const naming = ref<{id?: string; title: string} | null>(null);
const sharing = ref(false);
const editor = useTemplateRef('editor');
// The name is written right away
const vFocus = {mounted: (input: HTMLInputElement) => input.focus()};

const me = computed(() => (state.auth ? state.auth.account.login.toLowerCase() : ''));
const isMine = (owner: string) => owner.toLowerCase() === me.value;
const mine = computed(() => !!plan.value && isMine(plan.value.owner));
const own = computed(() => (plans.value || []).filter(({owner}) => isMine(owner)));

const {doc, isAway, others, lists, linked, during, closed, allow, known} = useLinked({
  live: () => live.value,
  names: () => [LIST],
  issues: () => (plan.value ? plan.value.issues : []),
  read: () => (plan.value ? plan.value.progress : undefined),
  mine: () => mine.value,
  refresh: () => refresh()
});

/** The plans there are. One that isn't among them can't show: the first does instead. */
async function list() {
  const all = await request<SprintPlanInfo[]>('sprints', {type: 'treehub:listSprints'});
  if (!all) return;
  plans.value = all;
  if (!all.some(({id}) => id === props.plan)) emit('open', all.length ? all[0].id : '');
}

/** The plan that shows, as the backend has it now. */
async function load() {
  const id = props.plan;
  const latest = await request<SprintPlan>('sprint', {type: 'treehub:getSprint', id});
  if (id !== props.plan) return;
  // Deleted, or not shared with the user anymore
  if (!latest) return list();
  plan.value = latest;
  // Renamed elsewhere: its place among the plans says so too
  if (plans.value) plans.value = plans.value.map((each) => (each.id === id ? {...each, title: latest.title} : each));
}

/**
 * Reads GitHub and Jira again for what the list links to, unless they were read more recently than `ifOlderThanMs`.
 * Of the user's own plan, once its list is here: that of another is theirs to read.
 */
async function refresh(ifOlderThanMs?: number) {
  const id = props.plan;
  if (!plan.value || !mine.value || !linked.value) return load();
  const told = linked.value;
  const pull = async () => {
    const latest = await request<SprintPlan>('refreshSprint', {type: 'treehub:refreshSprint', id, ifOlderThanMs, linked: told});
    if (latest && id === props.plan) plan.value = latest;
  };
  // As the pull itself decides (pullSprint in lib/hub.ts)
  return ifOlderThanMs === undefined || !isFreshSprint(plan.value, ifOlderThanMs) ? during(pull) : pull();
}

/** Shows the plan that the address says, with its list. */
function show() {
  if (live.value) live.value.close();
  live.value = undefined;
  plan.value = null;
  naming.value = null;
  sharing.value = false;
  if (!props.plan) return;
  live.value = new Live(`/api/sprints/${props.plan}/live`, {
    changed: () => void load(),
    // Deleted, or not shared with the user anymore: another plan shows
    gone: () => void list()
  });
  void load();
}
watch(() => props.plan, show, {immediate: true});

// The list of the user's plan is here: time to read what it links to
watch(
  () => mine.value && !!linked.value,
  (ready) => {
    if (ready) void refresh(STALE_MS);
  }
);

const onVisibilityChange = () => {
  if (document.visibilityState === 'visible' && plan.value) void refresh(STALE_MS);
};
onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  void list();
});
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  if (live.value) live.value.close();
});

// ---------- The plans ----------

/** Makes the plan that is being named, or gives the one that shows its new name. */
async function name() {
  const {id, title} = naming.value!;
  const latest = id
    ? await request<SprintPlan>('nameSprint', {type: 'treehub:renameSprint', id, title: title.trim()})
    : await request<SprintPlan>('nameSprint', {type: 'treehub:createSprint', title: title.trim()});
  if (!latest) return;
  naming.value = null;
  await list();
  if (id === props.plan) plan.value = latest;
  else emit('open', latest.id);
}

async function share(guests: string[]) {
  const latest = await request<SprintPlan>('shareSprint', {type: 'treehub:shareSprint', id: props.plan, guests});
  if (!latest) return;
  plan.value = latest;
  sharing.value = false;
}

async function remove() {
  const {id, title} = plan.value!;
  if (!window.confirm(`Delete "${title}"?\n\nThe plan and its list are deleted from the TreeHub server, also for those you share it with.`)) return;
  // Nothing comes back when it worked, and undefined when it didn't
  if ((await request('deleteSprint', {type: 'treehub:deleteSprint', id})) !== undefined) await list();
}

// ---------- The sprints ----------

const rows = computed(() => (lists.value ? lists.value[0] : undefined));
const today = computed(() => dayOf(clock.value));
const count = computed(() => (rows.value ? countOf(rows.value) : undefined));
const day = (value: string) => shortDay(value, clock.value);
const plural = (number: number, word: string) => `${number} ${word}${number === 1 ? '' : 's'}`;
const percent = (share: number) => `${Math.round(share * 1000) / 10}%`;

/** Where a sprint is in time, in words. */
function timing({state: where, left}: Section): string {
  if (where === 'past') return 'Over';
  if (where === 'now') return left === 1 ? 'Now · last day' : `Now · ${left} days left`;
  return left === 1 ? 'Starts tomorrow' : `In ${left} days`;
}

/** The sprints of the plan: its largest headings, and any other that says which days it goes over. */
const sprints = computed(() => {
  const sections = rows.value ? sectionsOf(rows.value, today.value) : [];
  const largest = Math.min(...sections.map(({level}) => level));
  return sections
    .filter(({level, days}) => level === largest || days)
    .map((section) => ({
      ...section,
      name: (section.days ? section.days.rest : '') || section.title || 'A sprint',
      when: section.days ? `${day(section.days.first)} – ${day(section.days.last)}` : '',
      timing: section.state ? timing(section) : ''
    }));
});
</script>

<template>
  <section v-if="plans" class="page">
    <nav v-if="plans.length" class="goal-plans" aria-label="Sprint plans">
      <button
        v-for="each in plans"
        :key="each.id"
        type="button"
        class="btn btn-sm"
        :aria-current="each.id === props.plan ? 'page' : undefined"
        :title="isMine(each.owner) ? undefined : `The plan of ${each.owner}, who shares it with you`"
        @click="emit('open', each.id)"
      >
        <Octicon v-if="!isMine(each.owner)" name="person" :size="12" /> {{ each.title }}
      </button>
      <button v-if="own.length < MAX_SPRINT_PLANS" type="button" class="btn btn-sm" :aria-expanded="!!naming && !naming.id" @click="naming = {title: ''}">
        <Octicon name="plus" :size="12" /> New plan
      </button>
    </nav>

    <form v-if="naming" class="goal-share" @submit.prevent="name">
      <label class="goal-field">
        <span>{{ naming.id ? 'Name' : 'Name of the new plan' }}</span>
        <input v-model="naming.title" v-focus type="text" required :maxlength="MAX_SPRINT_TITLE" placeholder="Snapshots, first quarter" />
      </label>
      <div class="goal-form-actions">
        <button type="submit" class="btn btn-primary" :disabled="busy.nameSprint || !naming.title.trim()">{{ naming.id ? 'Save' : 'Create' }}</button>
        <button type="button" class="btn" @click="naming = null">Cancel</button>
      </div>
    </form>

    <div v-if="!plans.length && !naming" class="blankslate">
      <Octicon name="calendar" :size="32" />
      <h2>No sprint plans yet</h2>
      <p>
        Write what to get done over the next sprints as one list: a heading for each sprint, with its days, and the items
        under it. Paste a plan you have, or start a new one. TreeHub shows how far each sprint is, and the status of each
        issue and pull request the plan links to.
      </p>
      <button type="button" class="btn btn-primary" @click="naming = {title: ''}">New plan</button>
    </div>

    <p v-else-if="props.plan && !plan" class="muted">Reading the plan…</p>

    <template v-else-if="plan">
      <div class="page-head">
        <div>
          <h1>{{ plan.title }}</h1>
          <p class="muted">
            <template v-if="!mine">The plan of {{ plan.owner }}, who shares it with you. </template>
            <template v-if="count && count.total">{{ count.done }} of {{ plural(count.total, 'item') }} done. </template>
            <template v-if="plan.checkedAt">
              Updated
              <time :datetime="plan.checkedAt" :title="fullTime(plan.checkedAt)">{{ timeAgo(plan.checkedAt, clock) }}</time>.
            </template>
          </p>
        </div>
        <div class="history-settings">
          <PeersHere :peers="others" />
          <button type="button" class="btn" :disabled="busy.refreshSprint || busy.sprint" @click="refresh()">
            <Octicon name="sync" :class="{spin: busy.refreshSprint}" />
            {{ busy.refreshSprint ? 'Refreshing…' : 'Refresh' }}
          </button>
          <template v-if="mine">
            <button type="button" class="btn" :aria-expanded="sharing" @click="sharing = !sharing">
              <Octicon name="person" /> Share{{ plan.sharedWith.length ? ` (${plan.sharedWith.length})` : '' }}
            </button>
            <button type="button" class="btn" :aria-expanded="!!naming && !!naming.id" @click="naming = {id: plan.id, title: plan.title}">
              <Octicon name="pencil" /> Rename
            </button>
            <button type="button" class="btn goal-delete" :disabled="busy.deleteSprint" @click="remove"><Octicon name="trash" /> Delete</button>
          </template>
        </div>
      </div>

      <ShareForm v-if="sharing" :guests="plan.sharedWith" :saving="busy.shareSprint" @save="share" @cancel="sharing = false">
        Their names on GitHub, between spaces. In their TreeHub, they see this plan with what it shows of its issues and
        pull requests, and write it with you. They can't rename it, delete it, nor share it.
      </ShareForm>

      <div v-if="isAway" class="flash">
        <Octicon name="alert" />
        <span>Not connected to TreeHub. What you write in the plan stays here, and is saved once it is back.</span>
      </div>

      <JiraAccess :closed="closed" :busy="busy.refreshSprint" @allow="allow" @retry="refresh()" />

      <div v-if="sprints.length" class="sprint-cards">
        <button
          v-for="sprint in sprints"
          :key="sprint.row"
          type="button"
          class="sprint-card"
          :class="sprint.state"
          :title="`Go to ${sprint.title}`"
          @click="editor && editor.reveal(sprint.row)"
        >
          <span class="sprint-card-head">
            <strong>{{ sprint.name }}</strong>
            <span v-if="sprint.timing" class="chip" :class="{'attention tone-accent': sprint.state === 'now'}">{{ sprint.timing }}</span>
          </span>
          <span v-if="sprint.when" class="muted">{{ sprint.when }}</span>
          <template v-if="sprint.total">
            <span class="goal-track" role="meter" :aria-label="`Done in ${sprint.name}`" aria-valuemin="0" :aria-valuemax="sprint.total" :aria-valuenow="sprint.done">
              <span :style="{width: percent(sprint.done / sprint.total)}" />
            </span>
            <span class="sprint-card-count">{{ sprint.done }} of {{ sprint.total }} done</span>
          </template>
          <span v-else class="muted sprint-card-count">Nothing to tick yet</span>
        </button>
      </div>

      <article class="goal-phase sprint-plan">
        <ItemsEditor
          v-if="doc"
          ref="editor"
          :key="plan.id"
          :text="doc.getText(LIST)"
          :list="LIST"
          :label="`The plan ${plan.title}`"
          :known="known"
          :peers="others"
          hint="Paste a plan, or write one: “# ” starts a sprint, “[ ] ” an item"
          @show="live && live.show($event)"
          @leave="live && live.leave(LIST)"
        />
        <p v-else class="muted goal-reading">Reading the plan…</p>
      </article>
    </template>
  </section>
</template>
