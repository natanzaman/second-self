import type { ImportList, ImportResponse, JournalImport, ReadImportRequest } from "@second-self/shared";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { api, ApiError, OfflineError } from "../../lib/api";
import { canForget, counted, entriesText, idAsked, pastText, pollEvery, roomProblem, showsReading, sizeText, SOURCE_NAMES, stepOf, toOpen, withImport } from "../../lib/imports";
import { pickJournalZip } from "../../lib/pick";
import { useForeground } from "../../lib/useForeground";
import { confirm } from "../../ui/confirm";
import { Button, LinkText, Notice, Row } from "../../ui/controls";
import { Screen, ScreenTitle, Section, useGo, type ScrollHandle } from "../../ui/Shell";
import { Tap } from "../../ui/Tap";
import { T } from "../../ui/Text";
import { failureText } from "../SuggestionBlock";
import { Working } from "../Working";
import { Found } from "./Found";
import { HowToExport, Problem, Progress } from "./parts";
import { ReadWithAi } from "./ReadWithAi";
import { useZipUpload, type ZipUpload } from "./useZipUpload";

type Action = "scan" | "save" | "undo" | "redo" | "read" | "read/pause";

/** Bringing in an old journal, one step at a time on one page. */
export function ImportJournal() {
  const go = useGo();
  const asked = idAsked(useLocalSearchParams<{ id?: string }>().id);
  const scroll = useRef<ScrollHandle>(null);
  const [imports, setImports] = useState<JournalImport[] | null>(null);
  /** The import on show, or "new" for a fresh start. Null until the list has said which is running. */
  const [open, setOpen] = useState<number | "new" | null>(null);
  /** Loading or checking did not work. */
  const [offline, setOffline] = useState<string | null>(null);
  /** Something he asked for did not work. */
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [focused, setFocused] = useState(false);
  // State changes only after a render; the refs do not wait, so two presses in one frame send one request.
  const acting = useRef(false);
  const picking = useRef(false);
  const checking = useRef(false);
  // An answer asked for before a change was made must not undo what the change showed.
  const ticket = useRef(0);
  /** The import a link asked for, until it has been shown or he has chosen another. */
  const wanted = useRef(asked);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    try {
      const { imports: all } = await api<ImportList>("/api/imports");
      if (mine !== ticket.current) return;
      setImports(all);
      const link = wanted.current;
      wanted.current = null;
      setOpen((now) => toOpen(all, now, link));
      setOffline(null);
    } catch (error) {
      if (mine === ticket.current) setOffline(error instanceof OfflineError ? "No connection. This page will load when you're back online." : "Your imports couldn't be loaded.");
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      if (!acting.current) void load();
      return () => setFocused(false);
    }, [load]),
  );
  useForeground(() => void (focused && !acting.current && load()));

  // The address can change while this page stays open.
  const followed = useRef(asked);
  useEffect(() => {
    if (asked === followed.current) return;
    followed.current = asked;
    if (asked === null) return;
    if (imports?.some((one) => one.id === asked)) return show(asked);
    wanted.current = asked;
    if (imports && !acting.current) void load();
  }, [asked, imports, load]);

  const shown = typeof open === "number" ? (imports?.find((one) => one.id === open) ?? null) : null;
  const shownId = shown?.id ?? null;
  const every = shown ? pollEvery(shown) : null;

  const check = useCallback(
    async (id: number) => {
      // One at a time: on a slow line a newer question would otherwise always replace the last one's answer.
      if (acting.current || checking.current) return;
      checking.current = true;
      const mine = ++ticket.current;
      try {
        const { import: one } = await api<ImportResponse>(`/api/imports/${id}`);
        if (mine !== ticket.current) return;
        setImports((all) => withImport(all ?? [], one));
        setOffline(null);
      } catch (error) {
        if (mine !== ticket.current) return;
        if (error instanceof ApiError && error.status === 404) void load();
        else setOffline(error instanceof OfflineError ? "No connection. The journal carries on without this page." : "How far it has got couldn't be checked.");
      } finally {
        checking.current = false;
      }
    },
    [load],
  );

  useEffect(() => {
    if (shownId === null || every === null || !focused) return;
    const timer = setInterval(() => void check(shownId), every);
    return () => clearInterval(timer);
  }, [shownId, every, focused, check]);

  /** Sends one change at a time, whichever button it came from. */
  async function act<R>(send: () => Promise<R>, done: (result: R) => void) {
    if (acting.current) return;
    acting.current = true;
    ticket.current += 1;
    setBusy(true);
    setProblem(null);
    try {
      const result = await send();
      done(result);
      setOffline(null);
    } catch (error) {
      setProblem(failureText(error));
      // Its answer may have been lost on the way back: show what the journal has.
      await load();
    } finally {
      acting.current = false;
      setBusy(false);
    }
  }

  const post = (id: number, what: Action, body?: ReadImportRequest) =>
    act(
      () => api<ImportResponse>(`/api/imports/${id}/${what}`, { method: "POST", body }),
      ({ import: one }) => setImports((all) => withImport(all ?? [], one)),
    );

  function show(next: number | "new") {
    wanted.current = null;
    setProblem(null);
    setOpen(next);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }

  const zip = useZipUpload((one) => {
    ticket.current += 1; // a list asked for before this would leave it out
    setImports((all) => withImport(all ?? [], one));
    show(one.id);
  });

  async function choose() {
    if (picking.current) return;
    picking.current = true;
    setProblem(null);
    try {
      const file = await pickJournalZip();
      if (file) zip.begin(file);
    } catch {
      setProblem("That file couldn't be opened. Try choosing it again.");
    } finally {
      picking.current = false;
    }
  }

  async function forget(one: JournalImport) {
    if (acting.current || !(await confirm("Forget this zip? Nothing from it has been saved, and your own copy stays where it is.", "Forget"))) return;
    await act(
      () => api(`/api/imports/${one.id}`, { method: "DELETE" }),
      () => {
        setImports((all) => (all ?? []).filter((other) => other.id !== one.id));
        show("new");
      },
    );
  }

  async function undo(one: JournalImport) {
    if (acting.current || !(await confirm(`Undo this import? This archives ${entriesText(one.saved)}. Nothing is deleted, and you can bring them back.`, "Undo"))) return;
    await post(one.id, "undo");
  }

  async function back() {
    if (zip.upload?.phase === "sending" && !(await confirm("The zip is still being sent. Stop the upload and leave?", "Leave"))) return;
    go("/settings");
  }

  const past = (imports ?? []).filter((one) => one.id !== shownId);

  return (
    <Screen scrollRef={scroll}>
      <LinkText variant="small" soft label="Back to settings" onPress={() => void back()} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
      <ScreenTitle>Bring in an old journal</ScreenTitle>
      <View style={{ gap: 20, marginTop: 8, marginBottom: 28 }}>
        {offline && (
          <Notice>
            <T variant="small" testID="import-offline">
              {offline}
            </T>
          </Notice>
        )}
        {problem && <Problem testID="import-problem">{problem}</Problem>}
        {zip.upload ? (
          <Uploading upload={zip.upload} onCancel={zip.cancel} onAgain={zip.again} />
        ) : shown ? (
          <Shown one={shown} busy={busy} post={(what) => void post(shown.id, what)} onUndo={() => void undo(shown)} onTimeline={() => go("/timeline")} />
        ) : (
          open === "new" && (
            <>
              <T>Bring in your entries from Day One or Apple Journal, on the days they were written. Export them as one zip, then choose it here.</T>
              <HowToExport />
              <Button label="Choose the zip" testID="import-choose" onPress={() => void choose()} />
            </>
          )
        )}
        {!zip.upload && shown && (
          <Row style={{ columnGap: 18 }}>
            <LinkText variant="small" label="Bring in another journal" testID="import-another" onPress={() => show("new")} />
            {canForget(shown) && <LinkText variant="small" label="Forget this zip" testID="import-forget" onPress={() => void forget(shown)} />}
          </Row>
        )}
      </View>

      {!zip.upload && shown && showsReading(shown) && <ReadWithAi key={shown.id} one={shown} busy={busy} post={(what, body) => post(shown.id, what, body)} />}

      {!zip.upload && past.length > 0 && (
        <Section title={shown ? "Other imports" : "Past imports"}>
          <View style={{ gap: 16 }}>
            {past.map((one) => {
              const { name, state } = pastText(one);
              return (
                <Tap key={one.id} accessibilityRole="link" testID="import-past" onPress={() => show(one.id)} style={{ minHeight: 44 }}>
                  <T weight="medium">{name}</T>
                  <T variant="small" soft>
                    {`${state}. Added ${new Date(one.created_at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}`}
                  </T>
                </Tap>
              );
            })}
          </View>
        </Section>
      )}
    </Screen>
  );
}

