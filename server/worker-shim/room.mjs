// The room of a plan: where the browsers meet that have its document open in the dashboard, over WebSockets. There
// are two kinds of plans: the goals, whose document is their lists, and the sprint plans. Either way it is one
// document that all the browsers write at once (a CRDT, Yjs: see app/src/lib/lists.ts), and the room is what they
// share it through:
// - it passes each change of one browser on to the others, at once, and keeps it in the database (goal_updates or
//   sprint_updates, see migrations/0009_goal_docs.sql), which a browser reads whole when it comes in;
// - it passes on who each of them is (the user, and what their browser says it is) and where they are in the
//   document (their caret, what they selected, their pointer), which it doesn't keep;
// - it tells them when something else of the plan changed on the server, to read it again.
// The room doesn't look into the changes: merging them is up to the browsers, which all end with the same document,
// in whatever order the changes reach them. A Durable Object, one for each document (`doc` of the plan): the Worker
// lets a browser in after the API said whose session it is, and that the plan is theirs or shared with them, and
// tells the room which kind of plan it is (see worker.mjs).
import { DurableObject } from "cloudflare:workers";

// What a browser asks for with its socket, next to its session
export const PROTOCOL = "treehub";
// The changes of this long are kept as one row: that many writes less, when someone types
const KEEP_AFTER_MS = 500;
// ... or sooner, once they are this big together. A row of the database holds 2 MB
const KEEP_BYTES = 512 * 1024;
const MAX_MESSAGE = 1024 * 1024;
const MAX_PRESENCE = 4 * 1024;
// Of what a browser says it is, this much is told to the others
const MAX_AGENT = 256;
// Why a socket is closed: the plan is gone, or not shared with the user anymore; or the browser said something odd
const GONE = 4404;
const REFUSED = 4403;
const ODD = 4400;

// What a browser sends: a change, with a number to acknowledge it by; or all the document as it has it, to keep
// instead of the rows up to one
const CHANGE = 0;
const WHOLE = 1;

// Where each kind of plan is in the database: the table of the changes of its document, and by the name of that
// document, how to tell that the plan is still there, and who it is shared with
const KINDS = {
  goals: {
    updates: "goal_updates",
    plan: "SELECT 1 FROM goals WHERE doc = ?",
    guests: "SELECT guest FROM goal_shares WHERE login = (SELECT login FROM goals WHERE doc = ?)",
  },
  sprints: {
    updates: "sprint_updates",
    plan: "SELECT 1 FROM sprint_plans WHERE doc = ?",
    guests: "SELECT guest FROM sprint_shares WHERE doc = ?",
  },
};

/** Changes as one message, or one row: each after its length (4 bytes). */
function pack(changes) {
  const packed = new Uint8Array(changes.reduce((sum, change) => sum + 4 + change.byteLength, 0));
  const view = new DataView(packed.buffer);
  let at = 0;
  for (const change of changes) {
    view.setUint32(at, change.byteLength);
    packed.set(change, at + 4);
    at += 4 + change.byteLength;
  }
  return packed;
}

