import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "../lib/api";
import { clockTime, dayAndMonth, duration, fileSize, today, toISODate, weekday } from "../lib/dates";
import { enqueue, newId, onEntrySaved } from "../lib/outbox";
import { canRecord, startRecording, type Recording } from "../lib/recorder";
import { useOutbox } from "../lib/useOutbox";
import type { Entry, EntryInput, InputKind, Moment, PipelineRun, Transcript, Uncertain } from "../types";
import { entryStatus } from "./Timeline";

const INPUT_NAMES: Record<InputKind, string> = { text: "Written", audio: "Recording", image: "Page", video: "Film" };

export function EntryScreen() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const players = useRef(new Map<number, HTMLMediaElement>());
  const target = location.hash.startsWith("#moment-") ? Number(location.hash.slice(8)) : null;

  const load = useCallback(async () => {
    try {
      setEntry((await api<{ entry: Entry }>(`/api/entries/${id}`)).entry);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 404 ? "This entry doesn't exist." : "This entry couldn't be loaded. Check your connection.");
    }
  }, [id]);

  useEffect(() => void load(), [load]);
  useEffect(() => onEntrySaved((saved) => saved.id === Number(id) && setEntry(saved)), [id]);

  const working = entry?.status === "saved" || entry?.status === "processing";
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => void load(), 2500);
    return () => window.clearInterval(timer);
  }, [working, load]);

  useEffect(() => {
    if (target && entry) document.getElementById(`moment-${target}`)?.scrollIntoView({ block: "center" });
  }, [target, entry?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function act(path: string, options: { method?: string; body?: unknown } = { method: "POST" }) {
    try {
      setEntry((await api<{ entry: Entry }>(path, options)).entry);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : "That didn't go through. Check your connection and try again.");
    }
  }

  if (!entry) return problem ? <p className="notice">{problem}</p> : null;

  const status = entryStatus(entry);

  return (
    <article>
      <Link to="/timeline" className="back link">
        Back to the timeline
      </Link>

      <header className="entry-head">
        <p className="weekday">{weekday(entry.occurred_on)}</p>
        <h1>{dayAndMonth(entry.occurred_on)}</h1>
        <p className="row small soft" style={{ marginTop: "0.6rem" }}>
          {entry.occurred_at && toISODate(new Date(entry.occurred_at)) === entry.occurred_on && <span>{clockTime(entry.occurred_at)}</span>}
          <span>{entry.origin === "imported" ? "Imported" : "Captured"} {new Date(entry.uploaded_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>
          <label className="link" style={{ position: "relative" }}>
            Change date
            <input
              type="date"
              value={entry.occurred_on}
              max={today()}
              style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }}
              onChange={(event) => event.target.value && void act(`/api/entries/${entry.id}`, { method: "PATCH", body: { occurred_on: event.target.value } })}
            />
          </label>
        </p>
      </header>

      {entry.archived && (
        <p className="notice" style={{ marginTop: "1rem" }}>
          This entry is archived. It is kept, but left out of the timeline and search.{" "}
          <button className="link" onClick={() => void act(`/api/entries/${entry.id}/unarchive`)}>
            Bring it back
          </button>
        </p>
      )}
      {status?.tone === "working" && (
        <p className="notice status-working" style={{ marginTop: "1rem" }} role="status">
          Saved. {status.text}
        </p>
      )}
      {entry.status === "failed" && (
        <p className="notice problem" style={{ marginTop: "1rem" }} role="alert">
          {entry.status_detail ?? "Something went wrong while reading this entry."} The original is safely stored.{" "}
          <button className="link" onClick={() => void act(`/api/entries/${entry.id}/reprocess`)}>
            Try again
          </button>
        </p>
      )}
      {problem && (
        <p className="notice problem" style={{ marginTop: "1rem" }} role="alert">
          {problem}
        </p>
      )}

      <div style={{ marginTop: "0.5rem" }}>
        {entry.inputs.map((input) => (
          <InputBlock
            key={input.id}
            input={input}
            target={target}
            registerPlayer={(element) => (element ? players.current.set(input.id, element) : players.current.delete(input.id))}
            seek={(ms) => {
              const player = players.current.get(input.id);
              if (!player) return;
              player.currentTime = ms / 1000;
              void player.play().catch(() => undefined);
            }}
            onCorrect={(text) => act(`/api/inputs/${input.id}/transcript`, { method: "PATCH", body: { text } })}
            onConfirm={() => act(`/api/inputs/${input.id}/transcript/confirm`)}
          />
        ))}
      </div>

      <AddToSession entry={entry} />

      <Runs entryId={entry.id} refreshKey={entry.status} />

      <div className="section row">
        {!entry.archived && (
          <button
            className="button quiet"
            onClick={() =>
              window.confirm("Archive this entry? It is kept and can be brought back, but leaves the timeline and search.") &&
              void act(`/api/entries/${entry.id}/archive`).then(() => navigate("/timeline"))
            }
          >
            Archive entry
          </button>
        )}
        <button className="button quiet" onClick={() => void act(`/api/entries/${entry.id}/reprocess`, { method: "POST", body: { passes: ["segment", "connect"] } })}>
          Split into moments again
        </button>
      </div>
    </article>
  );
}

