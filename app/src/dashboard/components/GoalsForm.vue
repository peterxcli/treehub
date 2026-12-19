<script setup lang="ts">
// The plan as the user writes it: its days, what counts, and what to get done in each phase.
import {reactive, ref} from 'vue';
import {checkPlan, nextPhase, readRepos, type Goals, type Plan} from '../../lib/goals.ts';
import {busy, request} from '../store.ts';
import Octicon from './Octicon.vue';

const props = defineProps<{
  plan: Plan;
  /** Of the plan the user changes; 0 for a new one */
  version: number;
}>();
const emit = defineEmits<{saved: [goals: Goals]; refused: []; deleted: []; cancel: []}>();

const form = reactive({
  title: props.plan.title,
  start: props.plan.start,
  repos: props.plan.repos.join(' '),
  merged: props.plan.merged,
  reviewed: props.plan.reviewed,
  phases: props.plan.phases.map((phase) => ({...phase}))
});
const problem = ref('');

const written = (): Plan => ({
  title: form.title.trim(),
  start: form.start,
  utcOffset: props.plan.utcOffset,
  repos: readRepos(form.repos),
  // An empty field is no goal
  merged: Number(form.merged),
  reviewed: Number(form.reviewed),
  phases: form.phases.map((phase) => ({title: phase.title.trim(), end: phase.end, text: phase.text.trimEnd()}))
});

async function save() {
  const plan = written();
  problem.value = checkPlan(plan) || '';
  if (problem.value) return;
  const saved = await request<Goals>('saveGoals', {type: 'treehub:saveGoals', plan, version: props.version});
  if (saved) emit('saved', saved);
  else emit('refused');
}

async function remove() {
  if (!window.confirm('Delete your goals?\n\nThe plan and its progress are deleted from the TreeHub server.')) return;
  // Nothing comes back when it worked, and undefined when it didn't
  if ((await request('deleteGoals', {type: 'treehub:deleteGoals'})) !== undefined) emit('deleted');
}
</script>

<template>
  <form class="goal-form" @submit.prevent="save">
    <div class="goal-fields">
      <label class="goal-field wider">
        <span>Name</span>
        <input v-model="form.title" type="text" maxlength="100" placeholder="First 90 days" />
      </label>
      <label class="goal-field">
        <span>First day</span>
        <input v-model="form.start" type="date" required />
      </label>
      <label class="goal-field wide">
        <span>Repositories that count</span>
        <input v-model="form.repos" type="text" placeholder="octo-org/tools octo-org/docs" spellcheck="false" />
        <small class="muted">"owner/name", or "owner" for all its repositories. Leave it empty to count everywhere on GitHub.</small>
      </label>
      <label class="goal-field">
        <span>Merged pull requests</span>
        <input v-model.number="form.merged" type="number" min="0" max="999" step="1" />
        <small class="muted">The goal of each phase. 0 for none.</small>
      </label>
      <label class="goal-field">
        <span>Reviewed pull requests</span>
        <input v-model.number="form.reviewed" type="number" min="0" max="999" step="1" />
        <small class="muted">Of others: the goal of each phase. 0 for none.</small>
      </label>
    </div>

    <fieldset v-for="(phase, index) in form.phases" :key="index" class="goal-phase-form">
      <legend>Phase {{ index + 1 }}</legend>
      <div class="goal-fields">
        <label class="goal-field wide">
          <span>Name</span>
          <input v-model="phase.title" type="text" maxlength="60" :placeholder="`Phase ${index + 1}`" />
        </label>
        <label class="goal-field">
          <span>Last day</span>
          <input v-model="phase.end" type="date" required />
        </label>
        <button v-if="form.phases.length > 1" type="button" class="btn goal-remove" @click="form.phases.splice(index, 1)">
          <Octicon name="trash" /> Remove
        </button>
        <label class="goal-field full">
          <span>What to get done</span>
          <textarea
            v-model="phase.text"
            rows="8"
            spellcheck="false"
            placeholder="- Something to get done&#10;  - A step of it: https://github.com/owner/name/pull/1&#10;A line without &quot;-&quot; is a remark."
          />
          <small v-if="!index" class="muted">
            One line for each thing to get done, starting with "-". Indent a line to put it under the one above. You tick
            them off on the page. A link to a pull request or an issue on GitHub shows its state.
          </small>
        </label>
      </div>
    </fieldset>

    <div v-if="problem" class="flash flash-error" role="alert">
      <Octicon name="alert" />
      <span>{{ problem }}</span>
    </div>

    <div class="goal-form-actions">
      <button type="submit" class="btn btn-primary" :disabled="busy.saveGoals">{{ busy.saveGoals ? 'Saving…' : 'Save' }}</button>
      <button type="button" class="btn" @click="emit('cancel')">Cancel</button>
      <button type="button" class="btn" @click="form.phases.push(nextPhase(written()))"><Octicon name="plus" /> Add a phase</button>
      <span class="spacer" />
      <button v-if="version" type="button" class="btn goal-delete" :disabled="busy.deleteGoals" @click="remove">
        <Octicon name="trash" /> Delete
      </button>
    </div>
  </form>
</template>
