import type { SignedInSession } from "@second-self/shared";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { changePassword, describe, endOtherSessions, endSession, listSessions, newRecoveryCodes, OfflineError } from "../lib/api";
import { setCodesUnsaved } from "../lib/newAuthenticator";
import { useSession } from "../session";
import { size, useTheme } from "../theme";
import { confirm } from "../ui/confirm";
import { Button, Disclosure, Field, LinkText, Row } from "../ui/controls";
import { RecoveryCodes } from "../ui/RecoveryCodes";
import { Section } from "../ui/Shell";
import { T } from "../ui/Text";
import { NewAuthenticator, UnsavedCodesNotice, useNewAuthenticator, type NewAuthenticatorFlow } from "./NewAuthenticator";

// Keeping the account safe: which devices are signed in and signing any of
// them out, changing the password, making new recovery codes, and moving to a
// new authenticator app. For a lost or stolen phone: set up a new authenticator
// app here (which signs the phone out too), then change the password.

/** A short, plain name for a device from what it said it was when it signed in. */
function deviceName(session: SignedInSession): string {
  if (session.kind === "token") return "iPhone app";
  const agent = session.user_agent ?? "";
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "A browser";
  const system = /iPhone|iPad/.test(agent) ? "iPhone" : /Android/.test(agent) ? "Android" : /Mac OS X/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : null;
  return system ? `${browser} on ${system}` : browser;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

const otpStyle = { fontSize: size.h2, letterSpacing: 7 };

export function AccountSecurity() {
  const { colors } = useTheme();
  const session = useSession();
  // Held out here, so closing its section does not lose codes that are shown only once.
  const replacing = useNewAuthenticator({ email: session.email ?? "" });
  const [sessions, setSessions] = useState<SignedInSession[] | null>(null);
  const [loadProblem, setLoadProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Signing another device out takes a current code, so a stolen session cannot sign the owner out.
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const proof = () => (useRecovery ? { recovery_code: code } : { otp: code });

  const load = useCallback(async () => {
    try {
      setSessions((await listSessions()).sessions);
      setLoadProblem(null);
    } catch (error) {
      setLoadProblem(error instanceof OfflineError ? "No connection." : "Your devices couldn't be loaded.");
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  async function signOutOne(session: SignedInSession) {
    if (!(await confirm(`Sign out ${deviceName(session)}? It will need the password and a code to come back.`, "Sign out"))) return;
    setNotice(null);
    try {
      setSessions((await endSession(session.id, proof())).sessions);
      setCode("");
    } catch (error) {
      setNotice(describe(error));
      setCode("");
    }
  }

  async function signOutOthers() {
    if (!(await confirm("Sign out every other device? Each will need the password and a code to come back.", "Sign out"))) return;
    setNotice(null);
    try {
      setSessions((await endOtherSessions(proof())).sessions);
      setCode("");
    } catch (error) {
      setNotice(describe(error));
      setCode("");
    }
  }

  const others = sessions?.filter((session) => !session.current) ?? [];

  return (
    <Section title="Signed-in devices">
      {sessions === null ? (
        <T soft>{loadProblem ?? "Loading"}</T>
      ) : (
        <View style={{ gap: 12 }} testID="signed-in-devices">
          {sessions.map((session) => (
            <View key={session.id} testID="signed-in-device" style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 16 }}>
              <View style={{ flex: 1 }}>
                <T weight="medium">{deviceName(session)}</T>
                <T variant="small" soft>
                  {session.current ? "This device" : `Last used ${when(session.last_seen_at)}`}, signed in {when(session.created_at)}
                </T>
              </View>
              {!session.current && <LinkText label="Sign out" accessibilityLabel={`Sign out ${deviceName(session)}`} onPress={() => void signOutOne(session)} />}
            </View>
          ))}
          {others.length > 0 && (
            <View style={{ gap: 12, marginTop: 8 }}>
              {useRecovery ? (
                <Field key="recovery" label="Recovery code" hint="Needed to sign another device out." value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} autoComplete="off" />
              ) : (
                <Field
                  key="code"
                  label="Code from your authenticator app"
                  hint="Needed to sign another device out."
                  value={code}
                  onChangeText={setCode}
                  keyboardType="number-pad"
                  autoComplete="one-time-code"
                  textContentType="oneTimeCode"
                  maxLength={7}
                  inputStyle={otpStyle}
                />
              )}
              <Row>
                <Button quiet label="Sign out everywhere else" onPress={() => void signOutOthers()} />
                <LinkText
                  label={useRecovery ? "Use the app code" : "Use a recovery code"}
                  onPress={() => {
                    setUseRecovery(!useRecovery);
                    setCode("");
                  }}
                />
              </Row>
            </View>
          )}
        </View>
      )}
      {notice && (
        <T variant="small" weight="semibold" color={colors.record} accessibilityRole="alert" style={{ marginTop: 8 }}>
          {notice}
        </T>
      )}

      <View style={{ marginTop: 20 }}>
        <ChangePassword onChanged={() => void load()} />
        {/* Not while those codes are on screen, or on their way. */}
        {!replacing.codes && !replacing.busy && (
          <UnsavedCodesNotice>
            A new authenticator app may be in place without its new recovery codes having been saved. If you do not have them, make new ones here: the old ones may no longer work.
          </UnsavedCodesNotice>
        )}
        <NewRecoveryCodes />
        <ReplaceAuthenticator flow={replacing} onReplaced={() => void load()} />
      </View>
    </Section>
  );
}

function ChangePassword({ onChanged }: { onChanged: () => void }) {
  const session = useSession();
  const { colors } = useTheme();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setDone(null);
    try {
      const result = await changePassword({
        current_password: current,
        new_password: next,
        otp: useRecovery ? undefined : code,
        recovery_code: useRecovery ? code : undefined,
      });
      setCurrent("");
      setNext("");
      setCode("");
      setDone(
        result.sessions_ended === 0
          ? "Password changed."
          : `Password changed. ${result.sessions_ended === 1 ? "One other device was" : `${result.sessions_ended} other devices were`} signed out.`,
      );
      onChanged();
      if (useRecovery) void session.refresh(); // one fewer recovery code
    } catch (error) {
      setProblem(describe(error));
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Disclosure title="Change password">
      <View style={{ gap: 16, paddingTop: 14 }}>
        <Field label="Current password" value={current} onChangeText={setCurrent} secureTextEntry autoComplete="current-password" textContentType="password" />
        <Field label="New password" hint="At least 12 characters." value={next} onChangeText={setNext} secureTextEntry autoComplete="new-password" textContentType="newPassword" />
        {useRecovery ? (
          <Field key="recovery" label="Recovery code" value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} autoComplete="off" />
        ) : (
          <Field key="code" label="Code from your authenticator app" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={7} inputStyle={otpStyle} />
        )}
        <T variant="small" soft>
          Every other device is signed out once the password is changed.
        </T>
        <Row>
          <Button label={busy ? "Changing" : "Change password"} disabled={busy} onPress={() => void submit()} />
          <LinkText
            label={useRecovery ? "Use the app code" : "Use a recovery code"}
            onPress={() => {
              setUseRecovery(!useRecovery);
              setCode("");
            }}
          />
        </Row>
        {problem && (
          <T variant="small" weight="semibold" color={colors.record} accessibilityRole="alert">
            {problem}
          </T>
        )}
        {done && (
          <T variant="small" weight="semibold" testID="password-changed">
            {done}
          </T>
        )}
      </View>
    </Disclosure>
  );
}

function NewRecoveryCodes() {
  const session = useSession();
  const { colors } = useTheme();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      setCodes((await newRecoveryCodes({ otp: code })).recovery_codes);
      setCode("");
      void session.refresh();
    } catch (error) {
      setProblem(describe(error));
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Disclosure title="New recovery codes">
      <View style={{ gap: 16, paddingTop: 14 }}>
        {codes ? (
          <>
            <T>Each recovery code signs you in once if you lose your phone. They are shown only now. The old codes no longer work.</T>
            <RecoveryCodes codes={codes} />
            <Row>
              <Button
                label="I've saved them"
                onPress={() => {
                  void setCodesUnsaved(false);
                  setCodes(null);
                }}
              />
              <LinkText label="Copy the codes" onPress={() => void Clipboard.setStringAsync(codes.join("\n"))} />
            </Row>
          </>
        ) : (
          <>
            <T variant="small" soft>
              Makes a new set of recovery codes. The old ones stop working at once.
            </T>
            <Field label="Code from your authenticator app" value={code} onChangeText={setCode} keyboardType="number-pad" autoComplete="one-time-code" textContentType="oneTimeCode" maxLength={7} inputStyle={otpStyle} />
            <Row>
              <Button label={busy ? "Making them" : "Make new codes"} disabled={busy} onPress={() => void submit()} />
            </Row>
            {problem && (
              <T variant="small" weight="semibold" color={colors.record} accessibilityRole="alert">
                {problem}
              </T>
            )}
          </>
        )}
      </View>
    </Disclosure>
  );
}

function ReplaceAuthenticator({ flow, onReplaced }: { flow: NewAuthenticatorFlow; onReplaced: () => void }) {
  const session = useSession();
  return (
    <Disclosure title="New authenticator app">
      <View style={{ gap: 16, paddingTop: 14 }}>
        <NewAuthenticator
          flow={flow}
          onSaved={() => {
            flow.reset();
            onReplaced();
            void session.refresh();
          }}
        />
      </View>
    </Disclosure>
  );
}
