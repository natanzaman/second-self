import type { Entity, EntityKind, EntityList, EntitySheet, Mention, MentionList, MergeEntityRequest, UpdateEntityRequest } from "@second-self/shared";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { api, ApiError } from "../lib/api";
import { dayAndMonth, weekday } from "../lib/dates";
import { displayType, size, useTheme } from "../theme";
import { confirm } from "../ui/confirm";
import { Button, Choices, Field, LinkText, Notice, Row } from "../ui/controls";
import { Screen, Section, useGo } from "../ui/Shell";
import { T } from "../ui/Text";
import { capitalise, KIND_CHOICES, KIND_WORDS, seenText } from "./People";
import { failureText } from "./SuggestionBlock";

type Mode = "reading" | "editing" | "merging";

/**
 * The sheet for one person, place, project or interest: who they are to you,
 * when they appear, and what you have said, in your own words. It shows what
 * was said. It does not describe the person.
 */
export function Sheet() {
  const router = useRouter();
  const go = useGo();
  const theme = useTheme();
  const { colors } = theme;
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number(params.id);

  const [sheet, setSheet] = useState<EntitySheet | null>(null);
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("reading");
  const [problem, setProblem] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await api<EntitySheet>(`/api/entities/${id}`);
      setSheet(next);
      setMentions(next.mentions);
      setCursor(next.next_cursor);
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof ApiError && error.status === 404 ? "This sheet doesn't exist." : "This sheet couldn't be loaded. Check your connection.");
    }
  }, [id]);

  useFocusEffect(
    useCallback(() => {
      setMode("reading");
      void load();
    }, [load]),
  );

  async function more() {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const page = await api<MentionList>(`/api/entities/${id}/mentions?cursor=${encodeURIComponent(cursor)}`);
      setMentions((current) => [...current, ...page.mentions]);
      setCursor(page.next_cursor);
    } catch {
      setProblem("Earlier passages couldn't be loaded. Check your connection.");
    } finally {
      setLoadingMore(false);
    }
  }

  async function update(body: UpdateEntityRequest): Promise<boolean> {
    try {
      await api(`/api/entities/${id}`, { method: "PATCH", body });
      setProblem(null);
      await load();
      return true;
    } catch (error) {
      setProblem(failureText(error));
      return false;
    }
  }

  if (!sheet) {
    return (
      <Screen>
        <LinkText variant="small" soft label="Back to people" onPress={() => go("/people")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />
        {problem && (
          <Notice>
            <T>{problem}</T>
          </Notice>
        )}
      </Screen>
    );
  }

  const { entity } = sheet;
  const person = entity.kind === "person";

  return (
    <Screen>
      <LinkText variant="small" soft label="Back to people" onPress={() => go("/people")} style={{ alignSelf: "flex-start", marginBottom: 24 }} />

      <T variant="lead" soft>
        {entity.relation ? capitalise(entity.relation) : KIND_WORDS[entity.kind]}
      </T>
      <T accessibilityRole="header" testID="sheet-name" style={displayType(theme, { fontSize: size.display, lineHeight: size.display + 4, letterSpacing: -1.3 })}>
        {entity.name}
      </T>
      <T variant="small" soft style={{ marginTop: 8 }}>
        {seenText(entity)}
        {entity.aliases.length > 0 ? ` Also called ${entity.aliases.join(", ")}.` : ""}
      </T>

      {entity.archived && (
        <Notice style={{ marginTop: 16 }}>
          <T>
            This sheet is archived. It is kept, but left out of the list. <LinkText label="Bring it back" onPress={() => void update({ archived: false })} />
          </T>
        </Notice>
      )}
      {problem && (
        <Notice problem style={{ marginTop: 16 }}>
          <T>{problem}</T>
        </Notice>
      )}

      {mode === "reading" && (
        <Row style={{ marginTop: 14 }}>
          <LinkText variant="small" label="Edit" onPress={() => setMode("editing")} />
          <LinkText variant="small" label="This is the same as…" onPress={() => setMode("merging")} />
          {!entity.archived && (
            <LinkText
              variant="small"
              label="Archive"
              onPress={async () => {
                if (await confirm(`Archive ${entity.name}? The sheet and everything on it is kept and can be brought back, but it leaves the list.`, "Archive")) await update({ archived: true });
              }}
            />
          )}
        </Row>
      )}

      {mode === "editing" && (
        <View style={{ marginTop: 20 }}>
          <EditEntity entity={entity} onCancel={() => setMode("reading")} onSave={async (body) => void ((await update(body)) && setMode("reading"))} />
        </View>
      )}

      {mode === "merging" && (
        <View style={{ marginTop: 20 }}>
          <MergeEntity
            entity={entity}
            onCancel={() => setMode("reading")}
            onMerged={(survivor) => router.replace(`/people/${survivor.id}`)}
          />
        </View>
      )}

      {entity.summary && (
        <T variant="reading" selectable testID="sheet-summary" style={{ marginTop: 24, marginBottom: 28 }}>
          {entity.summary}
        </T>
      )}

      {sheet.months.length > 0 && (
        <Section title={person ? "When they come up" : "When it comes up"}>
          <Months months={sheet.months} />
        </Section>
      )}

      {sheet.related.length > 0 && (
        <Section title="Comes up with">
          <View style={{ gap: 8 }}>
            {sheet.related.map((other) => (
              <View key={other.entity.id} testID="related" style={{ flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 10 }}>
                <LinkText label={other.entity.name} onPress={() => router.navigate(`/people/${other.entity.id}`)} />
                <T variant="small" soft>
                  {other.together_count === 1 ? "once" : `${other.together_count} times`}
                </T>
              </View>
            ))}
          </View>
        </Section>
      )}

      <Section title="What you have said">
        {mentions.length === 0 && <T soft>Nothing yet.</T>}
        {mentions.map((mention, index) => (
          <Pressable
            key={mention.id}
            accessibilityRole="link"
            accessibilityLabel={`Open the passage from ${dayAndMonth(mention.occurred_on)}`}
            testID="mention"
            onPress={() => router.navigate(`/entries/${mention.entry_id}?moment=${mention.moment_id}`)}
            style={({ pressed }) => ({ paddingVertical: 14, borderTopWidth: index === 0 ? 0 : 1, borderStyle: "dashed", borderColor: colors.line, opacity: pressed ? 0.7 : 1 })}
          >
            <T variant="small" weight="semibold">
              {weekday(mention.occurred_on)}, {dayAndMonth(mention.occurred_on)}
            </T>
            <T variant="readingSmall" testID="mention-quote" style={{ marginTop: 4 }}>
              {mention.quote}
            </T>
          </Pressable>
        ))}
        {cursor && <Button quiet label="Show earlier passages" disabled={loadingMore} onPress={() => void more()} style={{ marginTop: 12 }} />}
      </Section>
    </Screen>
  );
}

