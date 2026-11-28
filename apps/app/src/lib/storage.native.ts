import * as SecureStore from "expo-secure-store";

// Small values kept on the phone. The session token lives in the Keychain; the
// same store holds a few unimportant flags so the app needs no second database.

const key = (name: string) => `secondself.${name.replace(/[^A-Za-z0-9._-]/g, "_")}`;

export async function getItem(name: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key(name));
  } catch {
    return null;
  }
}

export async function setItem(name: string, value: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(key(name), value);
  } catch {
    // A full or locked Keychain must not break the screen that asked.
  }
}

export async function removeItem(name: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key(name));
  } catch {
    // Nothing to remove.
  }
}

/** The bearer token for this phone's session. */
export const tokens = {
  get: () => getItem("session-token"),
  set: (token: string) => setItem("session-token", token),
  clear: () => removeItem("session-token"),
};
