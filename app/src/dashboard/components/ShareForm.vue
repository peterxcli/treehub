<script setup lang="ts">
// Who a plan is shared with, as its owner writes them: their names on GitHub. What sharing means is told by the
// view, in the slot.
import {ref} from 'vue';

const props = defineProps<{
  /** Who it is shared with now */
  guests: string[];
  saving?: boolean;
}>();
const emit = defineEmits<{save: [guests: string[]]; cancel: []}>();

const written = ref(props.guests.join(' '));

const save = () => emit('save', [...new Set(written.value.split(/[\s,]+/).map((login) => login.replace(/^@/, '').toLowerCase()).filter(Boolean))]);
</script>

<template>
  <form class="goal-share" @submit.prevent="save">
    <label class="goal-field">
      <span>Share with</span>
      <input v-model="written" type="text" spellcheck="false" placeholder="octocat hubot" />
      <small class="muted"><slot /></small>
    </label>
    <div class="goal-form-actions">
      <button type="submit" class="btn btn-primary" :disabled="saving">Save</button>
      <button type="button" class="btn" @click="emit('cancel')">Cancel</button>
    </div>
  </form>
</template>
