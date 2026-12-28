// The lists of a plan, live: the document that this browser shares with the others that have them open (see
// lib/lists.ts), through the room of the plan on the backend (server/worker-shim/room.mjs), over a WebSocket. The
// plan is the user's goals or those that another shares with them, or a sprint plan.
// - What the user changes goes to the room at once, which passes it on to the others and keeps it. Until the room
//   says it kept a change, the change waits here, and goes again after a break: the document takes it twice as once.
// - What the others change comes from the room, and all of the document when this browser comes in.
// - Where the others are in the lists (their caret, what they selected, their pointer) comes and goes the same
//   way, but isn't kept.
import {markRaw, ref, shallowRef} from 'vue';
import * as Y from 'yjs';
import {API_URL} from '../config.ts';
import type {Anchor, Held} from '../lib/lists.ts';
import {state} from './store.ts';

/** Where a user is in the lists: what they selected in one of them, and where their pointer is. */
export interface Presence {
  /** The list (how its text is named in the document) that the caret is in, with what is selected there */
  list?: string;
  held?: Held;
  /**
   * The list that the pointer is over, a place in its text that the pointer is near, and how far right and down
   * of that place it is (px): the same text may be elsewhere on the screen of the others
   */
  over?: string;
  at?: Anchor;
  x?: number;
  y?: number;
}

/** Another browser in the room: whose it is, which of the colors it shows in, and what it says it is (its user agent). */
export interface Peer {
  id: number;
  slot: number;
  login: string;
  agent: string;
  presence: Presence;
}

/** The colors of the other browsers: each shows in one that the others in the room don't, by its `slot`. */
export const PEER_COLORS = ['#bf3989', '#1a7f37', '#bc4c00', '#8250df', '#1b7c83', '#9a6700', '#cf222e', '#6639ba'];

export interface Me {
  id: number;
  slot: number;
  login: string;
  agent: string;
  /** Whether the plan is the user's own, and not one shared with them */
  owner: boolean;
}

// As in server/worker-shim/room.mjs
const PROTOCOL = 'treehub';
const CHANGE = 0;
const WHOLE = 1;
const GONE = 4404;
const REFUSED = 4403;
// After reading this many rows, the browser has the room keep the document as one: if that fits in what the room
// takes at once (1 MB)
const MANY_ROWS = 50;
const MOST_BYTES = 900 * 1024;
const PRESENCE_MS = 60;
const RETRY_MS = {first: 1000, most: 30 * 1000};

/** What makes a change of the document that came from the room. */
const ROOM = Symbol('room');

function message(kind: number, number: number, body: Uint8Array): Uint8Array {
  const sent = new Uint8Array(5 + body.byteLength);
  new DataView(sent.buffer).setUint32(1, number);
  sent[0] = kind;
  sent.set(body, 5);
  return sent;
}

/** The changes of a message of the room: each after its length. */
function unpack(data: ArrayBuffer): Uint8Array[] {
  const view = new DataView(data);
  const changes: Uint8Array[] = [];
  for (let at = 0; at + 4 <= data.byteLength; ) {
    const length = view.getUint32(at);
    changes.push(new Uint8Array(data, at + 4, length));
    at += 4 + length;
  }
  return changes;
}

export class Live {
  /** The lists, once the room told all of them; none again while it tells those of another plan */
  readonly doc = shallowRef<Y.Doc>();
  /** Counts the changes of the lists, to follow them by */
  readonly changes = ref(0);
  /** Whether the room is there: before it is, and after a break, what the user changes waits */
  readonly here = ref(false);
  readonly me = ref<Me>();
  readonly peers = ref<Peer[]>([]);
  /** How many changes the room didn't say it kept yet */
  readonly waiting = ref(0);

  private socket?: WebSocket;
  // The document being read, and which it is
  private reading?: Y.Doc;
  private name = '';
  private loaded = false;
  private readonly unkept = new Map<number, Uint8Array>();
  private sent = 0;
  private settled: Array<() => void> = [];
  private presence: Presence = {};
  // What the others were told last
  private told = '{}';
  private telling?: ReturnType<typeof setTimeout>;
  private retry?: ReturnType<typeof setTimeout>;
  private tries = 0;
  private closed = false;

  /**
   * @param path where the room of the plan answers on the backend, like "/api/goals/live"
   * @param on what to do when the room says that something else of the plan changed on the backend (`changed`),
   *   or that the plan is gone, or not shared with the user anymore (`gone`)
   */
  constructor(
    private readonly path: string,
    private readonly on: {changed: () => void; gone: () => void}
  ) {
    this.connect();
  }