/** Mentions per month as a strip of bars: when someone was around in your entries, and when they were not. */
function Months({ months }: { months: EntitySheet["months"] }) {
  const { colors } = useTheme();
  const most = Math.max(1, ...months.map((month) => month.mentions));
  const name = (month: string, long?: boolean) => new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1).toLocaleDateString(undefined, { month: long ? "long" : "short", year: "numeric" });
  const busiest = months.reduce((best, month) => (month.mentions > best.mentions ? month : best), months[0]);
  const first = months[0];
  const last = months[months.length - 1];
  const summary =
    months.length === 1
      ? `${first.mentions === 1 ? "Once" : `${first.mentions} times`} in ${name(first.month, true)}.`
      : `From ${name(first.month, true)} to ${name(last.month, true)}, most in ${name(busiest.month, true)}.`;

  return (
    <View accessible accessibilityLabel={summary} testID="months">
      <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 3, height: 48, borderBottomWidth: 1, borderColor: colors.line }}>
        {months.map((month) => (
          <View key={month.month} style={{ flex: 1, maxWidth: 20, height: month.mentions === 0 ? 0 : Math.max(3, Math.round((month.mentions / most) * 46)), backgroundColor: colors.ink, borderTopLeftRadius: 2, borderTopRightRadius: 2 }} />
        ))}
      </View>
      <T variant="small" soft style={{ marginTop: 6 }}>
        {summary}
      </T>
    </View>
  );
}

