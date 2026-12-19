<script setup lang="ts">
import {computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch} from 'vue';
import * as Y from 'yjs';
import {STALE_MS} from '../../config.ts';
import {
  countByPhase,
  dayAt,
  isFresh,
  jiraOf,
  linksOf,
  newPlan,
  phaseAt,
  progressOf,
  signOf,
  spansOf,
  subtasksOf,
  type Counted,
  type Goals,
  type Linked,
  type Plan
} from '../../lib/goals.ts';
import {browserOf} from '../../lib/browsers.ts';
import {lengthOf, withSubtasks} from '../../lib/items.ts';
import {JIRA_ACCESS} from '../../lib/jira.ts';
import {readText, startWith, writeText} from '../../lib/lists.ts';
import {prKey, type PRRef} from '../../lib/status.ts';
import type {Known} from '../chips.ts';
import {fullTime, shortDay, timeAgo} from '../format.ts';
import type {OcticonName} from '../icons.ts';
import {Live} from '../live.ts';
import {busy, clock, request, state} from '../store.ts';
import GoalChart from './GoalChart.vue';
import GoalsForm from './GoalsForm.vue';
import ItemsEditor from './ItemsEditor.vue';
import Octicon from './Octicon.vue';

const DAY_MS = 24 * 60 * 60 * 1000;
const KINDS = [
  {key: 'merged', label: 'Merged pull requests', name: 'merged', icon: 'git-merge', verb: 'Merged'},
  {key: 'reviewed', label: 'Reviewed pull requests', name: 'reviewed', icon: 'code-review', verb: 'Reviewed'}
] as const;
// The colors of the other editors, as in ItemsEditor.vue
const COLORS = ['#bf3989', '#1a7f37', '#bc4c00', '#8250df', '#1b7c83', '#9a6700', '#cf222e', '#6639ba'];
// What the lists link to is read once the user stopped writing for this long
const LINKED_MS = 2000;

// The user's own goals, with whose plans are shared with them
const own = ref<Goals | null>(null);
// Whose plan shows, when it isn't the user's own, and their goals
const of = ref<string>();
const theirs = ref<Goals | null>(null);
const goals = computed(() => (of.value ? theirs.value : own.value));
// Whether this browser may read Apache's Jira: the user allows it here, once
const jiraAllowed = ref(true);
// The plan being written, if any: a new one, or the user's
const draft = ref<Plan | null>(null);
// Who the plan is being shared with, as the user writes them
const sharing = ref<string | null>(null);
// The lists of the plan that shows, with the others who have them open
const live = shallowRef<Live>();

/** A plan from before its lists were a document has phases without a name for theirs: the same in every browser. */
const named = (plan: Plan): Plan => ({...plan, phases: plan.phases.map((phase, index) => ({...phase, id: phase.id || `p${index + 1}`}))});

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
  sharing.value = null;
  if (login) void load();
}

// How many times GitHub and Jira are being asked now about what the lists link to, and whether they are about to be
const pulls = ref(0);
const scheduled = ref(false);

/** Reads GitHub again, unless it was read more recently than `ifOlderThanMs`. Of the user's own plan: theirs to read. */
async function refresh(ifOlderThanMs?: number) {
  if (of.value) return load();
  // As the pull itself decides (pullGoals in lib/hub.ts): what was read not long ago isn't read again
  const asks = ifOlderThanMs === undefined || !own.value || !isFresh(own.value, ifOlderThanMs);
  if (asks) pulls.value++;
  try {
    const latest = await request<Goals>('refreshGoals', {type: 'treehub:refreshGoals', ifOlderThanMs, linked: linked.value});
    if (latest) own.value = latest;
  } finally {
    if (asks) pulls.value--;
  }
}

const onVisibilityChange = () => {
  if (document.visibilityState === 'visible' && !draft.value) void refresh(STALE_MS);
};

onMounted(async () => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  jiraAllowed.value = await chrome.permissions.contains(JIRA_ACCESS);
  await load();
  await refresh(STALE_MS);
});
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  clearTimeout(asking);
  if (live.value) live.value.close();
});

