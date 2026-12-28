<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch} from 'vue';
import {STALE_MS} from '../../config.ts';
import {countByPhase, dayAt, isFresh, newPlan, phaseAt, progressOf, spansOf, type Counted, type Goals, type Plan} from '../../lib/goals.ts';
import {lengthOf} from '../../lib/items.ts';
import {prKey, type PRRef} from '../../lib/status.ts';
import {fullTime, shortDay, timeAgo} from '../format.ts';
import type {OcticonName} from '../icons.ts';
import {useLinked} from '../linked.ts';
import {Live} from '../live.ts';
import {busy, clock, request} from '../store.ts';
import GoalChart from './GoalChart.vue';
import GoalsForm from './GoalsForm.vue';
import ItemsEditor from './ItemsEditor.vue';
import JiraAccess from './JiraAccess.vue';
import Octicon from './Octicon.vue';
import PeersHere from './PeersHere.vue';
import ShareForm from './ShareForm.vue';

const DAY_MS = 24 * 60 * 60 * 1000;
const KINDS = [
  {key: 'merged', label: 'Merged pull requests', name: 'merged', icon: 'git-merge', verb: 'Merged'},
  {key: 'reviewed', label: 'Reviewed pull requests', name: 'reviewed', icon: 'code-review', verb: 'Reviewed'}
] as const;

// The user's own goals, with whose plans are shared with them
const own = ref<Goals | null>(null);
// Whose plan shows, when it isn't the user's own, and their goals
const of = ref<string>();
const theirs = ref<Goals | null>(null);
const goals = computed(() => (of.value ? theirs.value : own.value));
// The plan being written, if any: a new one, or the user's
const draft = ref<Plan | null>(null);
// Whether the user is choosing who to share the plan with
const sharing = ref(false);
// The lists of the plan that shows, with the others who have them open
const live = shallowRef<Live>();

async function load() {
  const latest = await request<Goals>('goals', {type: 'treehub:getGoals'});
  if (latest) own.value = latest;
  if (!of.value) return;
  // Not shared with the user anymore: back to their own
  const shared = latest && latest.others.includes(of.value) && (await request<Goals>('goals', {type: 'treehub:getGoals', of: of.value}));
  if (shared) theirs.value = shared;
  else show();
}

/** Shows the user's own goals, or those of another who shares their plan. */
function show(login?: string) {
  of.value = login;
  theirs.value = null;
  draft.value = null;
  sharing.value = false;
  if (login) void load();
}

const plan = computed(() => (goals.value ? goals.value.plan : undefined));
const progress = computed(() => (goals.value ? progressOf(goals.value) : undefined));

const {doc, isAway, others, lists, linked, during, closed, allow, known} = useLinked({
  live: () => live.value,
  names: () => (plan.value ? plan.value.phases.map(({id}) => id) : []),
  issues: () => (goals.value ? goals.value.issues : []),
  read: () => progress.value,
  mine: () => !of.value,
  refresh: () => refresh()
});

/** Reads GitHub again, unless it was read more recently than `ifOlderThanMs`. Of the user's own plan: theirs to read. */
async function refresh(ifOlderThanMs?: number) {
  if (of.value) return load();
  const pull = async () => {
    const latest = await request<Goals>('refreshGoals', {type: 'treehub:refreshGoals', ifOlderThanMs, linked: linked.value});
    if (latest) own.value = latest;
  };
  // As the pull itself decides (pullGoals in lib/hub.ts): what was read not long ago isn't read again
  const asks = ifOlderThanMs === undefined || !own.value || !isFresh(own.value, ifOlderThanMs);
  return asks ? during(pull) : pull();
}

const onVisibilityChange = () => {
  if (document.visibilityState === 'visible' && !draft.value) void refresh(STALE_MS);
};

onMounted(async () => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  await load();
  await refresh(STALE_MS);
});
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  if (live.value) live.value.close();
});

function saved(latest: Goals) {
  const before = plan.value;
  draft.value = null;
  own.value = latest;
  // The list of a phase that is gone has nothing to say anymore
  const kept = new Set(latest.plan!.phases.map(({id}) => id));
  for (const {id} of before && doc.value ? before.phases : []) {
    if (!kept.has(id)) doc.value!.getText(id).delete(0, doc.value!.getText(id).length);
  }
  // Other days or repositories: GitHub has to tell
  void refresh();
}

