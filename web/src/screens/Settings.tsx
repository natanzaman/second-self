import { useEffect, useState } from "react";
import { useSession } from "../App";
import { api } from "../lib/api";
import { duration } from "../lib/dates";
import { flush, remove } from "../lib/outbox";
import { useOutbox } from "../lib/useOutbox";
import type { Status } from "../types";

const JOBS: [keyof Status["models"], string, string][] = [
  ["speech_to_text", "Speech to text", "Voice and film can't be transcribed until one is set."],
  ["vision", "Reading handwriting", "Photographed pages can't be read until one is set."],
  ["llm", "Splitting into moments", "Simple rules are used instead."],
  ["embedding", "Search by meaning", "Search matches words only."],
];

export function Settings() {
  const session = useSession();
  const [status, setStatus] = useState<Status | null>(null);
  const outbox = useOutbox().filter((item) => item.state !== "recording");

  useEffect(() => {
    void api<Status>("/api/status")
      .then(setStatus)
      .catch(() => undefined);
  }, []);

  async function signOut() {
    await api("/api/session", { method: "DELETE" }).catch(() => undefined);
    await session.refresh();
  }

  return (
    <div>
      <h1 className="screen-title">Settings</h1>

      {outbox.length > 0 && (
        <section className="section">
          <h2>Waiting on this device</h2>
          <p className="soft small" style={{ marginBottom: "0.9rem" }}>
            Captured here but not yet in the journal. Don't clear this browser's data until these are sent.
          </p>
          {outbox.map((item) => (
            <p className="spread" key={item.id} style={{ padding: "0.4rem 0" }}>
              <span>
                {new Date(item.createdAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
                {item.inputs[0]?.durationMs ? `, ${duration(item.inputs[0].durationMs)}` : ""}
                {item.state === "failed" && <span className="status-failed"> {item.error}</span>}
              </span>
              {item.state === "failed" && (
                <button className="link" onClick={() => window.confirm("Discard this capture? It has not been saved anywhere else.") && void remove(item.id)}>
                  Discard
                </button>
              )}
            </p>
          ))}
          <button className="button quiet" style={{ marginTop: "0.75rem" }} onClick={() => void flush({ includeFailed: true })}>
            Send now
          </button>
        </section>
      )}

      <section className="section">
        <h2>Your journal</h2>
        {status ? (
          <dl className="facts">
            <dt>Entries</dt>
            <dd>{status.counts.entries}</dd>
            <dt>Moments</dt>
            <dd>{status.counts.moments}</dd>
            {status.counts.waiting > 0 && (
              <>
                <dt>Being read</dt>
                <dd>{status.counts.waiting}</dd>
              </>
            )}
            {status.counts.failed > 0 && (
              <>
                <dt>Need another try</dt>
                <dd>{status.counts.failed}</dd>
              </>
            )}
            {status.counts.archived > 0 && (
              <>
                <dt>Archived</dt>
                <dd>{status.counts.archived}</dd>
              </>
            )}
            <dt>Files kept in</dt>
            <dd>{status.storage === "local" ? "This server's disk" : "Object storage"}</dd>
          </dl>
        ) : (
          <p className="soft">{session.offline ? "No connection." : ""}</p>
        )}
        <p style={{ marginTop: "1.25rem" }}>
          <a className="button" href="/api/export" download>
            Export everything
          </a>
        </p>
        <p className="soft small" style={{ marginTop: "0.6rem" }}>
          One zip with every original file, every version of every transcript, and the records built from them.
        </p>
      </section>

      {status && (
        <section className="section">
          <h2>Models in use</h2>
          <dl className="facts">
            {JOBS.map(([key, name, missing]) => (
              <Fragmented key={key} name={name} value={status.models[key] ? `${status.models[key]!.model} (${status.models[key]!.provider})` : `None. ${missing}`} />
            ))}
            <dt>Spent so far</dt>
            <dd>${status.spend_usd.toFixed(2)}, where the model's price is known</dd>
            <dt>Rulebooks</dt>
            <dd>{status.rulebooks.map((rulebook) => `${rulebook.pass} v${rulebook.version}`).join(", ")}</dd>
          </dl>
        </section>
      )}

      <section className="section">
        <h2>Account</h2>
        <dl className="facts">
          <dt>Signed in as</dt>
          <dd>{session.email ?? "This device (offline)"}</dd>
          {session.recoveryCodesLeft != null && (
            <>
              <dt>Recovery codes left</dt>
              <dd>{session.recoveryCodesLeft}</dd>
            </>
          )}
        </dl>
        <p style={{ marginTop: "1.25rem" }}>
          <button className="button quiet" onClick={() => void signOut()}>
            Sign out
          </button>
        </p>
      </section>
    </div>
  );
}

function Fragmented({ name, value }: { name: string; value: string }) {
  return (
    <>
      <dt>{name}</dt>
      <dd>{value}</dd>
    </>
  );
}
