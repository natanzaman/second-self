import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, OfflineError } from "../lib/api";
import { dayAndMonth, duration, weekday } from "../lib/dates";
import type { SearchResult } from "../types";

export function Search() {
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState(params.get("q") ?? "");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [searched, setSearched] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults(null);
      setSearched("");
      setParams({}, { replace: true });
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const data = await api<{ results: SearchResult[] }>(`/api/search?q=${encodeURIComponent(trimmed)}`);
        if (cancelled) return;
        setResults(data.results);
        setSearched(trimmed);
        setProblem(null);
        setParams({ q: trimmed }, { replace: true });
      } catch (error) {
        if (!cancelled) setProblem(error instanceof OfflineError ? "No connection. Search needs the journal to be reachable." : "Search didn't work. Try again.");
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, setParams]);

  return (
    <div>
      <h1 className="visually-hidden">Search</h1>
      <input className="search-box" type="search" aria-label="Search your journal" placeholder="Search your journal" autoFocus enterKeyHint="search" value={query} onChange={(event) => setQuery(event.target.value)} />
      <p className="small soft" style={{ margin: "0.6rem 0 0.75rem", minHeight: "1.4em" }} role="status">
        {problem ?? (results && searched ? (results.length === 0 ? `Nothing mentions "${searched}".` : `${results.length} ${results.length === 1 ? "moment" : "moments"}`) : "Words, names, or what a moment was about.")}
      </p>
      {results?.map((result) => (
        <Link className="result" key={result.id} to={`/entries/${result.entry.id}#moment-${result.id}`}>
          <p className="entry-meta">
            <span className="kind">
              {weekday(result.entry.occurred_on)}, {dayAndMonth(result.entry.occurred_on)}
            </span>
            {result.start_ms != null && <span>at {duration(result.start_ms)}</span>}
            {result.label && <span>{result.label}</span>}
            {result.matched === "meaning" && <span>Similar in meaning</span>}
          </p>
          <p className="reading">{result.highlight.map((piece, index) => (piece.hit ? <mark key={index}>{piece.text}</mark> : piece.text))}</p>
        </Link>
      ))}
    </div>
  );
}