function EditEntity({ entity, onSave, onCancel }: { entity: Entity; onSave(body: UpdateEntityRequest): Promise<void>; onCancel(): void }) {
  const [name, setName] = useState(entity.name);
  const [kind, setKind] = useState<EntityKind>(entity.kind);
  const [relation, setRelation] = useState(entity.relation ?? "");
  const [aliases, setAliases] = useState(entity.aliases.join(", "));
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    await onSave({
      name: name.trim(),
      kind,
      relation: kind === "person" ? relation.trim() || null : null,
      aliases: aliases
        .split(",")
        .map((alias) => alias.trim())
        .filter(Boolean),
    });
    setBusy(false);
  }

  return (
    <View style={{ gap: 14 }}>
      <Field label="Name" value={name} onChangeText={setName} />
      {kind === "person" && <Field label="Who they are to you" value={relation} onChangeText={setRelation} autoCapitalize="none" hint="For example: sister, landlord, friend from school." />}
      <Field label="Other names you use" value={aliases} onChangeText={setAliases} autoCapitalize="none" hint="Separated by commas." />
      <View style={{ marginLeft: -10 }}>
        <Choices small label="What this is" options={KIND_CHOICES.map((choice) => ({ value: choice.value, label: KIND_WORDS[choice.value] }))} value={kind} onChange={setKind} />
      </View>
      <T variant="small" soft>
        What you set here is kept as you wrote it, whatever later entries call them.
      </T>
      <Row>
        <Button label="Save" disabled={busy || !name.trim()} onPress={() => void save()} />
        <Button quiet label="Cancel" onPress={onCancel} />
      </Row>
    </View>
  );
}

function MergeEntity({ entity, onMerged, onCancel }: { entity: Entity; onMerged(survivor: Entity): void; onCancel(): void }) {
  const { colors } = useTheme();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Entity[] | null>(null);
  const [into, setInto] = useState<Entity | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const text = query.trim();
        const list = await api<EntityList>(`/api/entities?kind=${entity.kind}${text ? `&q=${encodeURIComponent(text)}` : ""}`);
        if (cancelled) return;
        setFound(list.entities.filter((other) => other.id !== entity.id));
        setProblem(null);
      } catch (error) {
        if (!cancelled) setProblem(failureText(error));
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, entity.id, entity.kind]);

  async function merge() {
    if (!into) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await api<{ entity: Entity }>(`/api/entities/${entity.id}/merge`, { method: "POST", body: { into_id: into.id } satisfies MergeEntityRequest });
      onMerged(result.entity);
    } catch (error) {
      setProblem(failureText(error));
      setBusy(false);
    }
  }

  return (
    <View style={{ gap: 14 }}>
      {into ? (
        <>
          <T testID="merge-statement">
            Everything you have said about {entity.name} will be filed under {into.name}, and "{entity.name}" becomes another name for {into.name}. Nothing is deleted.
          </T>
          <Row>
            <Button label={`Merge into ${into.name}`} disabled={busy} onPress={() => void merge()} />
            <Button quiet label="Pick someone else" onPress={() => setInto(null)} />
            <LinkText label="Cancel" onPress={onCancel} />
          </Row>
        </>
      ) : (
        <>
          <Field label={`${entity.name} is the same as`} placeholder="Find by name" autoCapitalize="none" autoCorrect={false} autoFocus value={query} onChangeText={setQuery} />
          <View>
            {found?.length === 0 && (
              <T variant="small" soft>
                {query.trim() ? `Nothing else here is called "${query.trim()}".` : "There is nothing else here to merge with."}
              </T>
            )}
            {found?.slice(0, 8).map((other, index) => (
              <Pressable
                key={other.id}
                accessibilityRole="button"
                accessibilityLabel={`The same as ${other.name}`}
                testID="merge-candidate"
                onPress={() => setInto(other)}
                style={({ pressed }) => ({ paddingVertical: 10, borderTopWidth: index === 0 ? 0 : 1, borderStyle: "dashed", borderColor: colors.line, opacity: pressed ? 0.7 : 1 })}
              >
                <T weight="medium">{other.name}</T>
                <T variant="small" soft>
                  {other.relation ? `${capitalise(other.relation)}. ` : ""}
                  {seenText(other)}
                </T>
              </Pressable>
            ))}
          </View>
          <Button quiet label="Cancel" onPress={onCancel} />
        </>
      )}
      {problem && (
        <T variant="small" weight="semibold" color={colors.alert} accessibilityRole="alert">
          {problem}
        </T>
      )}
    </View>
  );
}