function deleted() {
  draft.value = null;
  void load();
}

async function share(guests: string[]) {
  const latest = await request<Goals>('shareGoals', {type: 'treehub:shareGoals', guests});
  if (!latest) return;
  own.value = latest;
  sharing.value = false;
}

// ---------- The lists ----------

/** Opens the lists of the plan that shows, and closes those of the one before. */
function open() {
  if (live.value) live.value.close();
  live.value = plan.value
    ? new Live(`/api/goals/live${of.value ? `?of=${encodeURIComponent(of.value)}` : ''}`, {
        changed: () => void load(),
        // Deleted, maybe for another plan; or not shared with the user anymore
        gone: async () => {
          live.value!.close();
          live.value = undefined;
          await load();
          // Unless another plan shows by now, with its lists
          await nextTick();
          if (!live.value) open();
        }
      })
    : undefined;
}
watch(() => `${of.value || ''} ${!!plan.value}`, open);

const spans = computed(() => (plan.value ? spansOf(plan.value) : []));
const current = computed(() => phaseAt(spans.value, clock.value));
const last = computed(() => spans.value[spans.value.length - 1]);
const totalDays = computed(() => spans.value.reduce((sum, span) => sum + span.days, 0));
const day = (value: string) => shortDay(value, clock.value);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Where the plan is in time. */
const when = computed(() => {
  const [first] = spans.value;
  if (clock.value < first.from) return `Starts on ${day(first.first)}, for ${plural(totalDays.value, 'day')}`;
  if (clock.value >= last.value.to) return `Ended on ${day(last.value.last)}, after ${plural(totalDays.value, 'day')}`;
  return `Day ${Math.floor((clock.value - first.from) / DAY_MS) + 1} of ${totalDays.value}, until ${day(last.value.last)}`;
});

const where = computed(() => {
  const {repos} = plan.value!;
  if (!repos.length) return 'everywhere on GitHub';
  return `in ${repos.length === 1 ? repos[0] : `${repos.slice(0, -1).join(', ')} and ${repos[repos.length - 1]}`}`;
});

/** How much of each phase has passed, from 0 to 1. */
const passed = computed(() => spans.value.map(({from, to}) => Math.min(1, Math.max(0, (clock.value - from) / (to - from)))));

interface Standing {
  tone: 'success' | 'attention';
  icon: OcticonName;
  text: string;
}

/** The two counts: of the phase under way, or of the whole plan before and after it. */
const tiles = computed(() =>
  KINDS.map((kind) => {
    const goal = plan.value![kind.key];
    const counted: Counted[] = progress.value ? progress.value[kind.key] : [];
    const byPhase = countByPhase(counted, spans.value);
    const total = byPhase.reduce((sum, count) => sum + count, 0);
    const span = spans.value[current.value];
    const count = span ? byPhase[current.value] : total;
    const of = goal * (span ? 1 : spans.value.length);
    const over = clock.value >= last.value.to;
    // What the goal asks for by now
    const pace = span ? goal * passed.value[current.value] : over ? of : 0;

    let standing: Standing | undefined;
    let note = '';
    if (goal && progress.value && (span || over)) {
      const behind = Math.floor(pace) - count;
      if (count >= of) standing = {tone: 'success', icon: 'check-circle-fill', text: 'Goal reached'};
      else if (over) standing = {tone: 'attention', icon: 'alert', text: `${of - count} short`};
      else if (behind > 0) standing = {tone: 'attention', icon: 'alert', text: `${behind} behind the pace`};
      else standing = {tone: 'success', icon: 'check', text: 'On pace'};
      if (span && count < of) note = `${of - count} to go in ${plural(Math.ceil((span.to - clock.value) / DAY_MS), 'day')}.`;
    }
    return {
      ...kind,
      goal,
      byPhase,
      total,
      count,
      of,
      standing,
      note,
      period: span ? `in ${span.title}` : 'in all',
      // Of all the plan, when the figure is of one of several phases
      all: span && spans.value.length > 1 ? `${total}${goal ? ` of ${goal * spans.value.length}` : ''} in all.` : '',
      share: of ? Math.min(1, count / of) : 0,
      pace: of && span ? Math.min(1, pace / of) : undefined,
      // The latest first
      list: [...counted].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    };
  })
);

