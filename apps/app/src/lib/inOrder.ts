/**
 * For a question asked again and again (each time a screen is come back to),
 * whose answers can arrive in any order: an older answer never replaces a newer
 * one, and only the newest question's failure is told.
 */
export function inOrder() {
  let asked = 0;
  let shown = 0;
  return function settle<T>(request: Promise<T>, answered: (value: T) => void, failed: (error: unknown) => void = () => undefined): Promise<void> {
    const mine = ++asked;
    return request.then(
      (value) => {
        if (mine < shown) return;
        shown = mine;
        answered(value);
      },
      (error) => {
        if (mine === asked) failed(error);
      },
    );
  };
}
