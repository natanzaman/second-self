import type { SearchResponse, SearchResult } from "@second-self/shared";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { api, OfflineError } from "../../lib/api";
import { dayAndMonth, weekday } from "../../lib/dates";
import { PLACES, rank, recentItems, trimLead, type JumpItem } from "../../lib/quickJump";
import { useTheme } from "../../theme";
import { Dialog, face } from "./Dialog";

const PASSAGES = 6;
const KEYS_ITEM: JumpItem = { key: "keys", label: "Keys", hint: "", href: "", also: ["Shortcuts", "Keyboard"] };

interface Option {
  key: string;
  choose(): void;
  content: ReactNode;
}

interface Props {
  items: JumpItem[];
  /** The recent jumps as saved. */
  recent: string | null;
  onJump(item: JumpItem, keep?: boolean): void;
  onKeys(): void;
  onClose(): void;
}

/** Type a few letters, press Enter, and be there. */
export function Palette({ items, recent, onJump, onKeys, onClose }: Props) {
  const theme = useTheme();
  const { colors } = theme;
  const [query, setQuery] = useState("");
  // Null is the first one, whatever that is; a name once the arrows or the mouse picked one, so late arrivals do not move it.
  const [picked, setPicked] = useState<string | null>(null);
  const [found, setFound] = useState<{ query: string; passages: SearchResult[]; problem: string | null } | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const typed = query.trim();
  const searches = [...typed].length >= 2;

  // The journal's own words, after a pause in typing.
  useEffect(() => {
    if (!searches) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api<SearchResponse>(`/api/search?q=${encodeURIComponent(typed)}`)
        .then((data) => !cancelled && setFound({ query: typed, passages: data.results.slice(0, PASSAGES), problem: null }))
        .catch((error) => !cancelled && setFound({ query: typed, passages: [], problem: error instanceof OfflineError ? "No connection, so your entries weren't searched." : "Your entries couldn't be searched." }));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [typed, searches]);
  const current = searches && found?.query === typed ? found : null;

  const groups = useMemo(() => {
    const plain = (item: JumpItem): Option => ({
      key: item.key,
      choose: () => (item === KEYS_ITEM ? onKeys() : onJump(item)),
      content: (
        <span style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16 }}>
          <span dir="auto" style={{ ...face(theme, "body", "medium"), overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {item.label}
          </span>
          <span style={{ ...face(theme, "small"), color: colors.inkSoft, flexShrink: 0 }}>{item.hint}</span>
        </span>
      ),
    });
    const passage = (result: SearchResult): Option => ({
      key: `moment:${result.id}`,
      choose: () => onJump({ key: "", label: "", hint: "", href: `/entries/${result.entry.id}?moment=${result.id}`, also: [] }, false),
      content: (
        <>
          <span style={{ ...face(theme, "small", "semibold"), display: "block" }}>
            {weekday(result.entry.occurred_on)}, {dayAndMonth(result.entry.occurred_on)}
          </span>
          {/* The lines stand far enough apart that a mark on the hidden third one does not show under the second. */}
          <span dir="auto" style={{ ...face(theme, "body"), fontFamily: theme.fonts.reading, lineHeight: 1.6, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
            {trimLead(result.highlight).map((piece, index) =>
              piece.hit ? (
                <mark key={index} style={{ backgroundColor: colors.marker, color: colors.markerInk }}>
                  {piece.text}
                </mark>
              ) : (
                piece.text
              ),
            )}
          </span>
        </>
      ),
    });

    const all: { name: string; options: Option[] }[] = [];
    if (typed) {
      all.push({ name: "Go to", options: rank([...items, KEYS_ITEM], typed).map(plain) });
      all.push({ name: "In your entries", options: (current?.passages ?? []).map(passage) });
    } else {
      const latest = recentItems(items, recent);
      all.push({ name: "Recent", options: latest.map(plain) });
      all.push({ name: "Go to", options: [...PLACES, KEYS_ITEM].filter((item) => !latest.some((one) => one.key === item.key)).map(plain) });
    }
    return all.filter((group) => group.options.length > 0);
  }, [typed, items, recent, current, theme, colors, onJump, onKeys]);

  const options = groups.flatMap((group) => group.options);
  const active = Math.max(0, options.findIndex((option) => option.key === picked));
  const optionId = (key: string) => `jump-${key.replace(/[^a-z0-9]/gi, "-")}`;

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) options[active]?.choose();
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && options.length > 0) {
      event.preventDefault();
      const next = options[(active + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length]!;
      setPicked(next.key);
      document.getElementById(optionId(next.key))?.scrollIntoView({ block: "nearest" });
    }
  }

  const waiting = searches && !current;
  const status = current?.problem ?? (typed && options.length === 0 ? (waiting ? "Looking through your entries" : "Nothing found.") : null);

  return (
    <Dialog label="Go to" testID="quick-jump" onClose={onClose} onKeyDown={onKeyDown}>
      <input
        data-first
        data-testid="quick-jump-input"
        type="text"
        role="combobox"
        aria-label="Go to a place, a person, a track or an entry"
        aria-autocomplete="list"
        aria-expanded={options.length > 0}
        aria-controls="jump-list"
        aria-activedescendant={options[active] ? optionId(options[active].key) : undefined}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        dir="auto"
        placeholder="Go to"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setPicked(null);
          list.current?.scrollTo({ top: 0 });
        }}
        style={{ ...face(theme, "lead", "medium"), flexShrink: 0, padding: "16px 20px", color: colors.ink, backgroundColor: "transparent", border: 0, borderBottom: `2px solid ${colors.ink}`, borderRadius: 0 }}
      />
      <div ref={list} id="jump-list" role="listbox" aria-label="Where to go" style={{ overflowY: "auto", padding: options.length > 0 ? "6px 0 10px" : 0 }}>
        {groups.map((group) => (
          <div key={group.name} role="group" aria-label={group.name}>
            <div aria-hidden="true" style={{ ...face(theme, "small", "semibold"), color: colors.inkSoft, padding: "10px 20px 4px" }}>
              {group.name}
            </div>
            {group.options.map((option) => {
              const selected = option === options[active];
              return (
                <div
                  key={option.key}
                  id={optionId(option.key)}
                  role="option"
                  aria-selected={selected}
                  data-testid="jump-option"
                  // Moving, not entering: a list scrolling under a still mouse picks nothing.
                  onMouseMove={() => !selected && setPicked(option.key)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={option.choose}
                  style={{ padding: "8px 20px 8px 17px", borderLeft: `3px solid ${selected ? colors.ink : "transparent"}`, backgroundColor: selected ? colors.paper : "transparent", cursor: "pointer" }}
                >
                  {option.content}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div role="status" data-testid="jump-status" style={{ ...face(theme, "small"), color: colors.inkSoft, padding: status ? "12px 20px" : 0 }}>
        {status}
      </div>
    </Dialog>
  );
}
