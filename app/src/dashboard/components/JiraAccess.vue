<script setup lang="ts">
// The Jiras that a plan links to and this browser can't read, each with what the user can do about it:
// allow TreeHub to read it, or sign in to it.
import type {ClosedJira} from '../linked.ts';
import Octicon from './Octicon.vue';

defineProps<{closed: ClosedJira[]; busy?: boolean}>();
const emit = defineEmits<{allow: [site: string]; retry: []}>();

const issues = (count: number) => `${count} issue${count === 1 ? '' : 's'}`;
</script>

<template>
  <div v-for="jira in closed" :key="jira.site" class="flash">
    <Octicon name="lock" />
    <template v-if="jira.needs === 'access'">
      <span v-if="jira.site">
        This plan links to {{ issues(jira.count) }} on {{ jira.host }}. To show their titles and statuses here, with their pull requests, allow
        TreeHub to read {{ jira.host }}. It reads them as you, signed in there in this browser, and keeps what it shows on the TreeHub server.
      </span>
      <span v-else>
        This plan links to {{ issues(jira.count) }} in Apache's Jira. To show their titles and statuses here, with their subtasks and pull
        requests, allow TreeHub to read {{ jira.host }}.
      </span>
      <button type="button" class="btn btn-sm" @click="emit('allow', jira.site)">Allow</button>
    </template>
    <template v-else>
      <span>
        This plan links to {{ issues(jira.count) }} on {{ jira.host }}, which TreeHub reads as you. Sign in to it in this browser, then try
        again.
      </span>
      <a class="btn btn-sm" :href="`https://${jira.host}/`" target="_blank" rel="noopener">Sign in</a>
      <button type="button" class="btn btn-sm" :disabled="busy" @click="emit('retry')">Try again</button>
    </template>
  </div>
</template>
