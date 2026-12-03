// Counters for sign-in throttling, kept in this process. One web process serves
// one user, so nothing shared is needed, and tests can clear it.
//
// How sign-in is limited, and why it never keeps the owner out:
//
// 1. Per address, strict: 8 attempts in 5 minutes, right or wrong, counted
//    before anything is checked. The address is the one Render's proxy saw
//    (TRUSTED_PROXY_HOPS, see src/http/app.ts), so a caller cannot pick a new
//    one per guess by writing X-Forwarded-For. This is the only limit that
//    refuses an attempt outright.
//
// 2. Everywhere together, failures only: once 30 sign-ins have failed in 15
//    minutes, from any addresses, the journal is "guarded". It still checks
//    every attempt, and the right password with the right code (or a recovery
//    code) still signs in, so someone else's guessing cannot lock the owner
//    out. But every failure then gets one and the same reply, whether the
//    password was wrong, right with no code, or right with a wrong code, so
//    the reply never confirms the password alone. A guesser then learns only
//    whether a password and a six-digit code were both right at once.
//    Successes are not counted, so the owner signing in often never trips it.
//    Each attempt is counted before its slow check and taken off again if it
//    succeeds, so many attempts at once cannot all slip in under the limit.
//
//    A right password asking for the code ("otp_required") is a failure too:
//    otherwise the password could be guessed with no limit but the per-address
//    one. Before the guard trips, a botnet gets at most 30 such answers per 15
//    minutes, from every address together.
//
// The same two limits cover changing the password and making new recovery
// codes, whose secret checks count like sign-in.
//
// Setup (before the journal has an owner) keeps simpler limits: per address and
// across all addresses, every attempt counted. There is no owner yet to lock out.
//
// Memory is bounded: keys whose window has passed are swept out, and past
// `maxKeys` the key unused longest is dropped first. Each key keeps at most
// twice its limit of timestamps.

export interface ThrottleOptions {
  /** Most keys remembered at once. Default 10,000. */
  maxKeys?: number;
  /** The clock, for tests. */
  now?: () => number;
}

const SWEEP_EVERY_MS = 60_000;

export class Throttle {
  /** Hits per key, oldest first. Map order is least recently touched first. */
  private hits = new Map<string, number[]>();
  private sweptAt = 0;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(
    private limit: number,
    private windowMs: number,
    options: ThrottleOptions = {},
  ) {
    this.maxKeys = options.maxKeys ?? 10_000;
    this.now = options.now ?? Date.now;
  }

  /** Records an attempt. False once the limit for this key has been reached (and then nothing is recorded). */
  allow(key: string): boolean {
    const now = this.now();
    const recent = this.recent(key, now);
    if (recent.length >= this.limit) return false;
    this.store(key, [...recent, now], now);
    return true;
  }

  /** Records a hit, whether or not the limit has been reached. */
  record(key: string): void {
    const now = this.now();
    // Twice the limit: enough that taking back a reserved hit (a success) never
    // uncovers a slot an older failure was dropped from.
    this.store(key, [...this.recent(key, now), now].slice(-2 * this.limit), now);
  }

  /**
   * Counts a hit now, before the slow work it stands for, so requests made at
   * once cannot all find the limit unmet. Says whether the limit was already
   * met without this hit, and hands back a way to take the hit off again.
   */
  reserve(key: string): { full: boolean; release(): void } {
    const now = this.now();
    const full = this.recent(key, now).length >= this.limit;
    this.record(key);
    return {
      full,
      release: () => {
        const times = this.hits.get(key);
        const index = times?.lastIndexOf(now) ?? -1;
        if (times && index >= 0) times.splice(index, 1);
      },
    };
  }

  /** True while this key's limit is met. Records nothing. */
  full(key: string): boolean {
    return this.recent(key, this.now()).length >= this.limit;
  }

  /** How many keys are remembered. */
  get size(): number {
    return this.hits.size;
  }

  /** How many hits are kept for a key (for tests of the memory bound). */
  hitsHeld(key: string): number {
    return this.hits.get(key)?.length ?? 0;
  }

  clear(): void {
    this.hits.clear();
    this.sweptAt = 0;
  }

  private recent(key: string, now: number): number[] {
    return (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
  }

  private store(key: string, recent: number[], now: number): void {
    this.hits.delete(key); // re-inserted last: the most recently touched
    this.hits.set(key, recent);
    if (now - this.sweptAt >= Math.min(SWEEP_EVERY_MS, this.windowMs) || this.hits.size > this.maxKeys) this.sweep(now);
  }

  /** Drops keys with no hit inside the window, then the longest unused past the cap. */
  private sweep(now: number): void {
    this.sweptAt = now;
    for (const [key, times] of this.hits) {
      if (times.length === 0 || now - times[times.length - 1]! >= this.windowMs) this.hits.delete(key);
    }
    for (const key of this.hits.keys()) {
      if (this.hits.size <= this.maxKeys) break;
      this.hits.delete(key);
    }
  }
}

const EVERYONE = "everyone";

export const signInThrottle = new Throttle(8, 5 * 60 * 1000);
export const signInFailures = new Throttle(30, 15 * 60 * 1000);
export const setupThrottle = new Throttle(10, 5 * 60 * 1000);
export const setupAccountThrottle = new Throttle(30, 15 * 60 * 1000);

/** The per-address limit on secret checks (sign-in, password change, new recovery codes). Counts the attempt. */
export function allowSignIn(ip: string): boolean {
  return signInThrottle.allow(ip);
}

/**
 * Counts a secret check as a failure before it is made; `succeeded` takes it
 * off again. `guarded` is true while failures from everywhere are many: every
 * failure must then get one and the same reply.
 */
export function startSecretCheck(): { guarded: boolean; succeeded(): void } {
  const hit = signInFailures.reserve(EVERYONE);
  return { guarded: hit.full, succeeded: hit.release };
}

export function allowSetup(ip: string): boolean {
  return setupThrottle.allow(ip) && setupAccountThrottle.allow(EVERYONE);
}

export function clearThrottles(): void {
  signInThrottle.clear();
  signInFailures.clear();
  setupThrottle.clear();
  setupAccountThrottle.clear();
}