  private connect() {
    const session = state.auth && state.auth.session;
    if (this.closed || !session) return;
    // A socket can't send headers: the session goes as a protocol
    const socket = new WebSocket(`${API_URL.replace(/^http/, 'ws')}${this.path}`, [PROTOCOL, session]);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.loaded = false;
    this.told = '{}';
    socket.onmessage = ({data}) => {
      if (socket !== this.socket) return;
      if (typeof data === 'string') this.hear(JSON.parse(data));
      else if (this.reading) this.take(unpack(data));
    };
    socket.onclose = ({code}) => {
      if (socket !== this.socket) return;
      this.socket = undefined;
      this.here.value = false;
      this.peers.value = [];
      if (this.closed) return;
      if (code === GONE || code === REFUSED) return this.on.gone();
      // Later each time, and not all the browsers at the same moment
      const wait = Math.min(RETRY_MS.most, RETRY_MS.first * 2 ** this.tries++) * (0.5 + Math.random() / 2);
      this.retry = setTimeout(() => this.connect(), wait);
    };
  }

  private take(changes: Uint8Array[]) {
    const doc = this.reading!;
    doc.transact(() => {
      for (const change of changes) Y.applyUpdate(doc, change);
    }, ROOM);
  }

  private hear(said: {
    hello?: Me & {doc: string; peers: Array<Omit<Peer, 'presence'>>};
    loaded?: {rows: number; seq: number};
    ack?: number;
    joined?: Omit<Peer, 'presence'>;
    left?: number;
    from?: number;
    presence?: Presence;
    changed?: boolean;
  }) {
    if (said.hello) {
      const {doc, peers, ...me} = said.hello;
      this.me.value = me;
      this.peers.value = peers.map((peer) => ({...peer, presence: {}}));
      // Another plan than before: its lists, from nothing
      if (doc !== this.name) this.start(doc);
    } else if (said.loaded) {
      this.loaded = true;
      this.tries = 0;
      this.doc.value = this.reading;
      this.here.value = true;
      this.again();
      const whole = said.loaded.rows > MANY_ROWS ? Y.encodeStateAsUpdate(this.reading!) : undefined;
      if (whole && whole.byteLength <= MOST_BYTES) this.send(message(WHOLE, said.loaded.seq, whole));
      this.tell();
    } else if (said.ack !== undefined) {
      this.unkept.delete(said.ack);
      this.count();
    } else if (said.joined) {
      this.peers.value = [...this.peers.value.filter(({id}) => id !== said.joined!.id), {...said.joined, presence: {}}];
      // Who comes in doesn't know where the others are
      this.told = '{}';
      this.tell();
    } else if (said.left !== undefined) {
      this.peers.value = this.peers.value.filter(({id}) => id !== said.left);
    } else if (said.from !== undefined) {
      this.peers.value = this.peers.value.map((peer) => (peer.id === said.from ? {...peer, presence: said.presence || {}} : peer));
    } else if (said.changed) {
      this.on.changed();
    }
  }

  private start(name: string) {
    if (this.reading) this.reading.destroy();
    this.name = name;
    this.unkept.clear();
    this.count();
    this.doc.value = undefined;
    const doc = markRaw(new Y.Doc());
    this.reading = doc;
    doc.on('update', (change: Uint8Array, origin: unknown) => {
      this.changes.value++;
      if (origin === ROOM) return;
      this.unkept.set(++this.sent, change);
      this.count();
      if (this.loaded) this.send(message(CHANGE, this.sent, change));
    });
  }

  /** What the room didn't say it kept, again: as one change. */
  private again() {
    if (!this.unkept.size) return;
    const all = Y.mergeUpdates([...this.unkept.values()]);
    this.unkept.clear();
    this.unkept.set(++this.sent, all);
    this.send(message(CHANGE, this.sent, all));
  }

  private send(sent: Uint8Array | string) {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) this.socket.send(sent);
  }

  private count() {
    this.waiting.value = this.unkept.size;
    if (!this.unkept.size) for (const done of this.settled.splice(0)) done();
  }

  /** Once the room kept all that was changed here. */
  kept(): Promise<void> {
    return this.unkept.size ? new Promise((done) => this.settled.push(done)) : Promise.resolve();
  }

  /** Tells the others where the user is now: not at every move. */
  show(presence: Presence) {
    this.presence = {...this.presence, ...presence};
    this.telling ||= setTimeout(() => this.tell(), PRESENCE_MS);
  }

  /** The caret left a list: the user is in none, unless they went to another. */
  leave(list: string) {
    if (this.presence.list === list) this.show({list: undefined, held: undefined});
  }

  private tell() {
    clearTimeout(this.telling);
    this.telling = undefined;
    const telling = JSON.stringify(this.presence);
    // Only if there is someone to tell, and something new
    if (!this.loaded || !this.peers.value.length || telling === this.told) return;
    this.told = telling;
    this.send(telling);
  }

  close() {
    this.closed = true;
    clearTimeout(this.retry);
    clearTimeout(this.telling);
    if (this.socket) this.socket.close();
    if (this.reading) this.reading.destroy();
  }
}
