import type { ImportEstimate, JournalImport, ReadImportRequest } from "@second-self/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { api, OfflineError } from "../../lib/api";
import { aboutDollars, defaultLimit, defaultYears, dollars, dollarsDown, entriesText, limitProblem, readLimit, selection } from "../../lib/imports";
import { Button, Field, LinkText, Notice } from "../../ui/controls";
import { Section } from "../../ui/Shell";
import { T } from "../../ui/Text";
import { Problem, Progress, YearRow } from "./parts";

interface Props {
  one: JournalImport;
  busy: boolean;
  /** Settles once it is answered, whichever way it went. */
  post(what: "read" | "read/pause", body?: ReadImportRequest): Promise<void>;
}

/** The second, paid step: how far it has got, and the choice of what to read next. */
export function ReadWithAi({ one, busy, post }: Props) {
  const { reading } = one;
  const running = reading?.state === "reading";
  const [estimate, setEstimate] = useState<ImportEstimate | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Null until he changes them: the offer then follows the estimate.
  const [picked, setPicked] = useState<number[] | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const ticket = useRef(0);

  const load = useCallback(async () => {
    const mine = ++ticket.current;
    try {
      const answer = await api<ImportEstimate>(`/api/imports/${one.id}/estimate`);
      if (mine !== ticket.current) return;
      setEstimate(answer);
      setProblem(null);
    } catch (error) {
      if (mine === ticket.current) setProblem(error instanceof OfflineError ? "No connection. What it would cost will load when you're back online." : "What it would cost couldn't be worked out.");
    }
  }, [one.id]);

  // Whatever has been saved or read since changes what is left to read, and its price.
  useEffect(() => {
    if (!running) void load();
    return () => void (ticket.current += 1);
  }, [load, running, reading?.state, reading?.read, reading?.failed, one.saved]);

  // Once it has started, what he chose has been used: the next choice starts fresh. A refused one is kept.
  useEffect(() => {
    if (!running) return;
    setPicked(null);
    setTyped(null);
  }, [running]);

  async function start(years: number[], limit_usd: number) {
    await post("read", { years, limit_usd });
    void load(); // when it was refused, what is left of the budget may have changed
  }

  const nothingLeft = !!estimate && estimate.years.length === 0;
  if (nothingLeft && !reading) return null;

  return (
    <Section title="Read them with AI">
      <View style={{ gap: 16 }}>
        {reading && (
          <View style={{ gap: 12 }}>
            {reading.state === "done" ? (
              <T testID="import-read-count">{`${entriesText(reading.read)} read, ${dollars(reading.spent_usd)} spent.`}</T>
            ) : (
              <Progress done={reading.read} of={reading.of} label="Read with AI" testID="import-read-count">
                {`${reading.read.toLocaleString()} of ${reading.of.toLocaleString()} read`}
              </Progress>
            )}
            {reading.state !== "done" && <T variant="small" soft testID="import-read-spent">{`${dollars(reading.spent_usd)} of ${dollars(reading.limit_usd)} spent`}</T>}
            {reading.failed > 0 && <T variant="small" testID="import-read-failed">{`${entriesText(reading.failed)} couldn't be read, but nothing is lost.`}</T>}
            {reading.state === "done" && reading.detail && (
              <T variant="small" soft testID="import-read-note">
                {reading.detail}
              </T>
            )}
            {reading.state === "paused" && (
              <Notice>
                <T variant="small" testID="import-read-paused">
                  {`Paused. ${reading.detail ?? ""}`.trim()}
                </T>
              </Notice>
            )}
            {running && (
              <>
                <T variant="small" soft>
                  You can leave this page. It carries on by itself.
                </T>
                <Button quiet label="Pause" testID="import-pause" disabled={busy} onPress={() => void post("read/pause")} />
              </>
            )}
          </View>
        )}

        {!running && !nothingLeft && (
          <>
            {!reading && (
              <View style={{ gap: 10 }}>
                <T>It finds the people and places in them, splits and names the moments, lets you search by meaning, and turns recordings into text.</T>
                <T>It never suggests tasks or reminders from old entries, ticks tracks, or reads photos.</T>
              </View>
            )}
            {problem && (
              <Notice>
                <T variant="small">
                  {problem} <LinkText variant="small" label="Try again" onPress={() => void load()} />
                </T>
              </Notice>
            )}
            {estimate && !estimate.available && (
              <Notice>
                <T variant="small" testID="import-read-unavailable">
                  {estimate.reason ?? "This can't be offered right now."}
                </T>
              </Notice>
            )}
            {estimate?.available && <Choice estimate={estimate} picked={picked} typed={typed} busy={busy} onPick={setPicked} onType={setTyped} onRead={(years, limit) => void start(years, limit)} />}
          </>
        )}
      </View>
    </Section>
  );
}

interface ChoiceProps {
  estimate: ImportEstimate;
  picked: number[] | null;
  typed: string | null;
  busy: boolean;
  onPick(years: number[]): void;
  onType(text: string): void;
  onRead(years: number[], limit: number): void;
}

function Choice({ estimate, picked, typed, busy, onPick, onType, onRead }: ChoiceProps) {
  const left = estimate.month_left_usd;
  const years = picked ?? defaultYears(estimate.years, left);
  const chosen = selection(estimate.years, years);
  const offered = defaultLimit(chosen.estimate, left);
  const limit = typed === null ? offered : readLimit(typed);
  const wrong = limitProblem(limit, left);
  const spent = left !== null && left <= 0;

  return (
    <View style={{ gap: 16 }}>
      <View accessibilityLabel="Years to read">
        {estimate.years.map((one) => (
          <YearRow
            key={one.year}
            year={one.year}
            detail={`${entriesText(one.entries)}, ${aboutDollars(one.estimate_usd)}`}
            on={years.includes(one.year)}
            disabled={busy}
            onPress={() => onPick(years.includes(one.year) ? years.filter((year) => year !== one.year) : [...years, one.year])}
          />
        ))}
      </View>
      <T testID="import-estimate">{chosen.entries > 0 ? `${entriesText(chosen.entries)}, ${aboutDollars(chosen.estimate)}` : "Choose at least one year."}</T>
      {!spent && (
        <Field
          label="Limit in dollars"
          testID="import-limit"
          keyboardType="decimal-pad"
          editable={!busy}
          value={typed ?? (Number.isInteger(offered) ? String(offered) : offered.toFixed(2))}
          onChangeText={onType}
          inputStyle={{ maxWidth: 160 }}
        />
      )}
      {wrong ? (
        <Problem testID="import-limit-problem">{wrong}</Problem>
      ) : (
        limit !== null && chosen.estimate > limit && <T variant="small" testID="import-limit-short">This limit is under the estimate, so it may stop before all of them are read.</T>
      )}
      <Button
        label={limit !== null && !wrong ? `Read ${entriesText(chosen.entries)}, up to ${dollars(limit)}` : `Read ${entriesText(chosen.entries)}`}
        testID="import-read"
        disabled={busy || !!wrong || chosen.entries === 0}
        onPress={() => limit !== null && onRead(chosen.years, limit)}
      />
      <T variant="small" soft testID="import-read-promise">
        {`It stops by itself at the limit. This counts toward your monthly AI budget${left === null ? "." : `; ${dollarsDown(left)} of it is left.`}`}
      </T>
    </View>
  );
}
