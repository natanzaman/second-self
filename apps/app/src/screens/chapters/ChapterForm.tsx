import type { Chapter, ChapterDetail, ChapterResponse, CreateChapterRequest } from "@second-self/shared";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { api, ApiError, OfflineError } from "../../lib/api";
import { newId } from "../../lib/outbox";
import { saveIds } from "../../lib/saveIds";
import { useForeground } from "../../lib/useForeground";
import { leave, useUnsaved } from "../../ui/confirm";
import { Button, Field, LinkText, Notice, Row } from "../../ui/controls";
import { DateInput } from "../../ui/pickers";
import { Screen, ScreenTitle, useGo } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { failureText } from "../SuggestionBlock";

/** Making a chapter, or changing the one named by `id` in the address. */
export function ChapterForm() {
  const go = useGo();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const [chapter, setChapter] = useState<Chapter | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const { chapter: found } = await api<ChapterDetail>(`/api/chapters/${encodeURIComponent(id)}`);
      setChapter(found);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 404 ? "This chapter doesn't exist." : error instanceof OfflineError ? "No connection. This chapter will load when you're back online." : "This chapter couldn't be loaded.");
    }
  }, [id]);
  useEffect(() => {
    setChapter(null);
    void load();
  }, [load]);
  // Only while there is nothing on screen: what is half typed is never read over.
  useForeground(() => void (!chapter && load()));

  return (
    <Screen>
      <LinkText variant="small" soft label="Back to look back" onPress={() => void leave(() => go("/look-back"))} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
      <ScreenTitle>{id ? "Edit chapter" : "New chapter"}</ScreenTitle>
      {id && problem && !chapter && (
        <Notice style={{ marginTop: 6 }}>
          <T>{problem}</T>
        </Notice>
      )}
      {(!id || chapter) && <Fields key={chapter?.id ?? "new"} chapter={chapter} />}
    </Screen>
  );
}

function Fields({ chapter }: { chapter: Chapter | null }) {
  const router = useRouter();
  const [title, setTitle] = useState(chapter?.title ?? "");
  const [startsOn, setStartsOn] = useState<string | null>(chapter?.starts_on ?? null);
  const [endsOn, setEndsOn] = useState<string | null>(chapter?.ends_on ?? null);
  const [note, setNote] = useState(chapter?.note ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Two quick taps make one chapter; the button only looks disabled a moment later.
  const sending = useRef(false);
  const [idFor] = useState(() => saveIds(newId));

  useUnsaved(title !== (chapter?.title ?? "") || note !== (chapter?.note ?? ""));

  /** What is still missing, in a line, or null when it can be saved. */
  const lack = !title.trim() ? "Give it a title." : !startsOn ? "Say which day it starts." : endsOn && endsOn < startsOn ? "It ends before it starts." : null;

  async function save() {
    if (sending.current || lack || !startsOn) return;
    sending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const body = { title: title.trim(), note: note.trim() ? note : null, starts_on: startsOn, ends_on: endsOn } satisfies CreateChapterRequest;
      const saved = chapter
        ? await api<ChapterResponse>(`/api/chapters/${chapter.id}`, { method: "PATCH", body })
        : await api<ChapterResponse>("/api/chapters", { method: "POST", body: { ...body, client_uid: idFor(body) } satisfies CreateChapterRequest });
      // Back to its page if that is what this was opened from; otherwise the page takes this one's place.
      // It stays held: nothing can be saved again while the page is on its way.
      router.dismissTo(`/chapters/${saved.chapter.id}`);
    } catch (error) {
      setProblem(failureText(error));
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <View testID="chapter-form" style={{ gap: 20, marginTop: 10 }}>
      <Field label="Title" testID="chapter-title" value={title} onChangeText={setTitle} autoFocus={!chapter} maxLength={200} placeholder="The years in Haifa" />
      <Row style={{ alignItems: "flex-start", columnGap: 20 }}>
        <DateInput label="Starts" value={startsOn} onChange={setStartsOn} />
        <DateInput label="Ends (empty while it goes on)" value={endsOn} onChange={setEndsOn} optional />
      </Row>
      <Field label="Note (optional)" testID="chapter-note" value={note} onChangeText={setNote} multiline maxLength={10_000} inputStyle={{ minHeight: 110, textAlignVertical: "top" }} />
      {lack && title.trim() !== "" && (
        <T variant="small" soft>
          {lack}
        </T>
      )}
      <Row>
        <Button testID="save-chapter" label="Save" disabled={busy || !!lack} onPress={() => void save()} />
        <Button quiet label="Cancel" disabled={busy} onPress={() => void leave(() => router.dismissTo(chapter ? `/chapters/${chapter.id}` : "/chapters"))} />
      </Row>
      {problem && (
        <Notice problem>
          <T>{problem}</T>
        </Notice>
      )}
    </View>
  );
}
