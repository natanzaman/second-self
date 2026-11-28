import type { SetupRequest, SetupResponse } from "@second-self/shared";
import * as Clipboard from "expo-clipboard";
import { useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, ApiError, confirmSetup, OfflineError, signIn } from "../lib/api";
import { useSession } from "../session";
import { fonts, size, space, useTheme } from "../theme";
import { Button, Field, LinkText, Notice, Row } from "../ui/controls";
import { QrCode } from "../ui/QrCode";
import { T } from "../ui/Text";

function describe(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof OfflineError) return "Can't reach the journal. Check your connection and try again.";
  return "Something went wrong. Try again.";
}

function AuthFrame({ title, children }: { title: string; children: ReactNode }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.paper }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          width: "100%",
          maxWidth: 416,
          alignSelf: "center",
          paddingHorizontal: space.gutter,
          paddingTop: insets.top + 32,
          paddingBottom: insets.bottom + 32,
          gap: 24,
        }}
      >
        <T accessibilityRole="header" style={{ fontFamily: fonts.bold, fontSize: size.display, lineHeight: size.display, letterSpacing: -1.5 }}>
          {title}
        </T>
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function Problem({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <Notice problem>
      <T>{text}</T>
    </Notice>
  );
}

const otpStyle = { fontSize: size.h2, letterSpacing: 7, textAlign: "center" as const };

export function SignIn() {
  const session = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"password" | "code" | "recovery">("password");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await signIn({
        email,
        password,
        otp: step === "code" ? code : undefined,
        recovery_code: step === "recovery" ? code : undefined,
      });
      await session.refresh();
    } catch (error) {
      if (error instanceof ApiError && error.code === "otp_required") {
        setStep("code");
      } else {
        setProblem(describe(error));
        if (step !== "password") setCode("");
      }
    } finally {
      setBusy(false);
    }
  }

  const swap = (next: "code" | "recovery") => {
    setStep(next);
    setCode("");
    setProblem(null);
  };

  return (
    <AuthFrame title="Second Self">
      {step === "password" ? (
        <View style={{ gap: 16 }}>
          <Field label="Email" value={email} onChangeText={setEmail} autoFocus autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="username" textContentType="username" returnKeyType="next" />
          <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" textContentType="password" returnKeyType="go" onSubmitEditing={() => void submit()} />
        </View>
      ) : step === "code" ? (
        <Field
          key="code"
          label="Code from your authenticator app"
          value={code}
          onChangeText={setCode}
          autoFocus
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={7}
          inputStyle={otpStyle}
          returnKeyType="go"
          onSubmitEditing={() => void submit()}
        />
      ) : (
        <Field key="recovery" label="Recovery code" value={code} onChangeText={setCode} autoFocus autoCapitalize="none" autoCorrect={false} autoComplete="off" returnKeyType="go" onSubmitEditing={() => void submit()} />
      )}

      <Problem text={problem} />

      <Row>
        <Button label={step === "password" ? "Continue" : "Sign in"} disabled={busy} onPress={() => void submit()} />
        {step === "code" && <LinkText label="Use a recovery code" onPress={() => swap("recovery")} />}
        {step === "recovery" && <LinkText label="Use the app code" onPress={() => swap("code")} />}
      </Row>
    </AuthFrame>
  );
}

export function SetUp() {
  const session = useSession();
  const { colors } = useTheme();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [enrollment, setEnrollment] = useState<SetupResponse | null>(null);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (error) {
      setProblem(describe(error));
    } finally {
      setBusy(false);
    }
  }

  const createAccount = () =>
    void run(async () => {
      const body: SetupRequest = { email, password, setup_token: token || undefined };
      setEnrollment(await api<SetupResponse>("/api/setup", { method: "POST", body }));
    });

  const confirm = () =>
    void run(async () => {
      const result = await confirmSetup({ otp: code, setup_id: enrollment?.setup_id });
      setRecoveryCodes(result.recovery_codes);
    });

  if (recoveryCodes) {
    return (
      <AuthFrame title="Keep these somewhere safe">
        <T>
          Each recovery code signs you in once if you lose your phone. They are shown only now. Without your authenticator app or one of these codes, the
          journal cannot be opened.
        </T>
        <View accessibilityRole="list" style={{ flexDirection: "row", flexWrap: "wrap", padding: 16, rowGap: 6, borderRadius: 10, backgroundColor: colors.paperRaised, borderWidth: 1.5, borderColor: colors.line }}>
          {recoveryCodes.map((recovery) => (
            <T key={recovery} selectable weight="semibold" style={{ width: "50%", letterSpacing: 0.6 }}>
              {recovery}
            </T>
          ))}
        </View>
        <Row>
          <Button label="I've saved them" onPress={() => void session.refresh()} />
          <LinkText label="Copy the codes" onPress={() => void Clipboard.setStringAsync(recoveryCodes.join("\n"))} />
        </Row>
      </AuthFrame>
    );
  }

  if (enrollment) {
    return (
      <AuthFrame title="Add the second factor">
        <T>Scan this with an authenticator app, then enter the six-digit code it shows.</T>
        <QrCode svg={enrollment.qr_svg} />
        <T variant="small" soft>
          Can't scan? Enter this key by hand:{" "}
          <T variant="small" weight="bold" selectable testID="otp-secret">
            {enrollment.secret}
          </T>
        </T>
        <Field
          label="Code from the app"
          value={code}
          onChangeText={setCode}
          autoFocus
          keyboardType="number-pad"
          autoComplete="one-time-code"
          textContentType="oneTimeCode"
          maxLength={7}
          inputStyle={otpStyle}
          returnKeyType="go"
          onSubmitEditing={confirm}
        />
        <Problem text={problem} />
        <Row>
          <Button label="Confirm the code" disabled={busy} onPress={confirm} />
        </Row>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="Second Self">
      <T>This journal has no owner yet. Create the one account it will ever have.</T>
      <View style={{ gap: 16 }}>
        <Field label="Email" value={email} onChangeText={setEmail} autoFocus autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="username" textContentType="username" />
        <Field label="Password" hint="At least 12 characters." value={password} onChangeText={setPassword} secureTextEntry autoComplete="new-password" textContentType="newPassword" />
        {session.setupTokenRequired && (
          <Field label="Setup token" hint="The SETUP_TOKEN value set on the server." value={token} onChangeText={setToken} secureTextEntry autoComplete="off" autoCapitalize="none" />
        )}
      </View>
      <Problem text={problem} />
      <Row>
        <Button label="Create account" disabled={busy} onPress={createAccount} />
      </Row>
    </AuthFrame>
  );
}

/** Shown by a phone build that was made without an API address. */
export function NotConfigured() {
  return (
    <AuthFrame title="Second Self">
      <Notice problem>
        <T>This build doesn't know where your journal is. Build it again with EXPO_PUBLIC_API_URL set to the journal's address.</T>
      </Notice>
    </AuthFrame>
  );
}
