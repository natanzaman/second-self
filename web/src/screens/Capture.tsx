import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useSession } from "../App";
import { CameraIcon, CheckIcon, CloseIcon } from "../components/icons";
import { InkTrace } from "../components/InkTrace";
import { clockTime, dayAndMonth, duration, relativeDay, today, toISODate, weekday } from "../lib/dates";
import { enqueue, flush, newId, onEntrySaved, remove, type OutboxItem } from "../lib/outbox";
import { canRecord, startRecording, type Recording } from "../lib/recorder";
import { useOutbox } from "../lib/useOutbox";
import type { Entry, InputKind } from "../types";

type Way = "talk" | "write" | "page" | "film";

const WAYS: { id: Way; name: string }[] = [
  { id: "talk", name: "Talk" },
  { id: "write", name: "Write" },
  { id: "page", name: "Page" },
  { id: "film", name: "Film" },
];

const DRAFT = "second-self:draft";
const HOLD_MS = 450;

const KIND_NAMES: Record<string, string> = { text: "Written", voice: "Voice", photo: "Page", video: "Film" };

export function Capture() {
  const session = useSession();
  const [params] = useSearchParams();
  const initial = WAYS.find((way) => way.id === params.get("way"))?.id ?? "talk";

  const [way, setWay] = useState<Way>(initial);
  const [date, setDate] = useState(today());
  const [recording, setRecording] = useState<Recording | null>(null);
  const [starting, setStarting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [text, setText] = useState(() => localStorage.getItem(DRAFT) ?? "");
  const [pages, setPages] = useState<File[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<Entry[]>([]);

  const outbox = useOutbox().filter((item) => item.state !== "recording" && !item.entryId);
  const recordingRef = useRef<Recording | null>(null);
  const pressRef = useRef<{ at: number; wasRecording: boolean } | null>(null);
  const pageInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const viewfinder = useRef<HTMLVideoElement>(null);
  const supported = useMemo(canRecord, []);

  useEffect(() => onEntrySaved((entry, item) => !item.entryId && setSaved((list) => [entry, ...list].slice(0, 5))), []);

  useEffect(() => {
    localStorage.setItem(DRAFT, text);
  }, [text]);

  // A recording in progress is never thrown away by leaving the screen.
  useEffect(
    () => () => {
      void recordingRef.current?.stop();
    },
    [],
  );

  useEffect(() => {
    if (!recording) return;
    const timer = window.setInterval(() => setElapsed(Date.now() - recording.startedAt), 250);
    return () => window.clearInterval(timer);
  }, [recording]);

  useEffect(() => {
    if (viewfinder.current && recording && way === "film") viewfinder.current.srcObject = recording.stream;
  }, [recording, way]);

  const level = useCallback(() => recordingRef.current?.level() ?? 0, []);

  async function begin() {
    if (recordingRef.current || starting) return;
    setProblem(null);
    setStarting(true);
    try {
      const next = await startRecording({ video: way === "film", occurredOn: date });
      recordingRef.current = next;
      setElapsed(0);
      setRecording(next);
    } catch (error) {
      const denied = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
      setProblem(
        denied
          ? `Second Self isn't allowed to use the ${way === "film" ? "camera and microphone" : "microphone"}. Allow it in your browser's site settings, then try again.`
          : `Couldn't start ${way === "film" ? "the camera" : "the microphone"}. Check that nothing else is using it.`,
      );
    } finally {
      setStarting(false);
    }
  }

  async function end(keep: boolean) {
    const current = recordingRef.current;
    if (!current) return;
    recordingRef.current = null;
    setRecording(null);
    if (keep) await current.stop();
    else await current.discard();
  }

  // Tap starts a session and tap again stops it. Press and hold records only
  // while held: the quickest possible note.
  function press() {
    if (way !== "talk" && way !== "film") return;
    pressRef.current = { at: Date.now(), wasRecording: !!recordingRef.current };
    if (!recordingRef.current) void begin();
  }

  function release() {
    const pressed = pressRef.current;
    pressRef.current = null;
    if (!pressed) return;
    const held = Date.now() - pressed.at >= HOLD_MS;
    if (pressed.wasRecording || (held && recordingRef.current)) void end(true);
  }

  async function saveText() {
    const body = text.trim();
    if (!body) return;
    await enqueue({ id: newId(), kind: "text", origin: "live", occurredOn: date, occurredAt: new Date().toISOString() }, [{ kind: "text", text: body }]);
    setText("");
    localStorage.removeItem(DRAFT);
  }

  async function savePages() {
    if (pages.length === 0) return;
    await enqueue(
      { id: newId(), kind: "photo", origin: "live", occurredOn: date, occurredAt: new Date().toISOString() },
      pages.map((file) => ({ kind: "image" as const, mime: file.type || "image/jpeg", name: file.name, file })),
    );
    setPages([]);
  }

  // Imported files are dated by the file itself unless you have picked a date.
  async function importFiles(files: FileList | null) {
    setProblem(null);
    for (const file of Array.from(files ?? [])) {
      const occurredOn = date === today() ? toISODate(new Date(file.lastModified)) : date;
      const base = { id: newId(), origin: "imported" as const, occurredOn, occurredAt: new Date(file.lastModified).toISOString() };
      const isText = file.type.startsWith("text/") || /\.(txt|md|markdown)$/i.test(file.name);
      const kind: InputKind | null = isText ? "text" : file.type.startsWith("audio/") ? "audio" : file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : null;

      if (kind === "text") {
        const body = (await file.text()).trim();
        if (body) await enqueue({ ...base, kind: "text" }, [{ kind: "text", text: body }]);
      } else if (kind) {
        const entryKind = kind === "audio" ? "voice" : kind === "image" ? "photo" : "video";
        await enqueue({ ...base, kind: entryKind }, [{ kind, mime: file.type, name: file.name, file }]);
      } else {
        setProblem(`"${file.name}" isn't a recording, video, photo or text file, so it wasn't imported.`);
      }
    }
  }

  function keyAction() {
    if (way === "write") void saveText();
    else if (way === "page") pages.length > 0 ? void savePages() : pageInput.current?.click();
  }

  const isRecordingWay = way === "talk" || way === "film";
  const keyLabel = recording
    ? "Stop and save"
    : way === "talk"
      ? "Start recording"
      : way === "film"
        ? "Start filming"
        : way === "write"
          ? "Save entry"
          : pages.length > 0
            ? `Save ${pages.length === 1 ? "page" : `${pages.length} pages`}`
            : "Photograph a page";

  const hint = recording
    ? null
    : way === "talk"
      ? "Tap to start, tap again to save. Or hold, talk and let go."
      : way === "film"
        ? "Tap to start filming, tap again to save."
        : way === "write"
          ? keyLabel
          : pages.length > 0
            ? keyLabel
            : "Photograph a page from your paper journal.";

  return (
    <div className="capture">
      <label className="capture-date">
        <span className="weekday">{relativeDay(date) ? `${relativeDay(date)}, ${weekday(date)}` : weekday(date)}</span>
        <span className="date">{dayAndMonth(date)}</span>
        <span className="visually-hidden">Change the date this entry is about</span>
        <input type="date" value={date} max={today()} disabled={!!recording} onChange={(event) => setDate(event.target.value || today())} />
      </label>
      {date !== today() && (
        <p className="small soft" style={{ marginTop: "0.5rem" }}>
          This entry will be filed under this date.{" "}
          <button className="link" onClick={() => setDate(today())}>
            Back to today
          </button>
        </p>
      )}

      {session.offline && (
        <p className="notice small" style={{ marginTop: "1rem" }}>
          No connection. What you capture stays on this device and is sent when you're back.
        </p>
      )}

      <div className="capture-stage">
        {way === "write" && (
          <textarea
            className="writing"
            aria-label="Your entry"
            placeholder="Start writing"
            autoFocus
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void saveText();
            }}
          />
        )}
        {way === "page" && pages.length > 0 && (
          <div className="pages">
            {pages.map((page, index) => (
              <PageThumb key={`${page.name}-${page.lastModified}-${index}`} file={page} onRemove={() => setPages((list) => list.filter((_, i) => i !== index))} />
            ))}
          </div>
        )}
        {way === "film" && recording && <video ref={viewfinder} className="viewfinder" muted autoPlay playsInline />}
        {(way === "talk" || (way === "film" && !recording) || (way === "page" && pages.length === 0)) && <InkTrace level={recording ? level : undefined} />}
        {recording && way === "talk" && (
          <p className="timer" role="timer" aria-label="Recording time">
            {duration(elapsed)}
          </p>
        )}
      </div>

      <div className="ways" role="group" aria-label="Ways to add an entry">
        {WAYS.map((option) => (
          <button key={option.id} aria-pressed={way === option.id} disabled={!!recording && way !== option.id} onClick={() => (setWay(option.id), setProblem(null))}>
            {option.name}
          </button>
        ))}
      </div>

      <div className="key-area">
        {isRecordingWay ? (
          <button
            className="key"
            data-state={recording ? "recording" : "idle"}
            aria-label={keyLabel}
            disabled={!supported || starting}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              press();
            }}
            onPointerUp={release}
            onPointerCancel={release}
            onContextMenu={(event) => event.preventDefault()}
            onClick={(event) => {
              // Keyboard and assistive tech arrive as a click with no pointer.
              if (event.detail === 0) recordingRef.current ? void end(true) : void begin();
            }}
          >
            <span className="dot" />
          </button>
        ) : (
          <button className="key" data-tone="ink" aria-label={keyLabel} disabled={way === "write" && !text.trim()} onClick={keyAction}>
            {way === "write" || pages.length > 0 ? <CheckIcon /> : <CameraIcon />}
          </button>
        )}

        <p className="key-hint">
          {recording ? (
            <>
              {way === "film" && <strong>{duration(elapsed)} </strong>}
              Recording. Tap to stop and save.{" "}
              <button className="link" onClick={() => void end(false)}>
                Discard
              </button>
            </>
          ) : !supported && isRecordingWay ? (
            "This browser can't record here. Record with your phone's own recorder, then import the file."
          ) : (
            hint
          )}
          {way === "page" && pages.length > 0 && !recording && (
            <>
              {" "}
              <button className="link" onClick={() => pageInput.current?.click()}>
                Add another page
              </button>
            </>
          )}
        </p>

        {problem && (
          <p className="notice problem small" role="alert">
            {problem}
          </p>
        )}

        {!recording && (
          <button className="link small" onClick={() => importInput.current?.click()}>
            Import a file you already have
          </button>
        )}
      </div>

      <input
        ref={pageInput}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        hidden
        onChange={(event) => {
          const added = Array.from(event.target.files ?? []);
          setPages((list) => [...list, ...added]);
          event.target.value = "";
        }}
      />
      <input
        ref={importInput}
        type="file"
        accept="audio/*,video/*,image/*,text/plain,.txt,.md,.m4a,.mp3,.wav,.webm,.ogg,.mp4,.mov"
        multiple
        hidden
        onChange={(event) => {
          void importFiles(event.target.files);
          event.target.value = "";
        }}
      />

      {(outbox.length > 0 || saved.length > 0) && (
        <section aria-label="Just captured" style={{ marginTop: "1rem" }}>
          {outbox.map((item) => (
            <Waiting key={item.id} item={item} />
          ))}
          {saved.map((entry) => (
            <p className="receipt" key={entry.id}>
              <span style={{ color: "var(--ok)", fontWeight: 650 }}>Saved</span>
              <span className="soft">
                {KIND_NAMES[entry.kind]}
                {entry.occurred_on !== today() ? `, filed under ${dayAndMonth(entry.occurred_on)}` : ` at ${clockTime(entry.uploaded_at)}`}
              </span>
              <Link className="link" to={`/entries/${entry.id}`} style={{ marginLeft: "auto" }}>
                Open
              </Link>
            </p>
          ))}
        </section>
      )}
    </div>
  );
}

