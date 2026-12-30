<script setup lang="ts">
// The card of an issue in Jira: see card.ts for what it tells.
import type {Card} from '../card.ts';
import Octicon from './Octicon.vue';

defineProps<{card: Card}>();
</script>

<template>
  <div class="issue-card" role="group" :aria-label="`${card.key}: ${card.title}`">
    <div class="issue-card-head">
      <a :href="card.url" target="_blank" rel="noopener">{{ card.key }}</a>
      <span class="muted">{{ card.host }}</span>
    </div>
    <strong>{{ card.title }}</strong>
    <dl>
      <template v-for="line in card.lines" :key="line.label">
        <dt>{{ line.label }}</dt>
        <dd :class="{muted: line.faint}">
          {{ line.text }}
          <component
            :is="chip.url ? 'a' : 'span'"
            v-for="chip in line.chips"
            :key="chip.url || chip.label"
            class="chip"
            :class="chip.tone"
            :href="chip.url"
            :target="chip.url ? '_blank' : undefined"
            :rel="chip.url ? 'noopener' : undefined"
            :title="chip.url"
          >
            <Octicon :name="chip.icon" :size="12" />
            {{ chip.label }}
          </component>
        </dd>
      </template>
    </dl>
  </div>
</template>