export class GoalsRoom extends DurableObject {
  // What is done one after the other: keeping changes, and letting a browser in with all that is kept
  line = Promise.resolve();
  // The changes that aren't kept yet, each with whom to tell once it is
  waiting = [];
  timer = undefined;
  // The last row of the document; unknown until read
  seq = undefined;

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/changed") {
      await this.next(() => this.changed());
      return new Response(null, { status: 204 });
    }

    const { 0: client, 1: socket } = new WebSocketPair();
    const others = this.ctx.getWebSockets().map((each) => each.deserializeAttachment());
    const slots = new Set(others.map(({ slot }) => slot));
    let slot = 0;
    while (slots.has(slot)) slot++;
    const who = {
      // In the order they came in
      id: Math.max(Date.now(), ...others.map(({ id }) => id + 1)),
      // Which of the colors it shows in for the others: one that none of them has
      slot,
      login: url.searchParams.get("login"),
      owner: !!url.searchParams.get("owner"),
      // The plan of this room, the same for all who are in it
      kind: url.searchParams.get("kind"),
      doc: url.searchParams.get("doc"),
      // What its browser says it is: that tells the browsers of one user apart, for the others
      agent: (request.headers.get("User-Agent") || "").slice(0, MAX_AGENT),
    };
    this.ctx.acceptWebSocket(socket);
    socket.serializeAttachment(who);
    void this.next(() => this.welcome(socket, who));
    return new Response(null, { status: 101, webSocket: client, headers: { "Sec-WebSocket-Protocol": PROTOCOL } });
  }

  /** Runs after what was asked before, whether that worked or not. */
  next(run) {
    this.line = this.line.then(run).catch((err) => {
      console.error("room:", err);
      // What the browsers sent and didn't hear of, they send again when they are back
      this.close(1011, "The server failed");
    });
    return this.line;
  }

  /** The plan of this room: its kind and its document, as those who are in it came for. None when it is empty. */
  plan() {
    const [first] = this.ctx.getWebSockets();
    return first && first.deserializeAttachment();
  }

  send(socket, message) {
    try {
      socket.send(typeof message === "string" || message instanceof Uint8Array ? message : JSON.stringify(message));
    } catch {
      // Closed meanwhile
    }
  }

  /** To all the browsers but one. */
  pass(from, message) {
    const sent = typeof message === "string" || message instanceof Uint8Array ? message : JSON.stringify(message);
    for (const socket of this.ctx.getWebSockets()) if (socket !== from) this.send(socket, sent);
  }

  close(code, reason, only = () => true) {
    for (const socket of this.ctx.getWebSockets()) {
      if (!only(socket.deserializeAttachment())) continue;
      try {
        socket.close(code, reason);
      } catch {
        // Closed already
      }
    }
  }

  /** Tells a browser who it is here and who else is, then all the document, and the others that it came. */
  async welcome(socket, who) {
    // With what the others changed until now
    await this.keep();
    const { results } = await this.env.DB.prepare(`SELECT seq, data FROM ${KINDS[who.kind].updates} WHERE doc = ? ORDER BY seq`).bind(who.doc).all();
    const peers = this.ctx.getWebSockets().flatMap((each) => (each === socket ? [] : [each.deserializeAttachment()]));
    this.send(socket, { hello: { ...who, peers: peers.map(({ id, slot, login, agent }) => ({ id, slot, login, agent })) } });
    for (const { data } of results) this.send(socket, new Uint8Array(data));
    this.send(socket, { loaded: { rows: results.length, seq: results.length ? results[results.length - 1].seq : 0 } });
    this.pass(socket, { joined: { id: who.id, slot: who.slot, login: who.login, agent: who.agent } });
  }

  async webSocketMessage(socket, message) {
    const who = socket.deserializeAttachment();
    if (typeof message === "string") {
      // Where the user is in the document: for the others, as it is
      if (message.length > MAX_PRESENCE) return socket.close(ODD, "Too long");
      let presence;
      try {
        presence = JSON.parse(message);
      } catch {
        return socket.close(ODD, "Unknown message");
      }
      return this.pass(socket, { from: who.id, presence });
    }
    if (message.byteLength < 5 || message.byteLength > MAX_MESSAGE) return socket.close(ODD, "Too long");
    const view = new DataView(message);
    const [kind, number] = [view.getUint8(0), view.getUint32(1)];
    const body = new Uint8Array(message, 5);
    if (kind === WHOLE) return void this.next(() => this.keepWhole(number, body));
    if (kind !== CHANGE) return socket.close(ODD, "Unknown message");

    this.pass(socket, pack([body]));
    this.waiting.push({ socket, number, body, kind: who.kind, doc: who.doc });
    if (this.waiting.reduce((sum, each) => sum + each.body.byteLength, 0) > KEEP_BYTES) return void this.next(() => this.keep());
    this.timer ||= setTimeout(() => void this.next(() => this.keep()), KEEP_AFTER_MS);
  }

  /** Keeps the changes that wait, as one row, and tells those who made them. */
  async keep() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const kept = this.waiting;
    if (!kept.length) return;
    this.waiting = [];
    const [{ kind, doc }] = kept;
    const { updates } = KINDS[kind];
    if (this.seq === undefined) {
      const last = await this.env.DB.prepare(`SELECT MAX(seq) AS seq FROM ${updates} WHERE doc = ?`).bind(doc).first();
      this.seq = last.seq || 0;
    }
    try {
      await this.env.DB.prepare(`INSERT INTO ${updates} (doc, seq, data) VALUES (?, ?, ?)`)
        .bind(doc, this.seq + 1, pack(kept.map(({ body }) => body)))
        .run();
    } catch (err) {
      this.seq = undefined;
      // Its rows go with the plan
      if (/FOREIGN KEY/i.test(String(err && err.message))) return this.close(GONE, "The plan is gone");
      throw err;
    }
    this.seq++;
    for (const { socket, number } of kept) this.send(socket, { ack: number, seq: this.seq });
  }

  /**
   * Keeps the document as a browser has it in place of the rows up to one, which it has all of: the rows don't pile
   * up. The browser asks for it after it read many.
   */
  async keepWhole(upTo, whole) {
    const plan = this.plan();
    if (!plan) return;
    const { updates } = KINDS[plan.kind];
    await this.env.DB.batch([
      this.env.DB.prepare(`DELETE FROM ${updates} WHERE doc = ?1 AND seq <= ?2 AND EXISTS (SELECT 1 FROM ${updates} WHERE doc = ?1 AND seq = ?2)`).bind(plan.doc, upTo),
      // Not if that row wasn't there: then the browser didn't read up to it
      this.env.DB.prepare(`INSERT INTO ${updates} (doc, seq, data) SELECT ?1, ?2, ?3 WHERE changes() > 0`).bind(plan.doc, upTo, pack([whole])),
    ]);
  }

  /**
   * Something of the plan changed on the server (the API tells, through the Worker): the plan itself, who it is
   * shared with, or what GitHub and Jira say. Who may not be here anymore has to go; the others read it again.
   */
  async changed() {
    const plan = this.plan();
    if (!plan) return;
    const { plan: there, guests: shared } = KINDS[plan.kind];
    if (!(await this.env.DB.prepare(there).bind(plan.doc).first())) return this.close(GONE, "The plan is gone");
    const { results } = await this.env.DB.prepare(shared).bind(plan.doc).all();
    const guests = new Set(results.map(({ guest }) => guest));
    this.close(REFUSED, "The plan isn't shared with you anymore", ({ owner, login }) => !owner && !guests.has(login.toLowerCase()));
    this.pass(undefined, { changed: true });
  }

  left(socket) {
    const who = socket.deserializeAttachment();
    if (who) this.pass(socket, { left: who.id });
  }

  webSocketClose(socket) {
    this.left(socket);
  }

  webSocketError(socket) {
    this.left(socket);
  }
}
