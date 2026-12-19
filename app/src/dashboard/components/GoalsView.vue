<script setup lang="ts">
import {computed, onBeforeUnmount, onMounted, ref} from 'vue';
import {STALE_MS} from '../../config.ts';
import {
  countByPhase,
  dayAt,
  jiraOf,
  newPlan,
  NO_GOALS,
  phaseAt,
  progressOf,
  readItems,
  spansOf,
  tickItem,
  type Counted,
  type Goals,
  type JiraIssue,
  type LinkState,
  type Part,
  type Plan
} from '../../lib/goals.ts';
import {JIRA_ACCESS} from '../../lib/jira.ts';
import {prKey, type PRRef} from '../../lib/status.ts';
import {fullTime, shortDay, timeAgo} from '../format.ts';
import type {OcticonName} from '../icons.ts';
import {busy, clock, request} from '../store.ts';
import GoalChart from './GoalChart.vue';
import GoalsForm from './GoalsForm.vue';
import Octicon from './Octicon.vue';

const DAY_MS = 24 * 60 * 60 * 1000;
const KINDS = [
  {key: 'merged', label: 'Merged pull requests', name: 'merged', icon: 'git-merge', verb: 'Merged'},
  {key: 'reviewed', label: 'Reviewed pull requests', name: 'reviewed', icon: 'code-review', verb: 'Reviewed'}
] as const;
interface Chip {
  label: string;
  tone: string;
  icon: OcticonName;
}
// How a linked pull request shows, as on GitHub
const PULL_STATES: Record<LinkState['state'], Chip> = {
  open: {label: 'Open', tone: 'tone-success', icon: 'git-pull-request'},
  draft: {label: 'Draft', tone: '', icon: 'git-pull-request-draft'},
  merged: {label: 'Merged', tone: 'tone-done', icon: 'git-merge'},
  closed: {label: 'Closed', tone: 'tone-danger', icon: 'git-pull-request-closed'}
};
// ... and an issue, which is open or closed
const ISSUE_STATES: Partial<typeof PULL_STATES> = {
  open: {label: 'Open', tone: 'tone-success', icon: 'issue-opened'},
  closed: {label: 'Closed', tone: 'tone-done', icon: 'check-circle'}
};
// ... and an issue in Apache's Jira, by what Jira takes its status for: to do, under way or done
const JIRA_STATES: Record<string, Omit<Chip, 'label'>> = {
  new: {tone: 'tone-success', icon: 'issue-opened'},
  indeterminate: {tone: 'tone-accent', icon: 'dot-fill'},
  done: {tone: 'tone-done', icon: 'check-circle'}
};

const goals = ref<Goals | null>(null);
// Whether this browser may read Apache's Jira: the user allows it here, once
const jiraAllowed = ref(true);
// The plan being written, if any: a new one, or the user's
const draft = ref<Plan | null>(null);
// Ticks that aren't saved yet, and whether they are being saved
let unsaved = false;
let saving = false;

/** Shows what the server has, except the plan while the user's ticks are on their way there. */
function show(latest: Goals) {
  const ticking = (unsaved || saving) && goals.value;
  goals.value = ticking ? {...latest, plan: ticking.plan, version: ticking.version} : latest;
}

async function load() {
  const latest = await request<Goals>('goals', {type: 'treehub:getGoals'});
  if (latest) goals.value = latest;
}

