<script setup lang="ts">
// Who else has the lists of a plan open now: each in the color that their caret and pointer show in.
import {computed} from 'vue';
import {browserOf} from '../../lib/browsers.ts';
import {PEER_COLORS, type Peer} from '../live.ts';
import {state} from '../store.ts';

defineProps<{peers: Peer[]}>();

const me = computed(() => state.auth && state.auth.account.login);
</script>

<template>
  <span v-if="peers.length" class="goal-here" role="group" aria-label="Also here">
    <!-- Each with the browser they are in, as it says itself: one user may be here in several -->
    <span v-for="peer in peers" :key="peer.id" class="chip" :style="{'--peer': PEER_COLORS[peer.slot % PEER_COLORS.length]}" :title="peer.agent || undefined">
      <i /> {{ peer.login === me ? 'You, elsewhere' : peer.login }}
      <span v-if="browserOf(peer.agent)" class="goal-in">· {{ browserOf(peer.agent) }}</span>
    </span>
  </span>
</template>
