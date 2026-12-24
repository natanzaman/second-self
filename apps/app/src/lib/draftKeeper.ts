/** Where one draft is kept on this device. */
export interface DraftStore {
  /** Null when there is none. Rejects when there is one that cannot be read now. */
  read(): Promise<string | null>;
  /** Whether it was kept. */
  keep(text: string): Promise<boolean>;
  remove(): Promise<void>;
}

/**
 * Keeps a draft a moment after the last change. Writes go one after another, so
 * an older one never lands last. `onKept` hears whether each worked. A null
 * text means there is nothing worth keeping.
 */
export function draftKeeper(store: DraftStore, onKept: (ok: boolean) => void, wait = 400) {
  let waiting: { text: string | null } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last: Promise<boolean> = Promise.resolve(true);

  function now(text: string | null): Promise<boolean> {
    clearTimeout(timer);
    waiting = null;
    last = last.then(async () => {
      const ok = text === null ? await store.remove().then(() => true) : await store.keep(text);
      onKept(ok);
      return ok;
    });
    return last;
  }
  const flush = () => (waiting ? now(waiting.text) : last);

  return {
    soon(text: string | null) {
      waiting = { text };
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), wait);
    },
    /** Keeps this text at once, in place of anything waiting. */
    now,
    /** Keeps what is waiting, if anything, at once. */
    flush,
    /** The draft is finished with: nothing waiting is kept, and the kept copy goes. */
    done: () => now(null),
  };
}
