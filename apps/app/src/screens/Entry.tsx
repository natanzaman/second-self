import type {
  Entry,
  EntryInput,
  EntryResponse,
  ItemKind,
  Mention,
  Moment,
  PipelineRun,
  ReprocessRequest,
  RunList,
  Suggestion,
  SuggestionList,
  Transcript,
  TranscriptList,
  Uncertain,
} from "@second-self/shared";
import { useFocusEffect, useLocalSearchParams, useRouter, type Href } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from "react";
import { Image, Platform, Pressable, ScrollView, TextInput, View } from "react-native";
import { api, ApiError } from "../lib/api";
import { clockTime, dayAndMonth, duration, fileSize, toISODate, weekday } from "../lib/dates";
import { additionLine, cameFrom, importPath, inputWords } from "../lib/importedEntry";
import { openOriginal, useMediaUrl } from "../lib/media";
import { enqueue, newId, onEntrySaved } from "../lib/outbox";
import { useOutbox } from "../lib/outbox/useOutbox";
import { kindOf, pickAddition } from "../lib/pick";
import { answerOrder } from "../lib/timelinePaging";
import { canRecord, startRecording, type Recording } from "../lib/recorder";
import { SUGGESTION_NAMES } from "../lib/when";
import { displayType, readingType, size, useTheme, type Theme } from "../theme";
import { confirm } from "../ui/confirm";
import { Button, Disclosure, LinkText, Notice, Row } from "../ui/controls";
import { DateField } from "../ui/DateField";
import { AudioPlayer, VideoPlayer, type PlayerHandle } from "../ui/players";
import { Screen, Section, useGo, type ScrollHandle } from "../ui/Shell";
import { Mark, T } from "../ui/Text";
import { Paper } from "../ui/Paper";
import { Echoes } from "./lookback/Echoes";
import { KIND_FOR_ITEM, RememberForm, type Passage } from "./Remember";
import { entryStatus } from "./Timeline";
import { Working } from "./Working";

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

