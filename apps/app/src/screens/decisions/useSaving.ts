import { useRef, useState } from "react";
import { failureText } from "../SuggestionBlock";

/** Sends one change at a time: a second press while the first is on its way does nothing. */
export function useSaving() {
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function save<T>(send: () => Promise<T>, saved: (result: T) => void): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const result = await send();
      setProblem(null);
      saved(result);
    } catch (error) {
      setProblem(failureText(error));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return { busy, problem, setProblem, save };
}
