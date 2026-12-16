<script setup lang="ts">
import {computed, ref} from 'vue';
import {needsAttention, type Status} from '../../lib/status.ts';
import type {QueueEntry} from '../../lib/storage.ts';
import {fullTime, timeAgo} from '../format.ts';
import type {OcticonName} from '../icons.ts';
import {clock} from '../store.ts';
import NoteEditor from './NoteEditor.vue';
import Octicon from './Octicon.vue';
import StatusChip from './StatusChip.vue';

const props = defineProps<{
  entry: QueueEntry;
  statuses: Status[];
  busy?: boolean;
  saveNote: (note: string, was?: string) => Promise<boolean>;
}>();
const emit = defineEmits<{remove: []; seen: []; finish: []; unfinish: []}>();
const editingNote = ref(false);

const state = computed(() => props.entry.state);
const url = computed(() => (state.value && state.value.url) || `https://github.com/${props.entry.repo}/pull/${props.entry.number}`);
const title = computed(() => props.entry.title || `Pull request #${props.entry.number}`);
const attention = computed(() => needsAttention(props.entry));
// Nothing asks for attention anymore on a finished one
const chips = computed<Status[]>(() =>
  props.entry.finishedAt ? props.statuses.map((status) => ({...status, attention: false})) : props.statuses
);

const stateIcon = computed<{icon: OcticonName; label: string; className: string}>(() => {
  const pr = state.value;
  if (!pr) return {icon: 'git-pull-request', label: 'Loading', className: 'pending'};
  if (pr.error) return {icon: 'alert', label: 'Unavailable', className: 'error'};
  switch (pr.state) {
    case 'draft':
      return {icon: 'git-pull-request-draft', label: 'Draft', className: 'draft'};
    case 'merged':
      return {icon: 'git-merge', label: 'Merged', className: 'merged'};
    case 'closed':
      return {icon: 'git-pull-request-closed', label: 'Closed', className: 'closed'};
    default:
      return {icon: 'git-pull-request', label: 'Open', className: 'open'};
  }
});
</script>

<template>
  <li class="pr" :class="{attention, busy}">
    <span class="pr-state" :class="stateIcon.className" :title="stateIcon.label">
      <Octicon :name="stateIcon.icon" />
    </span>
    <div class="pr-main">
      <a class="pr-title" :href="url" target="_blank" rel="noopener">{{ title }}</a>
      <div class="pr-meta">
        <a :href="`https://github.com/${entry.repo}`" target="_blank" rel="noopener">{{ entry.repo }}</a>
        <span>#{{ entry.number }}</span>
        <template v-if="state && state.author">
          <span class="sep">·</span>
          <span>by {{ state.author }}</span>
        </template>
        <template v-if="state && !state.error">
          <span class="sep">·</span>
          <span :title="fullTime(state.updatedAt)">updated {{ timeAgo(state.updatedAt, clock) }}</span>
        </template>
        <span class="sep">·</span>
        <span :title="fullTime(entry.lastSeenAt)">{{ entry.lastSeenAt ? `seen ${timeAgo(entry.lastSeenAt, clock)}` : 'not opened yet' }}</span>
      </div>
      <div v-if="chips.length" class="chips">
        <StatusChip v-for="status in chips" :key="status.key" :status="status" />
      </div>
      <p v-if="state && state.error" class="pr-error">{{ state.error }}</p>
      <NoteEditor v-model:editing="editingNote" :note="entry.note" :busy="busy" :save="saveNote" />
    </div>
    <div class="pr-actions">
      <button
        type="button"
        class="icon-button"
        :class="{selected: editingNote}"
        :title="entry.note ? 'Edit the note' : 'Add a note'"
        :aria-label="entry.note ? 'Edit the note' : 'Add a note'"
        @click="editingNote = !editingNote"
      >
        <Octicon name="note" />
      </button>
      <button
        v-if="entry.finishedAt"
        type="button"
        class="icon-button"
        title="Put back to review"
        aria-label="Put back to review"
        :disabled="busy"
        @click="emit('unfinish')"
      >
        <Octicon name="reply" />
      </button>
      <template v-else>
        <button type="button" class="icon-button" title="Mark as seen" aria-label="Mark as seen" @click="emit('seen')">
          <Octicon name="eye" />
        </button>
        <button
          type="button"
          class="icon-button"
          title="Finish the review"
          aria-label="Finish the review"
          :disabled="busy"
          @click="emit('finish')"
        >
          <Octicon name="check-circle" />
        </button>
      </template>
      <button
        type="button"
        class="icon-button danger"
        title="Remove from the review queue"
        aria-label="Remove from the review queue"
        @click="emit('remove')"
      >
        <Octicon name="x" />
      </button>
    </div>
  </li>
</template>
