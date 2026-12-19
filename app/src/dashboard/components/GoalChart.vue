<script setup lang="ts">
// How many pull requests count so far, day by day over the plan, against the pace that reaches every phase's goal.
import {computed, onBeforeUnmount, onMounted, ref} from 'vue';
import {dayAt, paceAt, type Counted, type Plan, type Span} from '../../lib/goals.ts';
import {shortDay} from '../format.ts';

const props = defineProps<{
  /** What is counted, as in "6 merged" */
  name: string;
  counted: Counted[];
  plan: Plan;
  spans: Span[];
  /** Of each phase; 0: none */
  goal: number;
  now: number;
}>();

const DAY_MS = 24 * 60 * 60 * 1000;
const HEIGHT = 176;
const PAD = {top: 20, right: 16, bottom: 26, left: 34};
// Of the days under the plot: about how wide a letter is, and the least room between two days
const LETTER_WIDTH = 6;
const LABEL_GAP = 12;
const STEPS = [1, 2, 5, 10, 15, 20, 25, 30, 50, 100, 150, 200, 250, 300, 500, 1000, 2000, 5000];

const root = ref<HTMLElement>();
const width = ref(480);
let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(([entry]) => (width.value = Math.max(240, Math.round(entry.contentRect.width))));
  observer.observe(root.value!);
});
onBeforeUnmount(() => observer && observer.disconnect());

const start = computed(() => props.spans[0].from);
const end = computed(() => props.spans[props.spans.length - 1].to);
const days = computed(() => Math.round((end.value - start.value) / DAY_MS));
const times = computed(() => props.counted.map(({at}) => Date.parse(at)).sort((a, b) => a - b));
const total = computed(() => times.value.length);
const target = computed(() => props.goal * props.spans.length);
// Until when the line goes: now, during the plan
const until = computed(() => Math.min(Math.max(props.now, start.value), end.value));
const begun = computed(() => props.now >= start.value);

/** At most four steps up to a round number: the goals of the phases, if they fit. */
const axis = computed(() => {
  const max = Math.max(target.value, total.value, 1);
  const fits = STEPS.filter((step) => max / step <= 4);
  const step = fits.find((candidate) => max % candidate === 0) || fits[0];
  const top = Math.ceil(max / step) * step;
  return {max: top, ticks: Array.from({length: top / step + 1}, (_, index) => index * step)};
});

const round = (value: number) => Math.round(value * 10) / 10;
const x = (time: number) => round(PAD.left + ((time - start.value) / (end.value - start.value)) * (width.value - PAD.left - PAD.right));
const y = (value: number) => round(PAD.top + (1 - value / axis.value.max) * (HEIGHT - PAD.top - PAD.bottom));

// One more with each pull request
const line = computed(() => {
  if (!begun.value) return '';
  const steps = times.value.map((time, index) => `H${x(time)}V${y(index + 1)}`);
  return `M${x(start.value)},${y(0)}${steps.join('')}H${x(until.value)}`;
});
const area = computed(() => line.value && `${line.value}V${y(0)}Z`);
const pace = computed(() =>
  props.goal ? `M${x(start.value)},${y(0)}${props.spans.map((span, index) => `L${x(span.to)},${y((index + 1) * props.goal)}`).join('')}` : ''
);

/** The last day of the plan, and the first days of the phases that fit side by side before it. */
const dayLabels = computed(() => {
  const label = (at: number, day: string, anchor: 'start' | 'middle' | 'end') => {
    const text = shortDay(day, props.now);
    const left = at - (text.length * LETTER_WIDTH * ['start', 'middle', 'end'].indexOf(anchor)) / 2;
    return {at, day, anchor, text, left, right: left + text.length * LETTER_WIDTH};
  };
  const last = label(x(end.value), props.spans[props.spans.length - 1].last, 'end');
  const fit: Array<typeof last> = [];
  for (const [index, span] of props.spans.entries()) {
    const first = label(x(span.from), span.first, index ? 'middle' : 'start');
    const after = fit.length ? fit[fit.length - 1].right : -Infinity;
    if (first.left - after >= LABEL_GAP && last.left - first.right >= LABEL_GAP) fit.push(first);
  }
  return [...fit, last];
});

