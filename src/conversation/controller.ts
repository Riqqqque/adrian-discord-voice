// Conversation rules (brief section 3): one answer at a time with a short
// queue, duplicate-wake suppression, a follow-up window, interruption by
// the asker (or a priority role), and cancellation. Pure logic with an
// injected clock and responder so every rule is unit-tested.

import type { UserId } from '../core/interfaces.js';
import { classify } from './intents.js';

export interface ControllerOptions {
  /** Requests that may wait while one is answered. */
  queueMax: number;
  /** Waited longer than this → "Sorry, I missed that." instead. */
  maxWaitMs: number;
  /** Wakes from different people within this window: first one wins. */
  dedupeMs: number;
  /** After an answer, the same user may continue without the wake phrase. */
  followUpMs: number;
  /** The asker talking over the answer for this long stops it. */
  bargeInMs: number;
}

export const DEFAULT_CONTROLLER_OPTIONS: ControllerOptions = {
  queueMax: 2,
  maxWaitMs: 10_000,
  dedupeMs: 1_500,
  followUpMs: 8_000,
  bargeInMs: 2500, // laughs, reactions, side talk and echo stay under this; "stop" works at once
};

export interface ControllerDeps {
  now(): number;
  /** Answer one request; must stop promptly when `signal` aborts. */
  /** Answer one request. `followUp`: said without the wake phrase right after
   *  an answer. Return "silent" if it wasn't meant for the bot, "done" if it
   *  was an order carried out (no follow-up window after it), "asked" if a
   *  tool is waiting on their answer (their next words are for her, as after
   *  "Yes?"). `loose`: it did use the name, but maybe about her rather than
   *  to her (the model judges it like a follow-up). */
  respond(userId: UserId, command: string, signal: AbortSignal, followUp?: boolean, loose?: boolean): Promise<void | 'silent' | 'done' | 'asked'>;
  /** A stop for the bot while it isn't talking (stops the music). */
  /** A stop phrase with nothing being said: whatever else plays (`said` is their words). */
  stopOther?: (userId: UserId, said?: string) => void;
  /** Short fixed reply (apologies, "Yes?", announcements); stops when `signal` aborts. */
  say(text: string, signal?: AbortSignal): Promise<void>;
  isPriority(userId: UserId): boolean;
  /** May stop anyone's answer with a stop phrase (but not just by talking). */
  canStop?(userId: UserId): boolean;
  /** Goes to the front: a new request stops someone else's answer. */
  preempts?(userId: UserId): boolean;
  /** Someone stopped an answer with a stop phrase. */
  onStopped?(userId: UserId): void;
  /** What to say to a bare wake (default "Yes?"). */
  ack?(userId: UserId): string;
  log?(event: string, fields: Record<string, unknown>): void;
  /** Whether she's listening to this person (or to everyone, no id) may have
   *  changed; `listenLeftMs` says for how long now. */
  listenChanged?(userId?: UserId): void;
  /** Only her name starts a turn with this person now (they're in a game): no
   *  follow-up window, and talking over her doesn't stop her. "Yes?" and her
   *  questions still take the next words. */
  quiet?(userId: UserId): boolean;
  /** A game she runs with the model has a question open here: anyone's short
   *  words may be an answer, so they go to the judge like a follow-up. */
  openToAll?(userId: UserId, text: string): boolean;
}

export interface HeardInput {
  userId: UserId;
  text: string;
  woke: boolean;
  command: string;
  /** When they started saying it (default: now). The listening windows are
   *  judged at this moment, not when the transcript lands. */
  startedAt?: number;
  /** Woken loosely (bare name / mid-sentence): the model decides, from `text`. */
  loose?: boolean;
  /** A later part of the same push-to-talk press: more of their request, never dropped. */
  more?: boolean;
}

interface Request {
  userId: UserId;
  command: string;
  at: number;
  /** A fixed announcement (timer done) instead of a question. */
  announce?: string;
  /** How an announcement went: true once it was said, or stopped by whoever heard it. */
  delivered?: (ok: boolean) => void;
  /** The reply to a stop: she doesn't listen on after saying it. */
  closes?: boolean;
  /** Said without the wake phrase, in the follow-up window, or woken loosely: the model judges it. */
  followUp?: boolean;
  /** Woken loosely: the name was said, maybe not to her. */
  loose?: boolean;
}

/** Talking on within this long of a request, before she answers, continues it. */
const CONTINUE_MS = 12_000;
/** How long the next words are the question after "Yes?". */
const EXPECT_MS = 20_000;