/** Asks the user, by the browser, to let TreeHub read Apache's Jira. */
async function allowJira() {
  jiraAllowed.value = await chrome.permissions.request(JIRA_ACCESS);
  if (jiraAllowed.value) void refresh();
}

function saved(latest: Goals) {
  const before = plan.value;
  draft.value = null;
  own.value = latest;
  // The list of a phase that is gone has nothing to say anymore
  const doc = live.value && live.value.doc.value;
  const kept = new Set(named(latest.plan!).phases.map(({id}) => id));
  for (const {id} of before && doc ? before.phases : []) {
    if (!kept.has(id)) doc!.getText(id).delete(0, doc!.getText(id).length);
  }
  // Other days or repositories: GitHub has to tell
  void refresh();
}

function deleted() {
  draft.value = null;
  void load();
}

async function share() {
  const guests = [...new Set(sharing.value!.split(/[\s,]+/).map((login) => login.replace(/^@/, '').toLowerCase()).filter(Boolean))];
  const latest = await request<Goals>('shareGoals', {type: 'treehub:shareGoals', guests});
  if (!latest) return;
  own.value = latest;
  sharing.value = null;
}

const plan = computed(() => (goals.value && goals.value.plan ? named(goals.value.plan) : undefined));
const progress = computed(() => (goals.value ? progressOf(goals.value) : undefined));

// ---------- The lists ----------