// The count sits by the end of the line: left of it where there is room, and under it when the goal's name is close
const value = computed(() => {
  const [at, height] = [x(until.value), y(total.value)];
  const left = at - PAD.left > 28;
  const crowded = !!props.goal && at > width.value - 110 && Math.abs(height - y(target.value)) < 18;
  return {at, height, x: at + (left ? -8 : 8), y: height + (crowded ? 16 : -8), anchor: left ? 'end' : 'start'};
});

// The day under the pointer, or reached with the arrow keys: from 0
const day = ref<number | null>(null);
const today = computed(() => Math.min(days.value - 1, Math.max(0, Math.floor((props.now - start.value) / DAY_MS))));
const hovered = computed(() => {
  if (day.value === null) return null;
  // By the end of that day; today, by now
  const first = start.value + day.value * DAY_MS;
  const past = first <= props.now;
  const time = past && props.now < first + DAY_MS ? props.now : first + DAY_MS;
  return {
    at: x(time),
    left: x(time) < width.value / 2,
    day: shortDay(dayAt(first, props.plan), props.now),
    count: past ? times.value.filter((counted) => counted <= time).length : undefined,
    pace: props.goal ? round(paceAt(props.spans, props.goal, time)) : undefined
  };
});

function onMove(event: PointerEvent) {
  const left = (event.currentTarget as Element).getBoundingClientRect().left + PAD.left;
  const part = (event.clientX - left) / (width.value - PAD.left - PAD.right);
  day.value = Math.min(days.value - 1, Math.max(0, Math.floor(part * days.value)));
}

function onKeydown(event: KeyboardEvent) {
  const move = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
  if (!move) return;
  event.preventDefault();
  day.value = Math.min(days.value - 1, Math.max(0, (day.value ?? today.value) + move));
}

const summary = computed(() => {
  const goal = props.goal ? `, of ${target.value} by ${shortDay(props.spans[props.spans.length - 1].last, props.now)}` : '';
  return `${total.value} ${props.name} so far${goal}. Use the arrow keys to read each day.`;
});
</script>

<template>
  <div ref="root" class="goal-chart">
    <svg
      :width="width"
      :height="HEIGHT"
      role="img"
      tabindex="0"
      :aria-label="summary"
      @pointermove="onMove"
      @pointerleave="day = null"
      @focus="day = today"
      @blur="day = null"
      @keydown="onKeydown"
    >
      <g class="goal-grid">
        <template v-for="tick in axis.ticks" :key="tick">
          <line :x1="PAD.left" :x2="width - PAD.right" :y1="y(tick)" :y2="y(tick)" />
          <text :x="PAD.left - 8" :y="y(tick)" dy="0.32em" text-anchor="end">{{ tick }}</text>
        </template>
        <line v-for="span in spans.slice(1)" :key="span.from" :x1="x(span.from)" :x2="x(span.from)" :y1="PAD.top" :y2="HEIGHT - PAD.bottom" />
        <text v-for="label in dayLabels" :key="label.day" :x="label.at" :y="HEIGHT - 8" :text-anchor="label.anchor">{{ label.text }}</text>
      </g>
      <path v-if="area" class="goal-area" :d="area" />
      <template v-if="pace">
        <path class="goal-pace" :d="pace" />
        <text class="goal-pace-label" :x="width - PAD.right" :y="y(target) - 7" text-anchor="end">Goal {{ target }}</text>
      </template>
      <path v-if="line" class="goal-line" :d="line" />
      <line v-if="hovered" class="goal-crosshair" :x1="hovered.at" :x2="hovered.at" :y1="PAD.top" :y2="HEIGHT - PAD.bottom" />
      <template v-if="line">
        <circle class="goal-dot" :cx="value.at" :cy="value.height" r="5" />
        <text class="goal-value" :x="value.x" :y="value.y" :text-anchor="value.anchor">{{ total }}</text>
      </template>
    </svg>
    <div v-if="hovered" class="goal-tooltip" :style="hovered.left ? {left: `${hovered.at + 10}px`} : {right: `${width - hovered.at + 10}px`}">
      <span class="muted">{{ hovered.day }}</span>
      <strong v-if="hovered.count !== undefined">{{ hovered.count }} {{ name }}</strong>
      <span v-if="hovered.pace !== undefined">Pace {{ hovered.pace }}</span>
    </div>
  </div>
</template>