/** A per-person deadline map that reports every change. */
class Deadlines extends Map<UserId, number> {
  constructor(private readonly changed: (userId?: UserId) => void) {
    super();
  }
  override set(k: UserId, v: number): this {
    super.set(k, v);
    this.changed(k);
    return this;
  }
  override delete(k: UserId): boolean {
    const had = super.delete(k);
    if (had) this.changed(k);
    return had;
  }
  override clear(): void {
    super.clear();
    this.changed();
  }
}

export class ConversationController {
  /** spokeAt: when her answer became audible (unset while she's thinking).
   *  acted: a tool finished for this request, so running it again would do it twice.
   *  dropped: cut off before anyone heard it, by something that wasn't them. */
  private active: (Request & { ctl: AbortController; started: number; spokeAt?: number; working?: boolean; acted?: boolean; dropped?: boolean }) | undefined;
  private readonly queue: Request[] = [];
  private readonly followUpUntil = new Deadlines((u) => this.d.listenChanged?.(u));
  /** After "Yes?": who it is waiting for, until when. */
  private readonly expecting = new Deadlines((u) => this.d.listenChanged?.(u));
  /** When the bot last finished saying something (for "shut up" right after). */
  private lastSpoke = -Infinity;
  private lastAcceptedWake: { userId: UserId; at: number } | undefined;
  /** onStopped is running: what it announces is the reply to the stop. */
  private stopping = false;

  constructor(
    private readonly d: ControllerDeps,
    private readonly o: ControllerOptions = DEFAULT_CONTROLLER_OPTIONS,
  ) {}

  get busy(): boolean {
    return this.active !== undefined;
  }

  /** Drop everything: the current answer, the queue, open follow-ups
   *  (leaving or moving the call, restarting). */
  cancelAll(): void {
    for (const r of this.queue.splice(0)) r.delivered?.(false);
    this.followUpUntil.clear();
    this.expecting.clear();
    if (this.active) this.active.dropped = true;
    this.active?.ctl.abort();
  }

