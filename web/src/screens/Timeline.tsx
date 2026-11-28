import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, OfflineError } from "../lib/api";
import { clockTime, duration, fromISODate, toISODate } from "../lib/dates";
import type { Entry } from "../types";

interface Page {
  entries: Entry[];
  next_cursor: string | null;
}

const KIND_NAMES: Record<string, string> = { text: "Written", voice: "Voice", photo: "Page", video: "Film" };

export function entryStatus(entry: Pick<Entry, "status" | "kind" | "uncertain_count">): { text: string; tone: "working" | "failed" | "check" } | null {
  if (entry.status === "saved" || entry.status === "processing") {
    const doing = entry.kind === "photo" ? "Reading the page" : entry.kind === "text" ? "Reading" : "Transcribing";
    return { text: doing, tone: "working" };
  }
  if (entry.status === "failed") return { text: "Needs another try", tone: "failed" };
  if (entry.uncertain_count > 0) return { text: `${entry.uncertain_count} ${entry.uncertain_count === 1 ? "word" : "words"} to check`, tone: "check" };
  return null;
}

export function Timeline() {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loaded = useRef(0);

  const load = useCallback(async () => {
    try {
      // Refreshes keep however much of the timeline is already on screen.
      const page = await api<Page>(`/api/entries?limit=${Math.min(100, Math.max(30, loaded.current))}`);
      loaded.current = page.entries.length;
      setEntries(page.entries);
      setCursor(page.next_cursor);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof OfflineError ? "No connection. The timeline will load when you're back online." : "The timeline couldn't be loaded.");
    }
  }, []);

  useEffect(() => void load(), [load]);

  // While something is still being read, keep checking on it.
  const working = entries?.some((entry) => entry.status === "saved" || entry.status === "processing") ?? false;
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => void load(), 3000);
    return () => window.clearInterval(timer);
  }, [working, load]);

  async function more() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await api<Page>(`/api/entries?cursor=${encodeURIComponent(cursor)}`);
      setEntries((current) => [...(current ?? []), ...page.entries]);
      loaded.current += page.entries.length;
      setCursor(page.next_cursor);
    } finally {
      setLoadingMore(false);
    }
  }

  if (problem && !entries) return <p className="notice">{problem}</p>;
  if (!entries) return null;

  if (entries.length === 0) {
    return (
      <div className="empty">
        <h2>Nothing here yet</h2>
        <p className="soft">
          Every entry you talk, write, photograph or film lands here in date order. <Link className="link" to="/">Add the first one</Link>
        </p>
      </div>
    );
  }

  const days = groupByDay(entries);
  let lastMonth = "";

  return (
    <div>
      <h1 className="screen-title">Timeline</h1>
      {days.map(([day, dayEntries]) => {
        const date = fromISODate(day);
        const month = date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
        const heading = month !== lastMonth ? month : null;
        lastMonth = month;
        return (
          <div key={day}>
            {heading && <h2 className="month-heading">{heading}</h2>}
            <section className="day" aria-label={date.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}>
              <div className="day-marker" aria-hidden="true">
                <span className="number">{date.getDate()}</span>
                <span className="name">{date.toLocaleDateString(undefined, { weekday: "short" })}</span>
              </div>
              <div className="day-entries">
                {dayEntries.map((entry) => (
                  <EntryRow key={entry.id} entry={entry} />
                ))}
              </div>
            </section>
          </div>
        );
      })}
      {cursor && (
        <p style={{ paddingTop: "1.5rem" }}>
          <button className="button quiet" disabled={loadingMore} onClick={() => void more()}>
            Show earlier entries
          </button>
        </p>
      )}
    </div>
  );
}

function EntryRow({ entry }: { entry: Entry }) {
  const status = entryStatus(entry);
  const length = entry.inputs.find((input) => input.duration_ms)?.duration_ms;
  const pages = entry.inputs.filter((input) => input.kind === "image").length;
  const extras = entry.inputs.filter((input) => input.role === "addition").length;
  // A page about last Tuesday, photographed today, has no meaningful time of day.
  const capturedThatDay = !!entry.occurred_at && toISODate(new Date(entry.occurred_at)) === entry.occurred_on;

  return (
    <Link to={`/entries/${entry.id}`} className="entry-row">
      <div className="entry-meta">
        <span className="kind">{KIND_NAMES[entry.kind]}</span>
        {capturedThatDay ? <span>{clockTime(entry.occurred_at)}</span> : <span>Added {new Date(entry.uploaded_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>}
        {length ? <span>{duration(length)}</span> : null}
        {pages > 1 && <span>{pages} pages</span>}
        {entry.origin === "imported" && <span>Imported</span>}
        {extras > 0 && <span>{extras === 1 ? "1 note added" : `${extras} notes added`}</span>}
        {status &&
          (status.tone === "check" ? (
            <span className="uncertain">{status.text}</span>
          ) : (
            <span className={status.tone === "working" ? "status-working" : "status-failed"}>{status.text}</span>
          ))}
      </div>
      {entry.preview ? <p className="entry-preview">{entry.preview}</p> : status?.tone !== "working" && <p className="entry-preview soft">No words yet.</p>}
      {entry.labels && entry.labels.length > 1 && <p className="entry-labels">{entry.labels.join(", ")}</p>}
    </Link>
  );
}

function groupByDay(entries: Entry[]): [string, Entry[]][] {
  const days = new Map<string, Entry[]>();
  for (const entry of entries) {
    const list = days.get(entry.occurred_on) ?? [];
    list.push(entry);
    days.set(entry.occurred_on, list);
  }
  return Array.from(days.entries());
}