export function EntryScreen() {
  const go = useGo();
  const router = useRouter();
  const theme = useTheme();
  const { colors } = theme;
  const params = useLocalSearchParams<{ id: string; moment?: string }>();
  const id = Number(params.id);
  const target = params.moment ? Number(params.moment) : null;

  const [entry, setEntry] = useState<Entry | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const players = useRef(new Map<number, PlayerHandle>());
  const scroll = useRef<ScrollHandle>(null);
  // A check on the entry sent before a change can answer after it, with the old text.
  const [order] = useState(answerOrder);

  const load = useCallback(async () => {
    const asked = order.ask();
    try {
      const { entry: read } = await api<EntryResponse>(`/api/entries/${id}`);
      if (!order.accept(asked)) return;
      setEntry(read);
      setProblem(null);
    } catch (error) {
      if (!order.accept(asked)) return;
      setProblem(error instanceof ApiError && error.status === 404 ? "This entry doesn't exist." : "This entry couldn't be loaded. Check your connection.");
    }
  }, [id, order]);

  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      void load();
      return () => setFocused(false);
    }, [load]),
  );
  useEffect(
    () =>
      onEntrySaved((saved) => {
        if (saved.id !== id) return;
        order.supersede();
        setEntry(saved);
      }),
    [id, order],
  );

  const working = entry?.status === "saved" || entry?.status === "processing";
  useEffect(() => {
    if (!working || !focused) return;
    const timer = setInterval(() => void load(), 2500);
    return () => clearInterval(timer);
  }, [working, focused, load]);

  /** Whether it went through; when it didn't, the reason is on screen. */
  async function act(path: string, options: { method?: string; body?: unknown } = { method: "POST" }): Promise<boolean> {
    try {
      const { entry: changed } = await api<EntryResponse>(path, options);
      order.supersede();
      setEntry(changed);
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : "That didn't go through. Check your connection and try again.");
      return false;
    }
  }

  if (!entry) {
    return (
      <Screen>
        {problem && (
          <Notice>
            <T>{problem}</T>
          </Notice>
        )}
      </Screen>
    );
  }

  const status = entryStatus(entry);
  const capturedThatDay = !!entry.occurred_at && toISODate(new Date(entry.occurred_at)) === entry.occurred_on;

  return (
    <Screen scrollRef={scroll}>
      <LinkText variant="small" soft label="Back to the timeline" onPress={() => go("/timeline")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />

      <T variant="lead" soft>
        {weekday(entry.occurred_on)}
      </T>
      <T accessibilityRole="header" testID="entry-date" style={displayType(theme, { fontSize: size.display, lineHeight: size.display + 2, letterSpacing: -1.3 })}>
        {dayAndMonth(entry.occurred_on)}
      </T>
      <Row style={{ marginTop: 10 }}>
        {capturedThatDay && (
          <T variant="small" soft>
            {clockTime(entry.occurred_at)}
          </T>
        )}
        <T variant="small" soft>
          {entry.origin === "imported" ? "Imported" : "Captured"} {shortDate(entry.uploaded_at)}
        </T>
        <DateField inline value={entry.occurred_on} label="Change the date this entry is about" onChange={(date) => void act(`/api/entries/${entry.id}`, { method: "PATCH", body: { occurred_on: date } })}>
          <T variant="small" weight="medium" style={{ textDecorationLine: "underline", textDecorationColor: colors.line }}>
            Change date
          </T>
        </DateField>
      </Row>
      {entry.imported_from && (
        <T variant="small" soft testID="came-from" style={{ marginTop: 8 }}>
          {cameFrom(entry.imported_from)}
        </T>
      )}
      {entry.ai === "off" && (
        <T variant="small" soft testID="not-read" style={{ marginTop: 8 }}>
          AI has not read what was imported. <LinkText variant="small" label="Open the import" onPress={() => router.push(importPath(entry.imported_from?.import_id) as Href)} />
        </T>
      )}

      {entry.archived && (
        <Notice style={{ marginTop: 16 }}>
          <T>
            This entry is archived. It is kept, but left out of the timeline and search. <LinkText label="Bring it back" onPress={() => void act(`/api/entries/${entry.id}/unarchive`)} />
          </T>
        </Notice>
      )}
      {status?.tone === "working" && (
        <Notice style={{ marginTop: 16 }}>
          <Working text={`Saved. ${status.text}`} />
        </Notice>
      )}
      {entry.status === "failed" && (
        <Notice problem style={{ marginTop: 16 }}>
          <T>
            {entry.status_detail ?? "Something went wrong while reading this entry."} The original is safely stored.{" "}
            <LinkText label="Try again" onPress={() => void act(`/api/entries/${entry.id}/reprocess`, { method: "POST", body: {} })} />
          </T>
        </Notice>
      )}
      {problem && (
        <Notice problem style={{ marginTop: 16 }}>
          <T>{problem}</T>
        </Notice>
      )}

      <View style={{ marginTop: 8 }}>
        {entry.inputs.map((input, index) => (
          <InputBlock
            key={input.id}
            entry={entry}
            input={input}
            first={index === 0}
            target={target}
            scroll={scroll}
            registerPlayer={(handle) => void (handle ? players.current.set(input.id, handle) : players.current.delete(input.id))}
            seek={(ms) => players.current.get(input.id)?.seek(ms)}
            onCorrect={(text) => act(`/api/inputs/${input.id}/transcript`, { method: "PATCH", body: { text } })}
            onConfirm={() => act(`/api/inputs/${input.id}/transcript/confirm`)}
            onRemembered={() => void load()}
          />
        ))}
      </View>

      <EntrySuggestions entry={entry} />

      <Echoes entry={entry} />

      <AddToSession entry={entry} active={focused} />

      <Runs entryId={entry.id} refreshKey={entry.status} />

      <Section>
        <Row>
          {!entry.archived && (
            <Button
              quiet
              label="Archive entry"
              onPress={async () => {
                if (!(await confirm("Archive this entry? It is kept and can be brought back, but leaves the timeline and search.", "Archive"))) return;
                if (await act(`/api/entries/${entry.id}/archive`)) go("/timeline");
              }}
            />
          )}
          {/* Everything read out of the moments is read again from the new ones. */}
          <Button
            quiet
            label="Split into moments again"
            onPress={() => void act(`/api/entries/${entry.id}/reprocess`, { method: "POST", body: { passes: ["segment", "extract", "resolve", "connect", "propose"] } satisfies ReprocessRequest })}
          />
        </Row>
      </Section>
    </Screen>
  );
}