function Uploading({ upload, onCancel, onAgain }: { upload: ZipUpload; onCancel(): void; onAgain(): void }) {
  if (upload.phase === "arrived") return <Working text="Looking inside the zip" />;
  const stopped = upload.phase !== "sending";
  return (
    <View style={{ gap: 16 }}>
      <T weight="medium">{upload.name}</T>
      {upload.phase !== "unscanned" && (
        <Progress done={upload.sent} of={upload.size} label="Sending the zip" testID="import-upload-count">
          {`${sizeText(upload.sent)} of ${sizeText(upload.size)}`}
        </Progress>
      )}
      {upload.problem && <Problem testID="import-upload-problem">{upload.problem}</Problem>}
      {!stopped && <T soft>Keep this page open until the zip has been sent.</T>}
      <Row>
        {stopped && <Button label="Try again" testID="import-upload-again" onPress={onAgain} />}
        <Button quiet label="Cancel" testID="import-cancel" onPress={onCancel} />
      </Row>
    </View>
  );
}

interface ShownProps {
  one: JournalImport;
  busy: boolean;
  post(what: Action): void;
  onUndo(): void;
  onTimeline(): void;
}

/** One import, at whichever step it is. */
function Shown({ one, busy, post, onUndo, onTimeline }: ShownProps) {
  const step = stepOf(one);
  const { found } = one;
  const total = found?.entries ?? 0;
  const from = one.source ? SOURCE_NAMES[one.source] : one.filename;
  const heading = (
    <T variant="small" soft testID="import-source">
      {from}
    </T>
  );

  if (step === "scanning") {
    return (
      <View style={{ gap: 12 }}>
        {heading}
        <Working text="Looking inside the zip" />
        <T soft>Nothing is saved yet. You can leave this page and come back.</T>
      </View>
    );
  }

  if (step === "scan_failed" || step === "uploading") {
    return (
      <View style={{ gap: 16 }}>
        {heading}
        {step === "scan_failed" && <Problem testID="import-scan-problem">{one.status_detail ?? "The zip couldn't be looked through."}</Problem>}
        <Button label={step === "uploading" ? "Look inside" : "Try again"} testID="import-scan" disabled={busy} onPress={() => post("scan")} />
      </View>
    );
  }

  if (step === "found" && found) {
    const full = roomProblem(found);
    return (
      <View style={{ gap: 20 }}>
        {heading}
        <Found found={found} />
        {total > 0 && (
          <>
            <T variant="small">Keep your export file: PDFs and a few other files don't come in.</T>
            {full && <Problem testID="import-room-problem">{full}</Problem>}
            <View style={{ gap: 10 }}>
              <Button label={`Save ${entriesText(total)}`} testID="import-save" disabled={busy || !!full} onPress={() => post("save")} />
              <T variant="small" soft testID="import-save-promise">
                Free. No AI reads them, and nothing in them becomes a task or reminder.
              </T>
            </View>
          </>
        )}
      </View>
    );
  }

  const count = `${one.saved.toLocaleString()} of ${total.toLocaleString()}`;

  if (step === "saving") {
    return (
      <View style={{ gap: 12 }}>
        {heading}
        <Progress done={one.saved} of={total} label="Saving entries" testID="import-save-count">
          {count}
        </Progress>
        <T soft>You can leave this page. It carries on by itself.</T>
      </View>
    );
  }

  if (step === "save_failed") {
    const rest = total - one.saved;
    return (
      <View style={{ gap: 16 }}>
        {heading}
        <Problem testID="import-save-problem">{one.status_detail ?? "Saving stopped before the end."}</Problem>
        <T testID="import-save-count">{`${count} saved`}</T>
        <Button label={one.saved > 0 && rest > 0 ? `Save the other ${entriesText(rest)}` : "Try again"} testID="import-save" disabled={busy} onPress={() => post("save")} />
        {one.saved > 0 && <Button quiet label="Undo" testID="import-undo" disabled={busy} onPress={onUndo} />}
      </View>
    );
  }

  if (step === "undone") {
    return (
      <View style={{ gap: 16 }}>
        {heading}
        <T testID="import-undone">{`This import was undone: ${entriesText(one.saved)} archived, not deleted.`}</T>
        <Button label="Bring them back" testID="import-redo" disabled={busy} onPress={() => post("redo")} />
      </View>
    );
  }

  return (
    <View style={{ gap: 16 }}>
      {heading}
      <T variant="lead" weight="semibold" testID="import-saved-count">
        {`${entriesText(one.saved)} saved`}
      </T>
      {one.failed > 0 && (
        <Notice problem>
          <View style={{ gap: 12 }}>
            <T variant="small" testID="import-save-failed">
              {`${entriesText(one.failed)} couldn't be saved.`}
            </T>
            <Button quiet label={`Try ${counted(one.failed, "entry", "entries")} again`} testID="import-retry" disabled={busy} onPress={() => post("save")} />
          </View>
        </Notice>
      )}
      <Row>
        <Button label="See the timeline" testID="import-timeline" onPress={onTimeline} />
        <Button quiet label="Undo" testID="import-undo" disabled={busy} onPress={onUndo} />
      </Row>
    </View>
  );
}
