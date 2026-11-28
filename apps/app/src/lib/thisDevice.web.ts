// What only a particular device can do. In the browser: downloading the
// export. Native push belongs to the phone and is absent here.

export const pushAvailable = false;

export async function pushEnabled(): Promise<boolean> {
  return false;
}

export async function enablePush(): Promise<"enabled" | "denied" | "unavailable"> {
  return "unavailable";
}

/** The browser follows the link with the session cookie and saves the zip itself. */
export async function exportEverything(): Promise<void> {
  const link = document.createElement("a");
  link.href = "/api/export";
  link.download = "";
  document.body.appendChild(link);
  link.click();
  link.remove();
}