function Waiting({ item }: { item: OutboxItem }) {
  const what = KIND_NAMES[item.kind];
  return (
    <div className="receipt">
      <strong>{item.state === "sending" ? "Sending" : item.state === "failed" ? "Not saved" : "On this device"}</strong>
      <span className="soft">
        {what}
        {item.inputs[0]?.durationMs ? `, ${duration(item.inputs[0].durationMs)}` : ""}
        {item.state === "waiting" && ". It will be sent when the journal can be reached."}
        {item.state === "failed" && `. ${item.error ?? ""}`}
      </span>
      {item.state !== "sending" && (
        <span className="row" style={{ marginLeft: "auto" }}>
          <button className="link" onClick={() => void flush({ includeFailed: true })}>
            Send now
          </button>
          {item.state === "failed" && (
            <button className="link" onClick={() => window.confirm("Discard this capture? It has not been saved anywhere else.") && void remove(item.id)}>
              Discard
            </button>
          )}
        </span>
      )}
      {item.state === "sending" && item.progress != null && (
        <span className="progress">
          <span style={{ width: `${Math.round(item.progress * 100)}%` }} />
        </span>
      )}
    </div>
  );
}

function PageThumb({ file, onRemove }: { file: File; onRemove(): void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);

  return (
    <div className="page-thumb">
      {url && <img src={url} alt={`Page: ${file.name}`} />}
      <button aria-label={`Remove ${file.name}`} onClick={onRemove}>
        <CloseIcon />
      </button>
    </div>
  );
}
