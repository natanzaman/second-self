import type { NewAuthenticatorResponse } from "@second-self/shared";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { ApiError, describe, startNewAuthenticator } from "../lib/api";
import { codesUnsaved, confirmSwitch, keepNotifications, setCodesUnsaved, watchCodesUnsaved } from "../lib/newAuthenticator";
import { size } from "../theme";
import { Button, Field, LinkText, Notice, Row } from "../ui/controls";
import { Enrollment } from "../ui/Enrollment";
import { RecoveryCodes } from "../ui/RecoveryCodes";
import { T } from "../ui/Text";

// Setting up a new authenticator app with the password and a recovery code,
// for a lost phone. The sign-in screen and Settings both show it.

const otpStyle = { fontSize: size.h2, letterSpacing: 7, textAlign: "center" as const };

export type NewAuthenticatorFlow = ReturnType<typeof useNewAuthenticator>;

/** Where the setup stands. Apart from what shows it, so it outlives a section being closed. */
export function useNewAuthenticator(initial: { email: string; password?: string; recoveryCode?: string }) {
  const [typedEmail, setEmail] = useState<string | null>(null);
  const [password, setPassword] = useState(initial.password ?? "");
  const [recoveryCode, setRecoveryCode] = useState(initial.recoveryCode ?? "");
  const [started, setStarted] = useState<NewAuthenticatorResponse | null>(null);
  const [otp, setOtp] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // A confirm whose reply never came may have gone through all the same.
  const [unsure, setUnsure] = useState(false);
  const [notedBefore, setNotedBefore] = useState(false);
  // Notifications were on here and could not be registered again after the switch.
  const [pushLost, setPushLost] = useState(false);
  const email = typedEmail ?? initial.email;

  async function run(action: () => Promise<void>, failed: (error: unknown) => void) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      failed(error);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setPassword("");
    setRecoveryCode("");
    setStarted(null);
    setOtp("");
    setCodes(null);
    setPushLost(false);
    setProblem(null);
    setUnsure(false);
  }

  const start = () =>
    void run(
      async () => {
        setStarted(await startNewAuthenticator({ email, password, recovery_code: recoveryCode }));
        setOtp("");
        setUnsure(false);
        setNotedBefore(await codesUnsaved());
      },
      (error) => {
        // The server's words for this ask for the app's code, which is what was lost.
        const guarded = error instanceof ApiError && error.code === "guarded";
        setProblem(guarded ? "There have been many wrong attempts lately. Check the password and the recovery code, and try again." : describe(error));
      },
    );

  const confirm = () =>
    void run(
      async () => {
        const result = await confirmSwitch({ reset_id: started!.reset_id, otp }, { unsure, notedBefore });
        if (!("codes" in result)) {
          setOtp("");
          setUnsure(result.unsure);
          setProblem(result.problem);
          if (result.startAgain) setStarted(null);
          return;
        }
        setCodes(result.codes);
        setPassword("");
        setRecoveryCode("");
        setStarted(null);
        void keepNotifications().then((kept) => setPushLost(!kept));
      },
      (error) => setProblem(describe(error)),
    );

  return { email, setEmail, password, setPassword, recoveryCode, setRecoveryCode, started, otp, setOtp, codes, pushLost, busy, problem, start, confirm, reset };
}

/** Shown while new recovery codes were made and never marked as saved, on this device. */
export function UnsavedCodesNotice({ children }: { children: string }) {
  const [unsaved, setUnsaved] = useState(false);
  useEffect(() => {
    const read = () => void codesUnsaved().then(setUnsaved);
    read();
    return watchCodesUnsaved(read);
  }, []);
  if (!unsaved) return null;
  return (
    <View testID="codes-unsaved">
      <Notice>
        <T variant="small">{children}</T>
      </Notice>
    </View>
  );
}

export function NewAuthenticator({ flow, askEmail, onSaved }: { flow: NewAuthenticatorFlow; askEmail?: boolean; onSaved: () => void }) {
  const { codes, started } = flow;

  if (codes) {
    return (
      <>
        <T>
          The new authenticator app is in place. These are your new recovery codes: each signs you in once if you lose your phone. They are shown only now.
          The old codes no longer work.
        </T>
        <RecoveryCodes codes={codes} />
        {flow.pushLost && (
          <T variant="small" soft>
            Reminders to this device could not be turned on again. In Settings, turn them off and on.
          </T>
        )}
        <Row>
          <Button
            label="I've saved them"
            onPress={() => {
              void setCodesUnsaved(false);
              onSaved();
            }}
          />
          <LinkText label="Copy the codes" onPress={() => void Clipboard.setStringAsync(codes.join("\n"))} />
        </Row>
      </>
    );
  }

  const problem = flow.problem && (
    <Notice problem>
      <T>{flow.problem}</T>
    </Notice>
  );

  if (started) {
    return (
      <>
        <T>Scan this with the new authenticator app, then enter the six-digit code it shows.</T>
        <Enrollment svg={started.qr_svg} secret={started.secret} />
        <Field
          key="otp"
          label="Code from the new app"
          value={flow.otp}
          onChangeText={flow.setOtp}
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={7}
          inputStyle={otpStyle}
          returnKeyType="go"
          onSubmitEditing={flow.confirm}
        />
        <T variant="small" soft>
          Once you confirm, the old authenticator app and the old recovery codes stop working, and every other device is signed out.
        </T>
        {problem}
        <Row>
          <Button label={flow.busy ? "Confirming" : "Confirm the new app"} disabled={flow.busy} onPress={flow.confirm} />
        </Row>
      </>
    );
  }

  return (
    <>
      <T variant="small" soft>
        For a lost or replaced phone. It takes your password and one of your recovery codes. Nothing changes until you enter a code from the new app.
      </T>
      <View style={{ gap: 16 }}>
        {askEmail && (
          <Field label="Email" value={flow.email} onChangeText={flow.setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="username" textContentType="username" />
        )}
        <Field label="Password" value={flow.password} onChangeText={flow.setPassword} secureTextEntry autoComplete="current-password" textContentType="password" />
        <Field
          key="recovery"
          label="Recovery code"
          value={flow.recoveryCode}
          onChangeText={flow.setRecoveryCode}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          returnKeyType="go"
          onSubmitEditing={flow.start}
        />
      </View>
      {problem}
      <Row>
        <Button label={flow.busy ? "Checking" : "Continue"} disabled={flow.busy} onPress={flow.start} />
      </Row>
    </>
  );
}