interface InputBlockProps {
  entry: Entry;
  input: EntryInput;
  first: boolean;
  target: number | null;
  scroll: RefObject<ScrollHandle | null>;
  registerPlayer(handle: PlayerHandle | null): void;
  seek(ms: number): void;
  onCorrect(text: string): Promise<boolean>;
  onConfirm(): Promise<boolean>;
  onRemembered(): void;
}

function InputBlock({ entry, input, first, target, scroll, registerPlayer, seek, onCorrect, onConfirm, onRemembered }: InputBlockProps) {
  const theme = useTheme();
  const { colors } = theme;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const transcript = input.transcript ?? null;
  const flagged = transcript?.uncertain ?? [];
  const playable = input.kind === "audio" || input.kind === "video";
  const { name, working, note } = inputWords(entry, input);

  async function save() {
    setSaving(true);
    const saved = await onCorrect(draft);
    setSaving(false);
    if (saved) setEditing(false); // otherwise what was typed stays, to try again
  }

  const startEditing = () => {
    setDraft(transcript?.text ?? "");
    setEditing(true);
  };

  return (
    <View accessibilityLabel={name} testID="entry-input" style={{ paddingVertical: 24, borderTopWidth: first ? 0 : 1, borderColor: colors.line }}>
      <Row style={{ marginBottom: 12 }}>
        <T variant="small" weight="bold">
          {input.role === "addition" ? `Added ${name.toLowerCase()}` : name}
        </T>
        {input.duration_ms ? (
          <T variant="small" soft>
            {duration(input.duration_ms)}
          </T>
        ) : null}
        {input.role === "addition" && (
          <T variant="small" soft>
            {shortDate(input.added_at)}
          </T>
        )}
        {input.media_url && <LinkText variant="small" label={`Original file${input.byte_size ? `, ${fileSize(input.byte_size)}` : ""}`} onPress={() => void openOriginal(input.id).catch(() => undefined)} />}
      </Row>

      {input.media_url && <InputMedia input={input} name={name} registerPlayer={registerPlayer} />}

      {input.status === "failed" && (
        <T variant="small" weight="semibold" color={colors.alert}>
          {input.status_detail}
        </T>
      )}

      {flagged.length > 0 && !editing && (
        <Notice style={{ marginBottom: 12 }}>
          <T variant="small">
            <Mark>
              {flagged.length} {flagged.length === 1 ? "word or phrase" : "words or phrases"}
            </Mark>{" "}
            {input.kind === "image" ? "were hard to read" : "were hard to hear"}. Fix what's wrong, or confirm it's right, so nothing is learned from a mistake.{" "}
            <LinkText variant="small" label="Correct the text" onPress={startEditing} /> <LinkText variant="small" label="It's all right" onPress={() => void onConfirm()} />
          </T>
        </Notice>
      )}

      {editing ? (
        <View style={{ gap: 16 }}>
          <TextInput accessibilityLabel="Corrected text" multiline autoFocus textAlignVertical="top" value={draft} onChangeText={setDraft} style={[textArea(theme), { minHeight: 224 }]} />
          <T variant="small" soft>
            The original stays on record. Saving also marks the flagged words as checked.
          </T>
          <Row>
            <Button label="Save correction" disabled={saving || !draft.trim()} onPress={() => void save()} />
            <Button quiet label="Cancel" onPress={() => setEditing(false)} />
          </Row>
        </View>
      ) : transcript ? (
        <>
          {input.moments && input.moments.length > 0 ? (
            input.moments.map((moment) => (
              <MomentBlock
                key={moment.id}
                moment={moment}
                flagged={flagged}
                isTarget={moment.id === target}
                scroll={scroll}
                onSeek={playable && moment.start_ms != null ? () => seek(moment.start_ms!) : undefined}
                onRemembered={onRemembered}
              />
            ))
          ) : (
            <Paper lineHeight={readingType(theme).lineHeight}>
              <T variant="reading" selectable>
                {markUncertain(transcript.text, 0, flagged)}
              </T>
            </Paper>
          )}
          {flagged.length === 0 && <LinkText variant="small" label={input.kind === "text" ? "Edit the text" : "Correct the text"} onPress={startEditing} style={{ marginTop: 12, alignSelf: "flex-start" }} />}
          {(transcript.versions ?? 1) > 1 && <Versions inputId={input.id} current={transcript} />}
        </>
      ) : (
        <>
          {working && <Working text={working} />}
          {note && (
            <T variant="small" soft testID="input-note">
              {note}
            </T>
          )}
        </>
      )}
    </View>
  );
}

