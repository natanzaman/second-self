import type { EntityList, TrackList } from "@second-self/shared";
import { useRouter, type Href } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { isPaletteKey, keyStep, plainKey, PLACES, readRecent, remember, type JumpItem, type PlaceItem } from "../lib/quickJump";
import { getItem, setItem } from "../lib/storage";
import { confirmLeave } from "./confirm";
import { KeysSheet } from "./quickjump/KeysSheet";
import { Palette } from "./quickjump/Palette";
import { useGo, type Place } from "./Shell";

const RECENT = "recent-jumps";
const KIND_HINTS = { person: "Person", place: "Place", project: "Project", interest: "Interest" } as const;

const shown = (element: Element) => element.getClientRects().length > 0;

function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest("textarea, select")) return true;
  return target instanceof HTMLInputElement && !/^(button|checkbox|radio|submit|reset|file|range)$/.test(target.type);
}

function dialogOpen(): boolean {
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]')].some(shown);
}

/**
 * Search stays mounted once visited, so its field only takes the focus by itself
 * the first time. This gives it the focus whenever a key leads there.
 */
function focusSearch(frames = 60) {
  const field = [...document.querySelectorAll<HTMLInputElement>('input[aria-label="Search your journal"]')].find(shown);
  if (field) return field.focus();
  if (frames > 0) requestAnimationFrame(() => focusSearch(frames - 1));
}

/** Go anywhere from the keyboard: Cmd or Ctrl and K, or a few keys on their own ("?" lists them). */
export function QuickJump() {
  const router = useRouter();
  const go = useGo();
  const [open, setOpen] = useState<"palette" | "keys" | null>(null);
  const [recent, setRecent] = useState<string | null>(null);
  const [people, setPeople] = useState<JumpItem[]>([]);
  const [tracks, setTracks] = useState<JumpItem[]>([]);
  // What had the focus before anything opened, to give it back; null after a jump, when it is no longer in view.
  const before = useRef<HTMLElement | null>(null);

  useEffect(() => void getItem(RECENT).then(setRecent), []);

  // Names are read afresh each time it opens; until they arrive (or offline) the last ones stand.
  useEffect(() => {
    if (open !== "palette") return;
    let cancelled = false;
    void api<EntityList>("/api/entities")
      .then(({ entities }) => {
        if (cancelled) return;
        setPeople(entities.map((one) => ({ key: `entity:${one.id}`, label: one.name, hint: KIND_HINTS[one.kind], href: `/people/${one.id}`, also: one.relation ? [...one.aliases, one.relation] : one.aliases })));
      })
      .catch(() => undefined);
    void api<TrackList>("/api/tracks")
      .then((list) => {
        if (cancelled) return;
        setTracks(list.tracks.map((one) => ({ key: `track:${one.id}`, label: one.title, hint: "Track", href: `/tracks/${one.id}`, also: [] })));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (open || !before.current) return;
    if (before.current.isConnected) before.current.focus();
    before.current = null;
  }, [open]);

  const show = useCallback((which: "palette" | "keys") => {
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) before.current = document.activeElement;
    setOpen(which);
  }, []);
  const close = useCallback(() => setOpen(null), []);

  const jump = useCallback(
    async (item: JumpItem | PlaceItem, keep = true) => {
      // Staying closes the palette, which gives the focus back to the form.
      if (!(await confirmLeave())) return setOpen(null);
      before.current = null;
      setOpen(null);
      // A field left behind on a hidden screen would swallow the next key.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      if (keep) {
        // Read again first: another tab may have jumped since.
        void getItem(RECENT).then((saved) => {
          const next = JSON.stringify(remember(readRecent(saved), item.key));
          setRecent(next);
          void setItem(RECENT, next);
        });
      }
      if ("tab" in item && item.tab) go(item.href as Place);
      else router.navigate(item.href as Href);
      if (item.href === "/search") requestAnimationFrame(() => focusSearch());
    },
    [go, router],
  );

  const since = useRef<number | null>(null);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.isComposing) return;
      if (isPaletteKey(event)) {
        if (!open && dialogOpen()) return;
        event.preventDefault();
        event.stopPropagation();
        since.current = null;
        if (event.repeat) return;
        if (open === "palette") close();
        else if (open) setOpen("palette");
        else show("palette");
        return;
      }
      // Shift on its own is on the way to "?", not a key.
      if (event.key === "Shift" || event.repeat) return;
      const key = plainKey(event);
      if (!key || open || typing(event.target) || dialogOpen()) {
        since.current = null;
        return;
      }
      const step = keyStep(since.current, key, Date.now());
      since.current = step.since;
      if (!step.action) return;
      // The key is spent here: it must not also land in the field it leads to.
      event.preventDefault();
      event.stopPropagation();
      if (step.action.do === "keys") return show("keys");
      const wanted = step.action.do === "search" ? "place:/search" : step.action.do === "new" ? "place:/" : step.action.key;
      void jump(PLACES.find((one) => one.key === wanted)!, false);
    }
    // On the way down: the app's text fields stop key presses from bubbling up.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, close, show, jump]);

  const items = useMemo(() => [...PLACES, ...people, ...tracks], [people, tracks]);

  if (open === "palette") return <Palette items={items} recent={recent} onJump={jump} onKeys={() => setOpen("keys")} onClose={close} />;
  if (open === "keys") return <KeysSheet onClose={close} />;
  return null;
}