/** Reads GitHub again, unless it was read more recently than `ifOlderThanMs`. */
async function refresh(ifOlderThanMs?: number) {
  const latest = await request<Goals>('refreshGoals', {type: 'treehub:refreshGoals', ifOlderThanMs});
  if (latest) show(latest);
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
onBeforeUnmount(() => document.removeEventListener('visibilitychange', onVisibilityChange));

/** Asks the user, by the browser, to let TreeHub read Apache's Jira. */
async function allowJira() {
  jiraAllowed.value = await chrome.permissions.request(JIRA_ACCESS);
  if (jiraAllowed.value) void refresh();
}

function saved(latest: Goals) {
  draft.value = null;
  goals.value = latest;
  // Other days, repositories or links: GitHub has to tell
  void refresh();
}

function deleted() {
  draft.value = null;
  goals.value = NO_GOALS;
}

/** Ticks an item at once, and saves the plan with all the ticks made until then. */
function tick(phase: number, line: number, done: boolean) {
  const {plan} = goals.value!;
  const phases = plan!.phases.map((each, index) => (index === phase ? {...each, text: tickItem(each.text, line, done)} : each));
  goals.value = {...goals.value!, plan: {...plan!, phases}};
  unsaved = true;
  if (!saving) void saveTicks();
}

async function saveTicks() {
  saving = true;
  while (unsaved) {
    unsaved = false;
    const {plan, version} = goals.value!;
    const latest = await request<Goals>('saveGoals', {type: 'treehub:saveGoals', plan: plan!, version});
    if (!latest) {
      // Refused, e.g. changed in another browser meanwhile: as it is there
      unsaved = false;
      saving = false;
      await load();
      return;
    }
    // The plan there is the one sent; what GitHub said is at least as recent here
    goals.value = {...goals.value!, version: latest.version};
  }
  saving = false;
}

const plan = computed(() => (goals.value && goals.value.plan) || undefined);
const spans = computed(() => (plan.value ? spansOf(plan.value) : []));
const progress = computed(() => (goals.value ? progressOf(goals.value) : undefined));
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
const jiraKeys = computed(() => (plan.value ? jiraOf(plan.value) : []));
const jira = computed(() => new Map((goals.value ? goals.value.issues : []).map((issue) => [issue.key, issue])));

/** How an issue in Apache's Jira shows: by its status, with how it was resolved when not by fixing it. */
const jiraChip = ({status, category, resolution}: JiraIssue): Chip => ({
  label: resolution && resolution !== 'Fixed' ? `${status}: ${resolution}` : status,
  ...(JIRA_STATES[category] || {tone: '', icon: 'dot-fill'})
});

/** What GitHub or Jira says of what a link is to: its state, and its title for a link without a text of its own. */
function told(part: Part): {title?: string; state?: Chip} {
  const link = part.ref && links.value.get(prKey(part.ref));
  if (link) {
    const state = (link.issue && ISSUE_STATES[link.state]) || PULL_STATES[link.state];
    return {state, title: part.text === `${link.repo}#${link.number}` ? link.title : undefined};
  }
  const issue = part.jira && jira.value.get(part.jira);
  return issue ? {state: jiraChip(issue), title: part.text === issue.key ? issue.title : undefined} : {};
}

/** The phases, each with its counts and its list, whose links come with what GitHub or Jira says of them. */
const phases = computed(() =>
  spans.value.map((span, index) => {
    const items = readItems(plan.value!.phases[index].text).map((item) => ({
      ...item,
      parts: item.parts.map((part) => ({...part, ...told(part)}))
    }));
    const todo = items.filter((item) => item.done !== undefined);
    // How far the phase is with each goal, as far as GitHub told, and with its list
    const meters: Array<{label: string; count?: number; of: number}> = tiles.value
      .filter((tile) => tile.goal)
      .map((tile) => ({label: tile.verb, count: progress.value && tile.byPhase[index], of: tile.goal}));
    if (todo.length) meters.push({label: 'Done', count: todo.filter((item) => item.done).length, of: todo.length});
    return {
      ...span,
      items,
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
  <section v-if="goals" class="page">
    <template v-if="draft">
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
            {{ when }}. Counting pull requests {{ where }}.
            <template v-if="goals.checkedAt && progress">
              Updated
              <time :datetime="goals.checkedAt" :title="fullTime(goals.checkedAt)">{{ timeAgo(goals.checkedAt, clock) }}</time>.
            </template>
          </p>
        </div>
        <div class="history-settings">
          <button type="button" class="btn" :disabled="busy.refreshGoals" @click="refresh()">
            <Octicon name="sync" :class="{spin: busy.refreshGoals}" />
            {{ busy.refreshGoals ? 'Refreshing…' : 'Refresh' }}
          </button>
          <button type="button" class="btn" @click="draft = plan"><Octicon name="pencil" /> Edit</button>
        </div>
      </div>

      <div v-if="!jiraAllowed && jiraKeys.length" class="flash">
        <Octicon name="lock" />
        <span>
          Your plan links to {{ plural(jiraKeys.length, 'issue') }} in Apache's Jira. To show their titles and statuses here, allow TreeHub
          to read issues.apache.org.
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

      <article v-for="(phase, index) in phases" :key="phase.from" class="goal-phase" :class="phase.state">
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
        <ul v-if="phase.items.length" class="goal-items">
          <li v-for="item in phase.items" :key="item.line" :class="{done: item.done, remark: item.done === undefined}" :style="{marginLeft: `${item.depth * 24}px`}">
            <input
              v-if="item.done !== undefined"
              type="checkbox"
              :checked="item.done"
              :aria-label="item.parts.map((part) => part.text).join('')"
              @change="tick(index, item.line, !item.done)"
            />
            <span>
              <template v-for="(part, at) in item.parts" :key="at">
                <template v-if="part.url">
                  <a :href="part.url" target="_blank" rel="noopener">{{ part.text }}</a>
                  <template v-if="part.state">
                    <span v-if="part.title" class="muted">{{ ` ${part.title}` }}</span>
                    <span class="chip" :class="part.state.tone">
                      <Octicon :name="part.state.icon" :size="12" />
                      {{ part.state.label }}
                    </span>
                  </template>
                </template>
                <template v-else>{{ part.text }}</template>
              </template>
            </span>
          </li>
        </ul>
      </article>
    </template>

    <div v-else class="blankslate">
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