interface InputBlockProps {
  input: EntryInput;
  target: number | null;
  registerPlayer(element: HTMLMediaElement | null): void;
  seek(ms: number): void;
  onCorrect(text: string): Promise<void>;
  onConfirm(): Promise<void>;
}

function InputBlock({ input, target, registerPlayer, seek, onCorrect, onConfirm }: InputBlockProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const transcript = input.transcript ?? null;
  const flagged = transcript?.uncertain ?? [];
  const playable = input.kind === "audio" || input.kind === "video";

  async function save() {
    setSaving(true);
    await onCorrect(draft);
    setSaving(false);
    setEditing(false);
  }

  return (
    <section className="entry-input" aria-label={INPUT_NAMES[input.kind]}>
      <p className="row small soft" style={{ marginBottom: "0.75rem" }}>
        <strong style={{ color: "var(--ink)" }}>{input.role === "addition" ? `Added ${INPUT_NAMES[input.kind].toLowerCase()}` : INPUT_NAMES[input.kind]}</strong>
        {input.duration_ms ? <span>{duration(input.duration_ms)}</span> : null}
        {input.role === "addition" && <span>{new Date(input.added_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</span>}
        {input.media_url && (
          <a className="link" href={`${input.media_url}?download=1`}>
            Original file{input.byte_size ? `, ${fileSize(input.byte_size)}` : ""}
          </a>
        )}
      </p>

      {input.kind === "audio" && input.media_url && <audio ref={registerPlayer} controls preload="metadata" src={input.playback_url ?? input.media_url} />}
      {input.kind === "video" && input.media_url && <video ref={registerPlayer} controls playsInline preload="metadata" src={input.media_url} />}
      {input.kind === "image" && input.media_url && (
        <a href={input.media_url} target="_blank" rel="noreferrer">
          <img className="page-image" src={input.media_url} alt="The photographed page" loading="lazy" />
        </a>
      )}

      {input.status === "failed" && <p className="small status-failed">{input.status_detail}</p>}

      {flagged.length > 0 && !editing && (
        <p className="notice small" style={{ marginBottom: "0.75rem" }}>
          <span className="uncertain">
            {flagged.length} {flagged.length === 1 ? "word or phrase" : "words or phrases"}
          </span>{" "}
          {input.kind === "image" ? "were hard to read" : "were hard to hear"}. Fix what's wrong, or confirm it's right, so nothing is learned from a mistake.{" "}
          <button className="link" onClick={() => (setDraft(transcript!.text), setEditing(true))}>
            Correct the text
          </button>{" "}
          <button className="link" onClick={() => void onConfirm()}>
            It's all right
          </button>
        </p>
      )}

      {editing ? (
        <div className="stack">
          <textarea className="correcting" aria-label="Corrected text" autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} />
          <p className="small soft">The original stays on record. Saving also marks the flagged words as checked.</p>
          <div className="row">
            <button className="button" disabled={saving || !draft.trim()} onClick={() => void save()}>
              Save correction
            </button>
            <button className="button quiet" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : transcript ? (
        <>
          {input.moments && input.moments.length > 0 ? (
            input.moments.map((moment) => (
              <MomentBlock key={moment.id} moment={moment} flagged={flagged} isTarget={moment.id === target} onSeek={playable && moment.start_ms != null ? () => seek(moment.start_ms!) : undefined} />
            ))
          ) : (
            <p className="reading">{markUncertain(transcript.text, 0, flagged)}</p>
          )}
          <p className="row small" style={{ marginTop: "0.75rem" }}>
            {flagged.length === 0 && (
              <button className="link" onClick={() => (setDraft(transcript.text), setEditing(true))}>
                {input.kind === "text" ? "Edit the text" : "Correct the text"}
              </button>
            )}
          </p>
          {(transcript.versions ?? 1) > 1 && <Versions inputId={input.id} current={transcript} />}
        </>
      ) : (
        input.status !== "failed" && <p className="soft status-working">{input.kind === "image" ? "Reading the page" : input.kind === "text" ? "Reading" : "Transcribing"}</p>
      )}
    </section>
  );
}

function MomentBlock({ moment, flagged, isTarget, onSeek }: { moment: Moment; flagged: Uncertain[]; isTarget: boolean; onSeek?: () => void }) {
  return (
    <div className="moment" id={`moment-${moment.id}`} data-target={isTarget}>
      {onSeek ? (
        <button className="moment-time" onClick={onSeek} aria-label={`Play from ${duration(moment.start_ms)}`}>
          {duration(moment.start_ms)}
        </button>
      ) : (
        <span className="moment-time" aria-hidden="true">
          {moment.start_ms != null ? duration(moment.start_ms) : ""}
        </span>
      )}
      <div>
        {moment.label && <p className="moment-label">{moment.label}</p>}
        <p className="moment-text">{markUncertain(moment.text, moment.start_char, flagged)}</p>
      </div>
    </div>
  );
}

/** Wraps the flagged spans that fall inside this stretch of text in highlighter. */
function markUncertain(text: string, offset: number, flagged: Uncertain[]): ReactNode {
  const inside = flagged
    .map((span) => ({ start: Math.max(0, span.start_char - offset), end: Math.min(text.length, span.end_char - offset), reason: span.reason }))
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start);
  if (inside.length === 0) return text;

  const pieces: ReactNode[] = [];
  let cursor = 0;
  inside.forEach((span, index) => {
    if (span.start < cursor) return;
    pieces.push(text.slice(cursor, span.start));
    pieces.push(
      <span key={index} className="uncertain" title={`To check: ${span.reason}`}>
        {text.slice(span.start, span.end)}
      </span>,
    );
    cursor = span.end;
  });
  pieces.push(text.slice(cursor));
  return pieces;
}

function Versions({ inputId, current }: { inputId: number; current: Transcript }) {
  const [versions, setVersions] = useState<Transcript[] | null>(null);
  const names = { typed: "As you typed it", machine: "Machine reading", user: "Your correction" };

  useEffect(() => setVersions(null), [current.id]);

  return (
    <details
      style={{ marginTop: "1rem" }}
      onToggle={(event) => {
        if ((event.target as HTMLDetailsElement).open && !versions) {
          void api<{ transcripts: Transcript[] }>(`/api/inputs/${inputId}/transcripts`).then((data) => setVersions(data.transcripts));
        }
      }}
    >
      <summary>Earlier versions of this text</summary>
      {versions
        ?.filter((version) => version.id !== current.id)
        .reverse()
        .map((version) => (
          <div className="version" key={version.id}>
            <p className="small soft">
              {names[version.source]}, {new Date(version.created_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
            </p>
            <p className="reading" style={{ fontSize: "1rem" }}>
              {version.text}
            </p>
          </div>
        ))}
    </details>
  );
}

function AddToSession({ entry }: { entry: Entry }) {
  const [mode, setMode] = useState<"closed" | "note">("closed");
  const [note, setNote] = useState("");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pending = useOutbox().filter((item) => item.entryId === entry.id && item.state !== "recording");
  const recordable = useMemo(canRecord, []);
  const base = { kind: entry.kind, origin: entry.origin, occurredOn: entry.occurred_on, entryId: entry.id };

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setElapsed(Date.now() - recording.startedAt), 250);
    return () => {
      window.clearInterval(timer);
      void recording.stop();
    };
  }, [recording]);

  async function addNote() {
    if (!note.trim()) return;
    await enqueue({ ...base, id: newId() }, [{ kind: "text", text: note.trim() }]);
    setNote("");
    setMode("closed");
  }

  async function addFile(file: File | undefined) {
    if (!file) return;
    const kind: InputKind | null = file.type.startsWith("audio/") ? "audio" : file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : null;
    if (!kind) return setProblem("Only recordings, videos and photos can be added.");
    setProblem(null);
    await enqueue({ ...base, id: newId() }, [{ kind, mime: file.type, name: file.name, file }]);
  }

  async function toggleRecording() {
    if (recording) return setRecording(null); // the effect cleanup stops and sends it
    try {
      setProblem(null);
      setElapsed(0);
      setRecording(await startRecording({ video: false, entryId: entry.id, occurredOn: entry.occurred_on }));
    } catch {
      setProblem("Couldn't start the microphone. Check that Second Self is allowed to use it.");
    }
  }

  return (
    <section className="section" aria-label="Add to this session">
      <h2>Add to this session</h2>
      <p className="soft small" style={{ marginBottom: "0.9rem" }}>
        Anything you add is read together with the original, as context.
      </p>
      {mode === "note" ? (
        <div className="stack">
          <textarea className="correcting" style={{ minHeight: "8rem" }} aria-label="Note" placeholder="Add a note" autoFocus value={note} onChange={(event) => setNote(event.target.value)} />
          <div className="row">
            <button className="button" disabled={!note.trim()} onClick={() => void addNote()}>
              Add note
            </button>
            <button className="button quiet" onClick={() => setMode("closed")}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button className="button quiet" disabled={!!recording} onClick={() => setMode("note")}>
            Write a note
          </button>
          {recordable && (
            <button className="button quiet" onClick={() => void toggleRecording()}>
              {recording ? `Stop and add, ${duration(elapsed)}` : "Record a voice note"}
            </button>
          )}
          <button className="button quiet" disabled={!!recording} onClick={() => fileInput.current?.click()}>
            Add a file
          </button>
        </div>
      )}
      <input ref={fileInput} type="file" accept="audio/*,video/*,image/*" hidden onChange={(event) => (void addFile(event.target.files?.[0]), (event.target.value = ""))} />
      {pending.map((item) => (
        <p className="small soft" key={item.id} style={{ marginTop: "0.75rem" }}>
          {item.state === "failed" ? `Not added: ${item.error}` : item.state === "sending" ? "Adding" : "Waiting on this device. It will be added when the journal can be reached."}
        </p>
      ))}
      {problem && (
        <p className="notice problem small" role="alert" style={{ marginTop: "0.75rem" }}>
          {problem}
        </p>
      )}
    </section>
  );
}

