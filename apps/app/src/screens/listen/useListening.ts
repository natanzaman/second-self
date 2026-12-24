import type { ListenItem } from "@second-self/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OfflineError } from "../../lib/api";
import { BACK_MS, ended, LINK_TRUSTED_MS, moved, next, PAUSE_MS, previous, resumed, START, worthAnother, type Now } from "../../lib/listen";
import { mediaUrl } from "../../lib/media";
import { useTrackPlayer } from "../../ui/players";

/** Plays the recordings one after another. `count` is every one there is; the ones not loaded yet are waited for. */
export function useListening(items: ListenItem[], count: number) {
  const [now, setNow] = useState<Now>(START);
  const [length, setLength] = useState<number | null>(null);
  const [rate, setRate] = useState(1);
  const [problem, setProblem] = useState<string | null>(null);

  // The player calls back long after a render, so what is true now is kept here too.
  const live = useRef({ now, items, count, rate });
  live.current.items = items;
  live.current.count = count;
  /** The recording in the player, and when it was last left paused. */
  const loaded = useRef<{ input: number; pausedAt: number | null } | null>(null);
  const failedAt = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Which request for a link still counts.
  const ticket = useRef(0);
  const asking = useRef(false);

  const put = useCallback((change: Now) => {
    if (change.index !== live.current.now.index) {
      setLength(null);
      failedAt.current = null;
    }
    live.current.now = change;
    setNow(change);
  }, []);

  const player = useTrackPlayer({
    onTime: (ms) => put({ ...live.current.now, at: ms }),
    onLength: setLength,
    onStopped: () => {
      if (loaded.current) loaded.current.pausedAt = Date.now();
      put({ ...live.current.now, playing: false });
    },
    onEnded: () => {
      loaded.current = null;
      put(ended(live.current.now, live.current.count));
      if (live.current.now.between) timer.current = setTimeout(() => void begin(), PAUSE_MS);
    },
    onProblem: () => {
      loaded.current = null;
      const { at, playing } = live.current.now;
      if (!playing) return; // Play asks for a new link.
      if (worthAnother(failedAt.current, at)) {
        failedAt.current = at;
        void begin();
      } else {
        put({ ...live.current.now, playing: false });
        setProblem("This recording couldn't be played. Try again, or go on to the next.");
      }
    },
  });

  /** Fetches a link to the recording it is at and plays it from where it is. */
  const begin = useCallback(async () => {
    const item = live.current.items[live.current.now.index];
    if (!item) return; // Its page is still on its way.
    const mine = ++ticket.current;
    asking.current = true;
    try {
      const url = await mediaUrl(item.input_id, "audio");
      if (mine !== ticket.current) return;
      loaded.current = { input: item.input_id, pausedAt: null };
      put({ ...live.current.now, between: false });
      player.load(url, { at: live.current.now.at, rate: live.current.rate });
    } catch (error) {
      if (mine !== ticket.current) return;
      put({ ...live.current.now, playing: false, between: false });
      setProblem(error instanceof OfflineError ? "No connection. It can go on when you're back online." : "This recording couldn't be opened. Try again, or go on to the next.");
    } finally {
      if (mine === ticket.current) asking.current = false;
    }
  }, [player, put]);

  /** Drops whatever was about to happen. */
  const settle = useCallback(() => {
    ticket.current += 1;
    asking.current = false;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setProblem(null);
  }, []);

  const actions = useMemo(() => {
    const go = (change: Now) => {
      if (change === live.current.now) return;
      settle();
      player.pause();
      loaded.current = null;
      put(change);
      if (change.playing) void begin();
    };
    const play = () => {
      settle();
      failedAt.current = null;
      put(resumed(live.current.now));
      const { now, items } = live.current;
      const ready = loaded.current;
      if (ready && ready.input === items[now.index]?.input_id && (ready.pausedAt === null || Date.now() - ready.pausedAt < LINK_TRUSTED_MS)) {
        ready.pausedAt = null;
        player.play();
      } else void begin();
    };
    const pause = () => {
      settle();
      player.pause();
      if (loaded.current) loaded.current.pausedAt ??= Date.now();
      put({ ...live.current.now, playing: false, between: false });
    };
    const seek = (to: number, length: number | null) => {
      const { now } = live.current;
      put({ ...moved(now, to, length), between: now.between });
      if (loaded.current) player.seek(live.current.now.at);
    };
    return {
      play,
      pause,
      seek,
      back: (length: number | null) => seek(live.current.now.at - BACK_MS, length),
      playFrom(to: number, length: number | null) {
        seek(to, length);
        if (!live.current.now.playing || live.current.now.between) play();
      },
      next: () => go(next(live.current.now, live.current.count)),
      previous: () => go(previous(live.current.now)),
      setRate(rate: number) {
        live.current.rate = rate;
        setRate(rate);
        player.setRate(rate);
      },
      /** Leaving the screen: quiet at once, and where it was is kept. */
      leave() {
        pause();
        loaded.current = null;
        player.stop();
      },
    };
  }, [begin, player, put, settle]);

  // It ran ahead of what was loaded; the page it waited for is here.
  useEffect(() => {
    const { playing, between } = live.current.now;
    if (playing && !between && !loaded.current && !asking.current && items[live.current.now.index]) void begin();
  }, [items, begin]);
  // There turned out to be fewer than there were: what it waited for is gone.
  useEffect(() => {
    if (count > 0 && live.current.now.index >= count) put({ ...START, index: count - 1, over: true });
  }, [count, put]);

  return { now, length, rate, problem, ...actions };
}
