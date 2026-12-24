import { isIPv4, isIPv6 } from "node:net";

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
// 3. Everywhere together, wrong app codes sent with the right password: after 10
//    in 15 minutes, app codes are not accepted until the count falls. Someone
//    who has the password could otherwise take a new address per guess and try
//    six-digit codes without end. Only a caller with the password can set this
//    off, and a recovery code (far too long to guess) still signs in, so it
//    does not keep the owner out. Failures get the guarded reply meanwhile.
//
// The first two limits cover the account's own secret checks (changing the
// password, new recovery codes, signing other devices out), which also stop
// outright after 10 failures in 15 minutes per session and from all sessions
// together (startAccountCheck).
//
// Addresses are keyed by addressKey: IPv6 by its /64, so a machine with a whole
// network of addresses cannot take a new one for each guess.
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
    this.recordAt(key, this.now());
  }

  private recordAt(key: string, now: number): void {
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
    // At the same reading of the clock: `release` finds the hit by its time.
    this.recordAt(key, now);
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

/**
 * The key an address is limited under. One IPv6 network (a /64) is usually one
 * household or one machine with addresses to spare, so it counts as one
 * address; IPv4 counts by the whole address, also when written as IPv6
 * (::ffff:192.0.2.1). Anything else is used as it is.
 */
export function addressKey(ip: string): string {
  const address = ip.split("%")[0]!.toLowerCase();
  if (isIPv4(address)) return address;
  if (!isIPv6(address)) return address;
  const hextets = expandIPv6(address);
  if (hextets.slice(0, 5).every((part) => part === 0) && hextets[5] === 0xffff) {
    return [hextets[6]! >> 8, hextets[6]! & 0xff, hextets[7]! >> 8, hextets[7]! & 0xff].join(".");
  }
  return `${hextets
    .slice(0, 4)
    .map((part) => part.toString(16))
    .join(":")}::/64`;
}

/** The eight 16-bit parts of a valid IPv6 address. */
function expandIPv6(address: string): number[] {
  let text = address;
  // A trailing dotted IPv4 part stands for the last two parts.
  const dotted = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const [a, b, c, d] = dotted[1]!.split(".").map(Number) as [number, number, number, number];
    text = `${text.slice(0, -dotted[1]!.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split("::") as [string, string | undefined];
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((hex) => parseInt(hex, 16)));
  const front = parse(head);
  if (tail === undefined) return front;
  const back = parse(tail);
  return [...front, ...Array<number>(8 - front.length - back.length).fill(0), ...back];
}

export const signInThrottle = new Throttle(8, 5 * 60 * 1000);
export const signInFailures = new Throttle(30, 15 * 60 * 1000);
export const wrongAppCodes = new Throttle(10, 15 * 60 * 1000);
export const accountFailures = new Throttle(10, 15 * 60 * 1000);
export const setupThrottle = new Throttle(10, 5 * 60 * 1000);
export const setupAccountThrottle = new Throttle(30, 15 * 60 * 1000);

/** The per-address limit on secret checks (sign-in, password change, new recovery codes). Counts the attempt. */
export function allowSignIn(ip: string): boolean {
  return signInThrottle.allow(addressKey(ip));
}

/**
 * The account's own secret checks (changing the password, new recovery codes,
 * signing other devices out) already need a signed-in session, so refusing
 * them cannot keep the owner from signing in. They stop outright after 10
 * failures in 15 minutes, from that session or from all sessions together,
 * whatever addresses they come from. Null when refused; otherwise the check is
 * counted up front and `succeeded` takes it back.
 */
export function startAccountCheck(sessionId: number): { succeeded(): void } | null {
  const session = `session:${sessionId}`;
  if (accountFailures.full(EVERYONE) || accountFailures.full(session)) return null;
  const all = accountFailures.reserve(EVERYONE);
  const own = accountFailures.reserve(session);
  return {
    succeeded() {
      all.release();
      own.release();
    },
  };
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

/**
 * The limit on app codes sent with the right password. `allow` is asked once
 * the password has proved right: it counts the code as wrong at once, so codes
 * sent together cannot all slip in, and `succeeded` takes it off again.
 */
export function startAppCodeCheck(): { allow(): boolean; succeeded(): void } {
  let hit: { release(): void } | null = null;
  return {
    allow() {
      if (wrongAppCodes.full(EVERYONE)) return false;
      hit = wrongAppCodes.reserve(EVERYONE);
      return true;
    },
    succeeded() {
      hit?.release();
    },
  };
}

/** True while app codes are not accepted at sign-in. */
export function appCodesStopped(): boolean {
  return wrongAppCodes.full(EVERYONE);
}

export function allowSetup(ip: string): boolean {
  return setupThrottle.allow(addressKey(ip)) && setupAccountThrottle.allow(EVERYONE);
}

export function clearThrottles(): void {
  signInThrottle.clear();
  signInFailures.clear();
  wrongAppCodes.clear();
  accountFailures.clear();
  setupThrottle.clear();
  setupAccountThrottle.clear();
}