/** The phases, each with its counts. */
const phases = computed(() =>
  spans.value.map((span, index) => {
    // What there is to tick: not a row without text
    const todo = (lists.value ? lists.value[index] : []).filter((row) => row.done !== undefined && lengthOf(row));
    // How far the phase is with each goal, as far as GitHub told, and with its list
    const meters: Array<{label: string; count?: number; of: number}> = tiles.value
      .filter((tile) => tile.goal)
      .map((tile) => ({label: tile.verb, count: progress.value && tile.byPhase[index], of: tile.goal}));
    if (todo.length) meters.push({label: 'Done', count: todo.filter((item) => item.done).length, of: todo.length});
    return {
      ...span,
      id: plan.value!.phases[index].id,
      meters,
      state: index === current.value ? 'now' : clock.value >= span.to ? 'past' : 'later',
      length: index === current.value ? `day ${Math.floor((clock.value - span.from) / DAY_MS) + 1} of ${span.days}` : plural(span.days, 'day')
    };
  })
);

const percent = (share: number) => `${Math.round(share * 1000) / 10}%`;
const pullUrl = ({repo, number}: PRRef) => `https://github.com/${repo}/pull/${number}`;
</script>

<template>
  <section v-if="own" class="page">
    <nav v-if="own.others.length" class="goal-plans" aria-label="Plans">
      <button type="button" class="btn btn-sm" :aria-current="!of ? 'page' : undefined" @click="show()">Yours</button>
      <button v-for="login in own.others" :key="login" type="button" class="btn btn-sm" :aria-current="of === login ? 'page' : undefined" @click="show(login)">
        <Octicon name="person" :size="12" /> {{ login }}
      </button>
    </nav>

    <p v-if="!goals" class="muted">Reading the plan of {{ of }}…</p>

    <template v-else-if="draft">
      <div class="page-head">
        <div>
          <h1>{{ plan ? 'Edit your goals' : 'Set your goals' }}</h1>
          <p class="muted">
            A plan for a stretch of time, in phases: how many pull requests to get merged and to review in each, and what
            to get done by then.
          </p>
        </div>
      </div>
      <GoalsForm :plan="draft" :version="goals.version" @saved="saved" @refused="load" @deleted="deleted" @cancel="draft = null" />
    </template>

    <template v-else-if="plan">
      <div class="page-head">
        <div>
          <h1>{{ plan.title || 'Goals' }}</h1>
          <p class="muted">
            <template v-if="of">The plan of {{ of }}, who shares it with you. </template>{{ when }}. Counting pull requests {{ where }}.
            <template v-if="goals.checkedAt && progress">
              Updated
              <time :datetime="goals.checkedAt" :title="fullTime(goals.checkedAt)">{{ timeAgo(goals.checkedAt, clock) }}</time>.
            </template>
          </p>
        </div>
        <div class="history-settings">
          <PeersHere :peers="others" />
          <button type="button" class="btn" :disabled="busy.refreshGoals || busy.goals" @click="refresh()">
            <Octicon name="sync" :class="{spin: busy.refreshGoals}" />
            {{ busy.refreshGoals ? 'Refreshing…' : 'Refresh' }}
          </button>
          <template v-if="!of">
            <button type="button" class="btn" :aria-expanded="sharing" @click="sharing = !sharing">
              <Octicon name="person" /> Share{{ goals.sharedWith.length ? ` (${goals.sharedWith.length})` : '' }}
            </button>
            <button type="button" class="btn" @click="draft = plan"><Octicon name="pencil" /> Edit</button>
          </template>
        </div>
      </div>

      <ShareForm v-if="sharing" :guests="goals.sharedWith" :saving="busy.shareGoals" @save="share" @cancel="sharing = false">
        Their names on GitHub, between spaces. In their TreeHub, they see this plan with your numbers, and write its
        lists with you. They can't change the plan itself, nor share it.
      </ShareForm>

      <div v-if="isAway" class="flash">
        <Octicon name="alert" />
        <span>Not connected to TreeHub. What you write in the lists stays here, and is saved once it is back.</span>
      </div>

      <JiraAccess :closed="closed" :busy="busy.refreshGoals" @allow="allow" @retry="refresh()" />

      <div class="goal-timeline" aria-hidden="true">
        <div v-for="(phase, index) in phases" :key="phase.from" class="goal-timeline-phase" :class="phase.state" :style="{flexGrow: phase.days}">
          <div class="goal-track"><span :style="{width: percent(passed[index])}" /></div>
          <div class="goal-timeline-label">
            <strong>{{ phase.title }}</strong>
            <span class="muted">{{ day(phase.first) }} – {{ day(phase.last) }}</span>
          </div>
        </div>
      </div>

      <div class="goal-tiles">
        <article v-for="tile in tiles" :key="tile.key" class="goal-tile">
          <header>
            <h2><Octicon :name="tile.icon" /> {{ tile.label }}</h2>
            <span v-if="tile.standing" class="chip attention" :class="`tone-${tile.standing.tone}`">
              <Octicon :name="tile.standing.icon" :size="12" /> {{ tile.standing.text }}
            </span>
          </header>
          <p class="goal-figure">
            <strong>{{ progress ? tile.count : '–' }}</strong>
            <span v-if="tile.of">of {{ tile.of }}</span>
            <span class="muted">{{ tile.period }}</span>
          </p>
          <div
            v-if="tile.of"
            class="goal-track goal-meter"
            role="meter"
            :aria-label="`${tile.label} ${tile.period}`"
            aria-valuemin="0"
            :aria-valuemax="tile.of"
            :aria-valuenow="tile.count"
          >
            <span :style="{width: percent(tile.share)}" />
            <i v-if="tile.pace !== undefined" :style="{left: percent(tile.pace)}" title="The pace by now" />
          </div>
          <p class="muted goal-note">{{ progress ? [tile.note, tile.all].filter(Boolean).join(' ') : busy.refreshGoals ? 'Reading GitHub…' : 'Not read on GitHub yet.' }}</p>
          <GoalChart :name="tile.name" :counted="tile.list" :plan="plan" :spans="spans" :goal="tile.goal" :now="clock" />
          <details v-if="tile.list.length" class="goal-counted">
            <summary>{{ tile.total === 1 ? 'The pull request' : `The ${tile.total} pull requests` }}</summary>
            <ul>
              <li v-for="pr in tile.list" :key="prKey(pr)">
                <a :href="pullUrl(pr)" target="_blank" rel="noopener">{{ pr.title || `${pr.repo}#${pr.number}` }}</a>
                <span class="muted">
                  {{ pr.repo }}#{{ pr.number }} ·
                  <time :datetime="pr.at" :title="fullTime(pr.at)">{{ day(dayAt(Date.parse(pr.at), plan)) }}</time>
                </span>
              </li>
            </ul>
          </details>
        </article>
      </div>

      <article v-for="phase in phases" :key="phase.id" class="goal-phase" :class="phase.state">
        <header>
          <h2>{{ phase.title }}</h2>
          <span class="muted">{{ day(phase.first) }} – {{ day(phase.last) }} · {{ phase.length }}</span>
          <span v-if="phase.state === 'now'" class="chip attention tone-accent">Now</span>
          <span v-else-if="phase.state === 'past'" class="chip">Over</span>
        </header>
        <dl v-if="phase.meters.length" class="goal-meters">
          <template v-for="meter in phase.meters" :key="meter.label">
            <dt>{{ meter.label }}</dt>
            <dd class="goal-track"><span :style="{width: percent(Math.min(1, (meter.count || 0) / meter.of))}" /></dd>
            <dd class="goal-count">{{ meter.count ?? '–' }} of {{ meter.of }}</dd>
          </template>
        </dl>
        <ItemsEditor
          v-if="doc"
          :key="phase.id"
          :text="doc.getText(phase.id)"
          :list="phase.id"
          :label="`What to get done in ${phase.title}`"
          :known="known"
          :peers="others"
          @show="live && live.show($event)"
          @leave="live && live.leave(phase.id)"
        />
        <p v-else class="muted goal-reading">Reading the list…</p>
      </article>
    </template>

    <div v-else-if="!of" class="blankslate">
      <Octicon name="check-circle" :size="32" />
      <h2>No goals yet</h2>
      <p>
        Plan a stretch of time, like your first 90 days: how many pull requests to get merged and to review in each
        phase, and what to get done by then. TreeHub counts them on GitHub, and shows whether you are on pace.
      </p>
      <button type="button" class="btn btn-primary" @click="draft = newPlan(Date.now())">Set your goals</button>
    </div>
  </section>
</template>
