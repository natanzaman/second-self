// Small values kept in the browser. The web session itself is an httpOnly
// cookie the page cannot read, so there is no token to store here.

const key = (name: string) => `second-self:${name}`;

export async function getItem(name: string): Promise<string | null> {
  try {
    return localStorage.getItem(key(name));
  } catch {
    return null;
  }
}

export async function setItem(name: string, value: string): Promise<void> {
  try {
    localStorage.setItem(key(name), value);
  } catch {
    // Private windows and full storage must not break the screen that asked.
  }
}

export async function removeItem(name: string): Promise<void> {
  try {
    localStorage.removeItem(key(name));
  } catch {
    // Nothing to remove.
  }
}

export const tokens = {
  get: async (): Promise<string | null> => null,
  set: async (_token: string): Promise<void> => undefined,
  clear: async (): Promise<void> => undefined,
};
