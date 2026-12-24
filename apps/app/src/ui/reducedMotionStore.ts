// Whether the phone or browser asks for reduced motion, in one place. Kept free of
// React Native so it can be tested without a phone; InkTrace.tsx feeds it from the
// system's setting, through one listener for the whole app.

let reduced = false;
const callbacks = new Set<() => void>();

/** The last known answer; false until the system has given one. */
export function getReduced(): boolean {
  return reduced;
}

export function setReduced(value: boolean): void {
  if (value === reduced) return;
  reduced = value;
  callbacks.forEach((callback) => callback());
}

/** Calls back each time the setting changes, until the function it returns is called. */
export function subscribe(callback: () => void): () => void {
  callbacks.add(callback);
  return () => void callbacks.delete(callback);
}