/** Opens the lists of the plan that shows, and closes those of the one before. */
function open() {
  if (live.value) live.value.close();
  live.value = plan.value
    ? new Live(of.value, {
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

const doc = computed(() => (live.value ? live.value.doc.value : undefined));

/** Whether the lists are read, and the room isn't there: what the user writes waits. */
const isAway = computed(() => !!doc.value && !live.value!.here.value);

/** The rows of the list of each phase, as they are now. */
const lists = computed(() => {
  if (!doc.value || !plan.value) return undefined;
  void live.value!.changes.value;
  return plan.value.phases.map(({id}) => readText(doc.value!.getText(id)));
});

/** What the lists link to: GitHub and Jira are asked about it. */
const linked = computed<Linked | undefined>(() => {
  if (!lists.value) return undefined;
  const all = lists.value.flat();
  return {refs: linksOf(all), jira: jiraOf(all)};
});

// The lists link to something else than GitHub was last asked about: time to ask, for the user's own plan
let asking: ReturnType<typeof setTimeout> | undefined;
watch(
  () => !of.value && linked.value && progress.value && signOf(linked.value) !== progress.value.linked && signOf(linked.value),
  (changed) => {
    clearTimeout(asking);
    scheduled.value = !!changed;
    if (!changed) return;
    asking = setTimeout(() => {
      scheduled.value = false;
      void refresh();
    }, LINKED_MS);
  }
);

/**
 * What GitHub and Jira are being asked about by this browser, or are about to be: the links to it show that. While
 * they are asked, that is all that the lists link to; before, what they weren't asked about yet. As one text, which
 * is the same as long as they are: the lists are drawn again when it changes, not whenever they are written in.
 */
const beingRead = computed(() => {
  if (of.value || !linked.value || !(pulls.value || scheduled.value)) return '';
  const all = [...linked.value.refs.map(prKey), ...(jiraAllowed.value ? linked.value.jira : [])];
  const asked = new Set(pulls.value || !progress.value || !progress.value.linked ? [] : progress.value.linked.split(' '));
  return all.filter((key) => !asked.has(key)).join(' ');
});
const reading = computed(() => new Set(beingRead.value ? beingRead.value.split(' ') : []));

/**
 * Starts the document with the lists of a plan from before they were one, then takes them out of the plan. Every
 * browser makes the same of them: two that do it at once write them once.
 */
let starting = false;
watch([doc, own], async () => {
  const before = !of.value && own.value && own.value.plan;
  if (!before || !doc.value || starting || !before.phases.some(({id, text}) => !id || text !== undefined)) return;
  starting = true;
  const {phases} = named(before);
  Y.applyUpdate(doc.value, startWith(phases.map(({id, text}) => ({id, text: text || ''}))));
  await live.value!.kept();
  const latest = await request<Goals>('saveGoals', {
    type: 'treehub:saveGoals',
    plan: {...before, phases: phases.map(({id, title, end}) => ({id, title, end}))},
    version: own.value!.version
  });
  starting = false;
  // Refused: another browser changed the plan meanwhile, maybe to the same
  if (latest) own.value = latest;
  else void load();
});

const others = computed(() => (live.value ? live.value.peers.value : []));
const me = computed(() => state.auth && state.auth.account.login);

/**
 * Puts the subtasks of the issues that the lists link to under their items (see withSubtasks). One of the browsers
 * that have the lists open does: the one that came first.
 */
watch([lists, () => goals.value && goals.value.issues, others], () => {
  const mine = live.value && live.value.me.value;
  if (!lists.value || !mine || !live.value!.here.value || others.value.some(({id}) => id < mine.id)) return;
  const open = (key: string) => subtasksOf(jira.value, key).map((issue) => ({key: issue.key, open: issue.category !== 'done'}));
  doc.value!.transact(() => {
    lists.value!.forEach((rows, index) => {
      const next = withSubtasks(rows, open);
      if (next) writeText(doc.value!.getText(plan.value!.phases[index].id), next);
    });
  });
});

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

const links = computed(() => new Map((progress.value ? progress.value.links : []).map((link) => [prKey(link), link])));
const jiraKeys = computed(() => (linked.value ? linked.value.jira : []));
const jira = computed(() => new Map((goals.value ? goals.value.issues : []).map((issue) => [issue.key, issue])));
const known = computed<Known>(() => ({links: links.value, issues: jira.value, reading: reading.value}));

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
          <span v-if="others.length" class="goal-here" role="group" aria-label="Also here">
            <!-- Each with the browser they are in, as it says itself: one user may be here in several -->
            <span v-for="peer in others" :key="peer.id" class="chip" :style="{'--peer': COLORS[peer.slot % COLORS.length]}" :title="peer.agent || undefined">
              <i /> {{ peer.login === me ? 'You, elsewhere' : peer.login }}
              <span v-if="browserOf(peer.agent)" class="goal-in">· {{ browserOf(peer.agent) }}</span>
            </span>
          </span>
          <button type="button" class="btn" :disabled="busy.refreshGoals || busy.goals" @click="refresh()">
            <Octicon name="sync" :class="{spin: busy.refreshGoals}" />
            {{ busy.refreshGoals ? 'Refreshing…' : 'Refresh' }}
          </button>
          <template v-if="!of">
            <button type="button" class="btn" :aria-expanded="sharing !== null" @click="sharing = sharing === null ? goals.sharedWith.join(' ') : null">
              <Octicon name="person" /> Share{{ goals.sharedWith.length ? ` (${goals.sharedWith.length})` : '' }}
            </button>
            <button type="button" class="btn" @click="draft = plan"><Octicon name="pencil" /> Edit</button>
          </template>
        </div>
      </div>

      <form v-if="sharing !== null" class="goal-share" @submit.prevent="share">
        <label class="goal-field">
          <span>Share with</span>
          <input v-model="sharing" type="text" spellcheck="false" placeholder="octocat hubot" />
          <small class="muted">
            Their names on GitHub, between spaces. In their TreeHub, they see this plan with your numbers, and write its
            lists with you. They can't change the plan itself, nor share it.
          </small>
        </label>
        <div class="goal-form-actions">
          <button type="submit" class="btn btn-primary" :disabled="busy.shareGoals">Save</button>
          <button type="button" class="btn" @click="sharing = null">Cancel</button>
        </div>
      </form>

      <div v-if="isAway" class="flash">
        <Octicon name="alert" />
        <span>Not connected to TreeHub. What you write in the lists stays here, and is saved once it is back.</span>
      </div>

      <div v-if="!of && !jiraAllowed && jiraKeys.length" class="flash">
        <Octicon name="lock" />
        <span>
          Your lists link to {{ plural(jiraKeys.length, 'issue') }} in Apache's Jira. To show their titles and statuses here, with their
          subtasks, allow TreeHub to read issues.apache.org.
        </span>
        <button type="button" class="btn btn-sm" @click="allowJira">Allow</button>
      </div>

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
