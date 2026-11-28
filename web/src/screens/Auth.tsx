import { useState, type FormEvent } from "react";
import { api, ApiError, OfflineError } from "../lib/api";
import { useSession } from "../App";

function describe(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof OfflineError) return "Can't reach the journal. Check your connection and try again.";
  return "Something went wrong. Try again.";
}

export function SignIn() {
  const session = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"password" | "code" | "recovery">("password");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/session", {
        method: "POST",
        body: {
          email,
          password,
          otp: step === "code" ? code : undefined,
          recovery_code: step === "recovery" ? code : undefined,
        },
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

  return (
    <form className="auth" onSubmit={submit}>
      <h1>Second Self</h1>
      {step === "password" ? (
        <div className="stack">
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        </div>
      ) : (
        <div className="field">
          <label htmlFor="code">{step === "code" ? "Code from your authenticator app" : "Recovery code"}</label>
          {step === "code" ? (
            <input id="code" className="otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} required autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
          ) : (
            <input id="code" autoComplete="off" autoCapitalize="none" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
          )}
        </div>
      )}

      {problem && (
        <p className="notice problem" role="alert">
          {problem}
        </p>
      )}

      <div className="row">
        <button className="button" disabled={busy}>
          {step === "password" ? "Continue" : "Sign in"}
        </button>
        {step === "code" && (
          <button type="button" className="link" onClick={() => (setStep("recovery"), setCode(""), setProblem(null))}>
            Use a recovery code
          </button>
        )}
        {step === "recovery" && (
          <button type="button" className="link" onClick={() => (setStep("code"), setCode(""), setProblem(null))}>
            Use the app code
          </button>
        )}
      </div>
    </form>
  );
}

interface Enrollment {
  secret: string;
  otp_uri: string;
  qr_svg: string;
}

export function SetUp() {
  const session = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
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

  function createAccount(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      setEnrollment(await api<Enrollment>("/api/setup", { method: "POST", body: { email, password, setup_token: token || undefined } }));
    });
  }

  function confirm(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const result = await api<{ recovery_codes: string[] }>("/api/setup/confirm", { method: "POST", body: { otp: code } });
      setRecoveryCodes(result.recovery_codes);
    });
  }

  if (recoveryCodes) {
    return (
      <div className="auth">
        <h1>Keep these somewhere safe</h1>
        <p>
          Each recovery code signs you in once if you lose your phone. They are shown only now. Without your authenticator app or one of
          these codes, the journal cannot be opened.
        </p>
        <ul className="codes">
          {recoveryCodes.map((recovery) => (
            <li key={recovery}>{recovery}</li>
          ))}
        </ul>
        <div className="row">
          <button className="button" onClick={() => void session.refresh()}>
            I've saved them
          </button>
          <button className="link" onClick={() => void navigator.clipboard?.writeText(recoveryCodes.join("\n"))}>
            Copy the codes
          </button>
        </div>
      </div>
    );
  }

  if (enrollment) {
    return (
      <form className="auth" onSubmit={confirm}>
        <h1>Add the second factor</h1>
        <p>Scan this with an authenticator app, then enter the six-digit code it shows.</p>
        <div className="qr" dangerouslySetInnerHTML={{ __html: enrollment.qr_svg }} />
        <p className="small soft">
          Can't scan? Enter this key by hand: <strong>{enrollment.secret}</strong>
        </p>
        <div className="field">
          <label htmlFor="code">Code from the app</label>
          <input id="code" className="otp" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]*" maxLength={7} required autoFocus value={code} onChange={(e) => setCode(e.target.value)} />
        </div>
        {problem && (
          <p className="notice problem" role="alert">
            {problem}
          </p>
        )}
        <div className="row">
          <button className="button" disabled={busy}>
            Confirm the code
          </button>
        </div>
      </form>
    );
  }

  return (
    <form className="auth" onSubmit={createAccount}>
      <h1>Second Self</h1>
      <p>This journal has no owner yet. Create the one account it will ever have.</p>
      <div className="stack">
        <div className="field">
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="username" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" type="password" autoComplete="new-password" minLength={12} required value={password} onChange={(e) => setPassword(e.target.value)} />
          <span className="small soft">At least 12 characters.</span>
        </div>
        {session.setupTokenRequired && (
          <div className="field">
            <label htmlFor="token">Setup token</label>
            <input id="token" type="password" autoComplete="off" required value={token} onChange={(e) => setToken(e.target.value)} />
            <span className="small soft">The SETUP_TOKEN value set on the server.</span>
          </div>
        )}
      </div>
      {problem && (
        <p className="notice problem" role="alert">
          {problem}
        </p>
      )}
      <div className="row">
        <button className="button" disabled={busy}>
          Create account
        </button>
      </div>
    </form>
  );
}