  /** Drop one person's requests: their queued questions, open follow-ups and
   *  the answer to them, if one is running (an owner told her to ignore them).
   *  Announcements for them (a timer) stay. */
  forget(userId: UserId): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const r = this.queue[i]!;
      if (r.userId === userId && r.announce === undefined) this.queue.splice(i, 1);
    }
    this.followUpUntil.delete(userId);
    this.expecting.delete(userId);
    if (this.active?.userId === userId && this.active.announce === undefined) {
      this.active.dropped = true;
      this.active.ctl.abort();
    }
  }

  get queued(): number {
    return this.queue.length;
  }

  /** Her answer to this person just became audible. */
  speaking(userId: UserId): void {
    if (this.active?.userId === userId) this.active.spokeAt ??= this.d.now();
  }

  /** She's carrying out this person's order: a song being found, a timer being
   *  set. Talk or noise now doesn't cancel it or change it; "stop" still does.
   *  Once it's over the order has been carried out and is never run again. */
  working(userId: UserId, on: boolean): void {
    if (this.active?.userId !== userId) return;
    this.active.working = on;
    if (!on) this.active.acted = true;
  }

  /** Would words from this person (without the wake phrase), begun at `at`, be taken as a request? */
  listeningTo(userId: UserId, at = this.d.now()): boolean {
    return (this.expecting.get(userId) ?? 0) > at || this.followUpOpen(userId, at);
  }

  /** In the follow-up window after an answer, unless only her name counts now. */
  private followUpOpen(userId: UserId, at: number): boolean {
    return (this.followUpUntil.get(userId) ?? 0) > at && !this.d.quiet?.(userId);
  }

  /** How much longer words from this person count without the wake phrase (0: not listening). */
  listenLeftMs(userId: UserId): number {
    const until = Math.max(this.expecting.get(userId) ?? 0, this.d.quiet?.(userId) ? 0 : (this.followUpUntil.get(userId) ?? 0));
    return Math.max(0, Math.round(until - this.d.now()));
  }

  /** Say something unprompted (a timer going off) as soon as nothing else is
   *  being said. It goes ahead of waiting questions and can be stopped like
   *  an answer by the person it's for. Resolves false if it never got heard:
   *  the queue is in memory, so whoever must not lose it waits for this.
   *  `listen: false`: no follow-up after it (a quiz's lines, where their next
   *  words are answers, not more for her). */
  announce(userId: UserId, text: string, o: { listen?: boolean } = {}): Promise<boolean> {
    return new Promise((delivered) => {
      const req: Request = { userId, command: '', at: this.d.now(), announce: text, delivered, ...(this.stopping || o.listen === false ? { closes: true } : {}) };
      if (!this.active) void this.run(req);
      else this.queue.unshift(req);
    });
  }

  private stopped(userId: UserId): void {
    this.stopping = true;
    try {
      this.d.onStopped?.(userId);
    } finally {
      this.stopping = false;
    }
  }

  /** A transcript arrived for a user. */
  heard(e: HeardInput): void {
    const now = this.d.now();
    const spokenAt = e.startedAt ?? now;
    const text = e.text.trim();

    // "stop", "shut up", "never mind", "stop listening", or just the name:
    // - from someone with a queued request (who isn't being answered):
    //   removes their request;
    // - a stop phrase from anyone (or the name from the asker, a priority
    //   role or the owner): stops the answer and ends the follow-up;
    // - with nothing to stop: silence (a bare "Hey Adrian" is still a wake).
    const intent = (e.woke && e.command.trim() ? classify(e.command) : undefined) ?? classify(text);
    if (intent?.kind === 'stop' || intent?.kind === 'name') {
      const a = this.active;
      const i = this.queue.findIndex((r) => r.userId === e.userId);
      if (i >= 0 && a?.userId !== e.userId) {
        this.queue.splice(i, 1)[0]!.delivered?.(false);
        this.d.log?.('dequeued', { user: e.userId });
        if (intent.kind === 'stop') this.stopped(e.userId);
        return;
      }
      const mayStop = this.d.isPriority(e.userId) || (this.d.canStop?.(e.userId) ?? false);
      // Anyone may stop it with a clear stop ("stop", "shut up") or with the
      // name; an everyday word ("done", "quiet") only counts from the asker.
      const clearStop = intent.kind === 'stop' && (!intent.weak || e.woke);
      if (a && (a.userId === e.userId || clearStop || (mayStop && intent.kind === 'name'))) {
        const hold = intent.kind === 'stop' && intent.hold;
        this.d.log?.('cancelled', { user: e.userId, by: hold ? 'wait' : intent.kind === 'stop' ? 'stop phrase' : 'name' });
        a.ctl.abort();
        this.followUpUntil.delete(a.userId);
        this.followUpUntil.delete(e.userId);
        // What was queued to replace this answer goes with it: their stop is the newest word.
        if (intent.kind === 'stop') {
          for (let q = this.queue.length - 1; q >= 0; q--) if (this.queue[q]!.userId === a.userId && !this.queue[q]!.announce) this.queue.splice(q, 1);
        }
        // "Wait", "hold on": quiet now, but whatever they say next is for her.
        if (hold) this.followUpUntil.set(e.userId, now + this.o.followUpMs);
        else if (intent.kind === 'stop') {
          this.expecting.delete(a.userId);
          this.expecting.delete(e.userId);
          this.stopped(e.userId);
        }
        return;
      }
      if (intent.kind === 'stop' && intent.hold) {
        // "Wait" with nothing to stop: keep listening, leave the music alone.
        if (e.woke || this.listeningTo(e.userId, spokenAt)) this.followUpUntil.set(e.userId, now + this.o.followUpMs);
        return;
      }
      if (intent.kind === 'stop') {
        // Nothing playing. Still acknowledge when it was clearly meant for the
        // bot: said with the name, during a follow-up, or (unless it's just an
        // everyday word) right after it spoke.
        const listening = this.listeningTo(e.userId, spokenAt);
        const forBot = e.woke || listening || (!intent.weak && now - this.lastSpoke < 15_000);
        this.followUpUntil.delete(e.userId); // "stop listening" after an answer
        this.expecting.delete(e.userId);
        // Nothing being said, but music on: "stop" meant the music.
        // Music only stops when the stop was clearly for the bot: said with the
        // name, or by someone it's talking with, and not just an everyday word.
        // "Stop listening" is about her, not the music.
        if ((e.woke || listening) && (!intent.weak || e.woke) && !intent.listen) this.d.stopOther?.(e.userId, text);
        if (forBot) this.stopped(e.userId);
        return;
      }
      if (!e.woke) return;
    }

    // More of a push-to-talk press: what is said until the key goes up is one
    // request. It joins the answer being worked on, even once she's talking
    // (they're still holding the key), but never an order she's carrying out
    // or has carried out: then it's a request of its own, after it.
    if (e.more && !e.woke && text) {
      const a = this.active;
      if (a && a.userId === e.userId && !a.announce && a.command && !a.working && !a.acted) {
        this.d.log?.('continued', { user: e.userId, press: true });
        this.queue.unshift({ userId: e.userId, command: `${a.command} ${text}`, at: now, ...(a.followUp ? { followUp: true } : {}), ...(a.loose ? { loose: true } : {}) });
        a.ctl.abort();
        return;
      }
      if (a && a.userId === e.userId && !a.announce && (a.working || a.acted)) {
        this.d.log?.('queued', { user: e.userId, press: true });
        this.queue.unshift({ userId: e.userId, command: text, at: now });
        return;
      }
      e = { ...e, woke: true, command: text };
    }

    // Still talking while she works on the answer (a pause mid-sentence):
    // it's the rest of the same request, not a new one.
    const a = this.active;
    if (!e.woke && text && a && a.userId === e.userId && a.command && !a.announce && !a.working && !a.acted && a.spokeAt === undefined && now - a.at < CONTINUE_MS) {
      this.d.log?.('continued', { user: e.userId });
      this.queue.unshift({ userId: e.userId, command: `${a.command} ${text}`, at: now, ...(a.followUp ? { followUp: true } : {}), ...(a.loose ? { loose: true } : {}) });
      a.ctl.abort();
      return;
    }

    const wasExpecting = (this.expecting.get(e.userId) ?? 0) > spokenAt;
    if (!e.woke && !wasExpecting && !this.followUpOpen(e.userId, spokenAt) && !(text && !this.d.quiet?.(e.userId) && this.d.openToAll?.(e.userId, text))) return;
    // Nothing but her name, however many times: the quick "Yes?", not the model.
    // A loose wake goes to the model as they said it, name and all: "can you
    // heal Adrian?" without the name would read as a question to her.
    const command = e.woke ? (classify(e.command)?.kind === 'name' ? '' : e.loose && e.command.trim() && text ? text : e.command) : text;

    // Several people waking at once: only the first valid wake counts.
    if (
      e.woke &&
      this.lastAcceptedWake &&
      now - this.lastAcceptedWake.at < this.o.dedupeMs &&
      this.lastAcceptedWake.userId !== e.userId &&
      !this.d.preempts?.(e.userId) // owners always get through
    ) {
      this.d.log?.('wake ignored (duplicate)', { user: e.userId });
      return;
    }
    if (e.woke) this.lastAcceptedWake = { userId: e.userId, at: now };
    this.followUpUntil.delete(e.userId);

    this.expecting.delete(e.userId);
    const direct = wasExpecting && !e.woke;
    const judge = (e.woke && e.loose) || (!e.woke && !direct);
    const req: Request = { userId: e.userId, command, at: now, ...(judge ? { followUp: true } : {}), ...(e.woke && e.loose ? { loose: true } : {}) };
    if (!this.active) {
      void this.run(req);
    } else if (this.active.userId === e.userId && e.woke && e.loose) {
      // Maybe not to her ("can you revive Adrian?" to a friend): her answer to
      // them goes on, and this is judged once it's done. If it was for her, a
      // stop or talking over her still cuts in sooner.
      if (!this.queue.some((r) => r.userId === e.userId)) {
        this.queue.unshift(req);
        this.d.log?.('queued', { user: e.userId, loose: true });
      } else this.d.log?.('dropped (queue full)', { user: e.userId });
    } else if (this.active.userId === e.userId) {
      // The asker spoke again: their newest request replaces what's running,
      // and a maybe of theirs still waiting with it.
      this.d.log?.('replaced by newer request', { user: e.userId });
      for (let q = this.queue.length - 1; q >= 0; q--) if (this.queue[q]!.userId === e.userId && this.queue[q]!.loose) this.queue.splice(q, 1);
      this.queue.unshift(req);
      this.active.ctl.abort();
    } else if (e.woke && !e.loose && this.d.preempts?.(e.userId)) {
      // An owner who says the name cuts the line. Their side talk during a
      // follow-up doesn't, nor a maybe ("nice shot, Adrian"), which would cut
      // someone off and restart their answer only to be judged SILENT.
      // Whoever was cut off is answered right after.
      const bumped = this.active;
      this.d.log?.('owner first', { user: e.userId, over: bumped.userId });
      const i = this.queue.findIndex((r) => r.userId === e.userId);
      if (i >= 0) this.queue.splice(i, 1);
      if (!bumped.announce && !bumped.acted && bumped.command && !this.queue.some((r) => r.userId === bumped.userId)) {
        this.queue.unshift({ userId: bumped.userId, command: bumped.command, at: this.d.now(), ...(bumped.followUp ? { followUp: true } : {}), ...(bumped.loose ? { loose: true } : {}) });
      }
      this.queue.unshift(req);
      bumped.dropped = true;
      bumped.ctl.abort();
    } else if (this.queue.length < this.o.queueMax && !this.queue.some((r) => r.userId === e.userId)) {
      this.queue.push(req);
      this.d.log?.('queued', { user: e.userId, position: this.queue.length });
    } else {
      this.d.log?.('dropped (queue full)', { user: e.userId });
    }
  }

  /** Continuous speech from a user, ms so far (from the VAD). */
  voiceActivity(userId: UserId, voicedMs: number): void {
    const a = this.active;
    if (!a || a.ctl.signal.aborted || voicedMs < this.o.bargeInMs) return; // already stopping: once is enough
    // Only talking over her voice interrupts. While she's still thinking,
    // more words are the rest of the question (see heard).
    if (a.spokeAt === undefined || a.working) return;
    if (a.userId !== userId && !this.d.isPriority(userId)) return;
    // In a game they talk to their team over her all the time: "stop" or her name still work.
    if (this.d.quiet?.(userId)) return;
    // Ignore the tail of the request itself: barge-in only counts once the
    // answer has started.
    if (this.d.now() - a.started < this.o.bargeInMs) return;
    this.d.log?.('interrupted', { user: userId, voicedMs });
    a.ctl.abort();
    // Whatever they say next continues their conversation without the wake.
    this.followUpUntil.set(userId, this.d.now() + this.o.followUpMs);
  }

  private async run(req: Request): Promise<void> {
    // A maybe (loose wake) never expires: it waits behind an answer instead of
    // cutting it off, and the judge still decides it, however late.
    if (!req.announce && !req.loose && this.d.now() - req.at > this.o.maxWaitMs) {
      this.d.log?.('expired in queue', { user: req.userId });
      const ctl = new AbortController();
      this.active = { ...req, ctl, started: this.d.now() };
      try {
        await this.d.say('Sorry, I missed that.', ctl.signal);
      } catch (e) {
        if (!ctl.signal.aborted) this.d.log?.('answer failed', { user: req.userId, error: (e as Error).message });
      } finally {
        this.active = undefined;
        this.next();
      }
      return;
    }
    const ctl = new AbortController();
    const active: NonNullable<typeof this.active> = { ...req, ctl, started: this.d.now() };
    this.active = active;
    let outcome: void | 'silent' | 'done' | 'asked' = undefined;
    let failed = false;
    try {
      if (req.announce) await this.d.say(req.announce, ctl.signal);
      else if (req.command) outcome = await this.d.respond(req.userId, req.command, ctl.signal, req.followUp, req.loose);
      else {
        // Listening from the start of "Yes?": the words can overlap it.
        this.expecting.set(req.userId, this.d.now() + EXPECT_MS);
        await this.d.say(this.d.ack?.(req.userId) ?? 'Yes?', ctl.signal);
        if (!ctl.signal.aborted) this.expecting.set(req.userId, this.d.now() + EXPECT_MS);
      }
    } catch (e) {
      if (!ctl.signal.aborted) {
        failed = true;
        this.d.log?.('answer failed', { user: req.userId, error: (e as Error).message });
        try {
          await this.d.say("Sorry, I couldn't get an answer just now.");
        } catch {
          /* nothing more to do */
        }
      }
    } finally {
      this.active = undefined;
      this.lastSpoke = this.d.now();
      req.delivered?.(!failed && !active.dropped);
      if (outcome === 'silent') {
        this.d.log?.('not for me', { user: req.userId });
        this.followUpUntil.delete(req.userId);
      } else if (outcome === 'done' && !ctl.signal.aborted) {
        // An order carried out ("play Drake"): she stops listening, so talk
        // to someone else afterwards isn't taken as more for her.
        this.followUpUntil.delete(req.userId);
      } else if (outcome === 'asked' && !ctl.signal.aborted) {
        // "Yeah." here is the answer, not a reaction for the judge to drop.
        this.expecting.set(req.userId, this.d.now() + EXPECT_MS);
      } else if (!ctl.signal.aborted && !req.closes) {
        this.followUpUntil.set(req.userId, this.d.now() + this.o.followUpMs);
      }
      this.next();
    }
  }

  private next(): void {
    const r = this.queue.shift();
    if (r) void this.run(r);
  }
}