function textArea(theme: Theme) {
  const { colors } = theme;
  return {
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderWidth: 1.5,
    borderColor: colors.ink,
    borderRadius: Math.min(theme.radius.card, 18),
    backgroundColor: colors.paperRaised,
    color: colors.ink,
    ...readingType(theme),
  } as const;
}

function InputMedia({ input, name, registerPlayer }: { input: EntryInput; name: string; registerPlayer(handle: PlayerHandle | null): void }) {
  // Audio plays from the seekable copy when there is one.
  const url = useMediaUrl(input.id, input.kind === "audio" && input.playback_url ? "audio" : undefined);
  if (!url) return null;
  if (input.kind === "audio") return <AudioPlayer url={url} ref={registerPlayer} />;
  if (input.kind === "video") return <VideoPlayer url={url} ref={registerPlayer} />;
  if (input.kind === "image") return <PageImage url={url} label={name === "Photo" ? "The photo" : "The photographed page"} />;
  return null;
}

function PageImage({ url, label }: { url: string; label: string }) {
  const { colors } = useTheme();
  const [ratio, setRatio] = useState(3 / 4);

  useEffect(() => {
    let alive = true;
    Image.getSize(
      url,
      (width, height) => alive && width > 0 && height > 0 && setRatio(width / height),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [url]);

  return (
    <Image
      testID="page-image"
      source={{ uri: url }}
      accessibilityLabel={label}
      resizeMode="contain"
      style={{ width: "100%", aspectRatio: ratio, maxHeight: 520, marginBottom: 16, borderRadius: 8, backgroundColor: colors.paperRaised }}
    />
  );
}

interface MomentProps {
  moment: Moment;
  flagged: Uncertain[];
  isTarget: boolean;
  scroll: RefObject<ScrollHandle | null>;
  onSeek?: () => void;
  onRemembered(): void;
}

function MomentBlock({ moment, flagged, isTarget, scroll, onSeek, onRemembered }: MomentProps) {
  const theme = useTheme();
  const { colors } = theme;
  const block = useRef<ComponentRef<typeof View>>(null);
  const [remembering, setRemembering] = useState<Passage | null>(null);

  // Arriving from search: bring the moment into view.
  useEffect(() => {
    if (!isTarget) return;
    const timer = setTimeout(() => {
      const scroller = scroll.current as unknown as ComponentRef<typeof View> | null;
      block.current?.measureInWindow((_x: number, y: number) => {
        scroller?.measureInWindow((_sx: number, top: number, _w: number, height: number) => scroll.current?.scrollTo({ y: Math.max(0, y - top - height / 3), animated: false }));
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [isTarget, scroll]);

  return (
    <View ref={block} testID={isTarget ? "moment-target" : "moment"} style={{ flexDirection: "row", gap: 16, paddingVertical: 10 }}>
      <View style={{ width: 56, paddingTop: 5 }}>
        {onSeek ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`Play from ${duration(moment.start_ms)}`} testID="moment-time" hitSlop={8} onPress={onSeek}>
            <T variant="small" soft style={{ textDecorationLine: "underline", textDecorationColor: colors.line }}>
              {duration(moment.start_ms)}
            </T>
          </Pressable>
        ) : (
          <T variant="small" soft accessibilityElementsHidden importantForAccessibility="no">
            {moment.start_ms != null ? duration(moment.start_ms) : ""}
          </T>
        )}
      </View>
      <View style={{ flex: 1, paddingLeft: isTarget ? 12 : 0, borderLeftWidth: isTarget ? 3 : 0, borderColor: colors.ink }}>
        {moment.label && (
          <T variant="small" weight="semibold" soft testID="moment-label" style={{ marginBottom: 2 }}>
            {moment.label}
          </T>
        )}
        <Paper lineHeight={readingType(theme).lineHeight}>
          <T variant="reading" selectable testID="moment-text">
            {markUncertain(moment.text, moment.start_char, flagged)}
          </T>
        </Paper>
        <Found moment={moment} onRemember={remembering ? undefined : setRemembering} />
        <Remembered moment={moment} />
        {remembering ? (
          <RememberForm
            passage={remembering}
            onCancel={() => setRemembering(null)}
            onSaved={() => {
              setRemembering(null);
              onRemembered();
            }}
          />
        ) : (
          <LinkText
            variant="small"
            soft
            label="Remember this"
            accessibilityLabel="Remember this passage"
            testID="remember-moment"
            onPress={() => setRemembering({ moment_id: moment.id, quote: moment.text })}
            style={{ marginTop: 6, alignSelf: "flex-start" }}
          />
        )}
      </View>
    </View>
  );
}

const ITEM_WORDS: Record<ItemKind, string> = { intention: "Plan", accomplishment: "Done", event: "Happened", self_description: "About yourself" };

/**
 * What was found in a moment: who and what it mentions, as links to their
 * sheets, and the plans, things done and self-descriptions in it. Shown
 * lightly, under the words themselves.
 */
function Found({ moment, onRemember }: { moment: Moment; onRemember?: (passage: Passage) => void }) {
  const router = useRouter();
  const mentioned = new Map<number, Mention["entity"]>();
  for (const mention of moment.mentions ?? []) mentioned.set(mention.entity.id, mention.entity);
  const items = moment.items ?? [];
  if (mentioned.size === 0 && items.length === 0) return null;

  return (
    <View testID="found" style={{ marginTop: 8, gap: 3 }}>
      {mentioned.size > 0 && (
        <Row style={{ columnGap: 12, rowGap: 2 }}>
          {[...mentioned.values()].map((entity) => (
            <LinkText key={entity.id} variant="small" soft label={entity.name} accessibilityLabel={`Open the sheet for ${entity.name}`} onPress={() => router.navigate(`/people/${entity.id}`)} />
          ))}
        </Row>
      )}
      {items.map((item) => {
        const kind = KIND_FOR_ITEM[item.kind];
        return (
          <T key={item.id} variant="small" soft testID="found-item">
            {ITEM_WORDS[item.kind]}: {item.text}
            {kind && onRemember && (
              <>
                {"  "}
                <LinkText
                  variant="small"
                  soft
                  label="Remember this"
                  accessibilityLabel={`Remember this: ${item.text}`}
                  onPress={() => onRemember({ moment_id: moment.id, quote: item.quote, statement: item.text, kind, exact: true })}
                />
              </>
            )}
          </T>
        );
      })}
    </View>
  );
}

/** The core memories this moment backs, each a link to its page. */
function Remembered({ moment }: { moment: Moment }) {
  const router = useRouter();
  const memories = moment.memories ?? [];
  if (memories.length === 0) return null;
  return (
    <View testID="moment-memories" style={{ marginTop: 8, gap: 3 }}>
      {memories.map((memory) => (
        <T key={memory.id} variant="small" soft>
          {memory.archived ? "Backed an archived core memory: " : "Backs a core memory: "}
          <LinkText variant="small" label={memory.statement} accessibilityLabel={`Open the core memory: ${memory.statement}`} onPress={() => router.navigate(`/memories/${memory.id}`)} />
        </T>
      ))}
    </View>
  );
}

/** The suggestions from this entry that are still waiting for you, with the way to the inbox. */
function EntrySuggestions({ entry }: { entry: Entry }) {
  const go = useGo();
  const [waiting, setWaiting] = useState<Suggestion[]>([]);
  const expected = entry.pending_suggestions ?? 0;

  useEffect(() => {
    if (expected === 0) return setWaiting([]);
    let alive = true;
    void api<SuggestionList>("/api/suggestions?status=pending&limit=100")
      .then((list) => alive && setWaiting(list.suggestions.filter((suggestion) => suggestion.entry_id === entry.id)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [entry.id, expected, entry.status]);

  if (expected === 0) return null;
  return (
    <Section title={expected === 1 ? "One suggestion from this entry" : `${expected} suggestions from this entry`}>
      <View style={{ gap: 6 }}>
        {waiting.map((suggestion) => (
          <T key={suggestion.id} testID="entry-suggestion">
            <T variant="small" weight="bold">
              {SUGGESTION_NAMES[suggestion.kind]}
            </T>
            {"  "}
            {suggestion.title}
          </T>
        ))}
      </View>
      <T variant="small" soft style={{ marginTop: 10 }}>
        Waiting for you to accept, edit or dismiss. <LinkText variant="small" label="Open the inbox" onPress={() => go("/inbox")} />
      </T>
    </Section>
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
      <Mark key={index} accessibilityLabel={`${text.slice(span.start, span.end)}, to check: ${span.reason}`}>
        {text.slice(span.start, span.end)}
      </Mark>,
    );
    cursor = span.end;
  });
  pieces.push(text.slice(cursor));
  return pieces;
}

function Versions({ inputId, current }: { inputId: number; current: Transcript }) {
  const { colors, readingScale } = useTheme();
  const [versions, setVersions] = useState<Transcript[] | null>(null);
  // Counts the openings, so opening again after a failure tries again.
  const [opened, setOpened] = useState(0);
  const [failed, setFailed] = useState(false);
  const names = { typed: "As you typed it", machine: "Machine reading", user: "Your correction" };

  useEffect(() => {
    if (opened === 0) return;
    let alive = true;
    api<TranscriptList>(`/api/inputs/${inputId}/transcripts`)
      .then((data) => {
        if (!alive) return;
        setVersions(data.transcripts);
        setFailed(false);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [opened, inputId, current.id]);

  return (
    <View style={{ marginTop: 16 }}>
      <Disclosure title="Earlier versions of this text" onOpen={() => setOpened((count) => count + 1)}>
        {failed && (
          <T variant="small" soft style={{ marginTop: 8 }}>
            Earlier versions couldn't be loaded. Check your connection.
          </T>
        )}
        {versions
          ?.filter((version) => version.id !== current.id)
          .reverse()
          .map((version) => (
            <View key={version.id} testID="version" style={{ paddingVertical: 12, marginTop: 12, borderTopWidth: 1, borderStyle: "dashed", borderColor: colors.line }}>
              <T variant="small" soft>
                {names[version.source]}, {new Date(version.created_at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}
              </T>
              <T variant="readingSmall" selectable style={{ fontSize: Math.round(16 * readingScale), lineHeight: Math.round(26 * readingScale) }}>
                {version.text}
              </T>
            </View>
          ))}
      </Disclosure>
    </View>
  );
}

function AddToSession({ entry, active }: { entry: Entry; active: boolean }) {
  const theme = useTheme();
  const { colors } = theme;
  const [mode, setMode] = useState<"closed" | "note">("closed");
  const [note, setNote] = useState("");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pending = useOutbox().filter((item) => item.entryId === entry.id && item.state !== "recording");
  const recordable = useMemo(canRecord, []);
  const base = { kind: entry.kind, origin: entry.origin, occurredOn: entry.occurred_on, entryId: entry.id };

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setElapsed(Date.now() - recording.startedAt), 250);
    void recording.interrupted.then(() => setRecording((current) => (current === recording ? null : current)));
    return () => {
      clearInterval(timer);
      // Stopping here also covers leaving the screen: the note is saved, not lost.
      void recording.stop();
    };
  }, [recording]);

  useEffect(() => {
    if (!active) setRecording(null);
  }, [active]);

  // Two taps in one frame both run before a render; the ref does not wait for one.
  const sending = useRef(false);

  async function addNote() {
    if (!note.trim() || sending.current) return;
    sending.current = true;
    try {
      await enqueue({ ...base, id: newId() }, [{ kind: "text", text: note.trim() }]);
      setNote("");
      setMode("closed");
    } finally {
      sending.current = false;
    }
  }

  async function addFile() {
    const [file] = await pickAddition();
    if (!file) return;
    const kind = kindOf(file);
    if (!kind || kind === "text") return setProblem("Only recordings, videos and photos can be added.");
    setProblem(null);
    await enqueue({ ...base, id: newId() }, [{ kind, mime: file.mime, name: file.name, blob: file.blob, uri: file.uri, durationMs: file.durationMs }]);
  }

  // Read after the wait for the microphone, when this render's values are old.
  const mounted = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function toggleRecording() {
    if (startingRef.current) return;
    if (recording) return setRecording(null); // the effect cleanup stops and sends it
    startingRef.current = true;
    setStarting(true);
    try {
      setProblem(null);
      setElapsed(0);
      const next = await startRecording({ video: false, entryId: entry.id, occurredOn: entry.occurred_on });
      // The screen was left while the microphone was starting: save it, as leaving does.
      if (!mounted.current || !activeRef.current) void next.stop();
      else setRecording(next);
    } catch {
      setProblem("Couldn't start the microphone. Check that Second Self is allowed to use it.");
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }

  return (
    <Section title="Add to this session">
      <T variant="small" soft style={{ marginBottom: 14 }}>
        {additionLine(entry)}
      </T>
      {mode === "note" ? (
        <View style={{ gap: 16 }}>
          <TextInput accessibilityLabel="Note" placeholder="Add a note" placeholderTextColor={colors.inkSoft} multiline autoFocus textAlignVertical="top" value={note} onChangeText={setNote} style={[textArea(theme), { minHeight: 128 }]} />
          <Row>
            <Button label="Add note" disabled={!note.trim()} onPress={() => void addNote()} />
            <Button quiet label="Cancel" onPress={() => setMode("closed")} />
          </Row>
        </View>
      ) : (
        <Row>
          <Button quiet label="Write a note" disabled={!!recording || starting} onPress={() => setMode("note")} />
          {recordable && <Button quiet label={recording ? `Stop and add, ${duration(elapsed)}` : "Record a voice note"} disabled={starting} onPress={() => void toggleRecording()} />}
          <Button quiet label="Add a file" disabled={!!recording || starting} onPress={() => void addFile()} />
        </Row>
      )}
      {pending.map((item) => (
        <T key={item.id} variant="small" soft style={{ marginTop: 12 }}>
          {item.state === "failed" ? `Not added: ${item.error}` : item.state === "sending" ? "Adding" : "Waiting on this device. It will be added when the journal can be reached."}
        </T>
      ))}
      {problem && (
        <Notice problem style={{ marginTop: 12 }}>
          <T variant="small">{problem}</T>
        </Notice>
      )}
    </Section>
  );
}

function Runs({ entryId, refreshKey }: { entryId: number; refreshKey: string }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<PipelineRun[] | null>(null);

  useEffect(() => {
    if (!open) return;
    void api<RunList>(`/api/entries/${entryId}/runs`)
      .then((data) => setRuns(data.runs))
      .catch(() => undefined);
  }, [open, entryId, refreshKey]);

  const names: Record<string, string> = {
    normalize: "Turn into text",
    segment: "Split into moments",
    extract: "Find people, plans and things done",
    resolve: "Match names to who you already know",
    connect: "Link what comes up together, and prepare for search",
    propose: "Suggest tasks, reminders, plans and tracks",
  };
  const outcomes: Record<PipelineRun["status"], string> = { succeeded: "Done", skipped: "Skipped", failed: "Failed", running: "Running" };

  return (
    <Disclosure title="What the AI did with this entry" onOpen={() => setOpen(true)}>
      {runs?.map((run) => (
        <View key={run.id} testID="run" style={{ paddingVertical: 12, marginTop: 12, borderTopWidth: 1, borderStyle: "dashed", borderColor: colors.line }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 16 }}>
            <T weight="bold">{names[run.pass] ?? run.pass}</T>
            <T variant="small" soft={run.status !== "failed"} color={run.status === "failed" ? colors.alert : undefined}>
              {outcomes[run.status]}
            </T>
          </View>
          <T variant="small" soft testID="run-detail">
            Rules {run.rule_version}
            {run.model ? `, model ${run.model}` : ", no model used"}
            {run.duration_ms != null ? `, ${(run.duration_ms / 1000).toFixed(1)}s` : ""}
            {run.cost_usd != null ? `, $${run.cost_usd.toFixed(4)}` : ""}
            {run.trigger === "rerun" ? ", after a re-run" : run.trigger === "addition" ? ", after an addition" : run.trigger === "correction" ? ", after a correction" : ""}
          </T>
          {run.error && (
            <T variant="small" weight="semibold" color={colors.alert}>
              {run.error}
            </T>
          )}
          <Disclosure small title="Full input and output">
            <ScrollView nestedScrollEnabled style={{ maxHeight: 288, marginTop: 8, borderRadius: 8, backgroundColor: colors.paperRaised }} contentContainerStyle={{ padding: 12 }}>
              <T selectable style={{ fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), fontSize: 12, lineHeight: 18 }}>
                {JSON.stringify({ input: run.input, output: run.output, usage: run.usage }, null, 2)}
              </T>
            </ScrollView>
          </Disclosure>
        </View>
      ))}
    </Disclosure>
  );
}