function Runs({ entryId, refreshKey }: { entryId: number; refreshKey: string }) {
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<PipelineRun[] | null>(null);

  useEffect(() => {
    if (!open) return;
    void api<{ runs: PipelineRun[] }>(`/api/entries/${entryId}/runs`).then((data) => setRuns(data.runs));
  }, [open, entryId, refreshKey]);

  const names: Record<string, string> = { normalize: "Turn into text", segment: "Split into moments", connect: "Prepare for search" };

  return (
    <details onToggle={(event) => setOpen((event.target as HTMLDetailsElement).open)}>
      <summary>What the AI did with this entry</summary>
      {runs?.map((run) => (
        <div className="run" key={run.id}>
          <p className="spread">
            <strong>{names[run.pass] ?? run.pass}</strong>
            <span className={`small ${run.status === "failed" ? "status-failed" : "soft"}`}>
              {run.status === "succeeded" ? "Done" : run.status === "skipped" ? "Skipped" : run.status === "failed" ? "Failed" : "Running"}
            </span>
          </p>
          <p className="small soft">
            Rules {run.rule_version}
            {run.model ? `, model ${run.model}` : ", no model used"}
            {run.duration_ms != null ? `, ${(run.duration_ms / 1000).toFixed(1)}s` : ""}
            {run.cost_usd != null ? `, $${run.cost_usd.toFixed(4)}` : ""}
            {run.trigger !== "upload" ? `, after a ${run.trigger === "rerun" ? "re-run" : run.trigger}` : ""}
          </p>
          {run.error && <p className="small status-failed">{run.error}</p>}
          <details style={{ border: 0, padding: "0.4rem 0 0" }}>
            <summary className="small" style={{ fontWeight: 500 }}>
              Full input and output
            </summary>
            <pre>{JSON.stringify({ input: run.input, output: run.output, usage: run.usage }, null, 2)}</pre>
          </details>
        </div>
      ))}
    </details>
  );
}
