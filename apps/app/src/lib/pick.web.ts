import type { PickedFile } from "./pick.types";

export { kindOf, type PickedFile } from "./pick.types";

const IMPORTABLE = "audio/*,video/*,image/*,text/plain,.txt,.md,.m4a,.mp3,.wav,.webm,.ogg,.mp4,.mov";

/** The browser has one place to pick from. */
export const importSources: { id: "files" | "photos"; label: string }[] = [{ id: "files", label: "Import a file you already have" }];

function open(options: { accept: string; multiple?: boolean; capture?: string }): Promise<PickedFile[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = options.accept;
    input.multiple = !!options.multiple;
    if (options.capture) input.setAttribute("capture", options.capture);
    input.hidden = true;
    input.dataset.purpose = options.capture ? "camera" : "import";
    document.body.appendChild(input);

    const finish = (files: File[]) => {
      input.remove();
      resolve(
        files.map((file) => ({
          name: file.name,
          mime: file.type,
          lastModified: file.lastModified,
          blob: file,
          text: () => file.text(),
        })),
      );
    };
    input.addEventListener("change", () => finish(Array.from(input.files ?? [])));
    input.addEventListener("cancel", () => finish([]));
    input.click();
  });
}

export function pickImport(_source: "files" | "photos" = "files"): Promise<PickedFile[]> {
  return open({ accept: IMPORTABLE, multiple: true });
}

/** Opens the phone's camera when the browser has one, otherwise a file chooser. */
export function photographPages(): Promise<PickedFile[]> {
  return open({ accept: "image/*", multiple: true, capture: "environment" });
}

/** Something to add to an existing session. */
export function pickAddition(): Promise<PickedFile[]> {
  return open({ accept: "audio/*,video/*,image/*" });
}

/** An exported journal: one zip. */
export async function pickJournalZip(): Promise<PickedFile | null> {
  return (await open({ accept: ".zip,application/zip,application/x-zip-compressed" }))[0] ?? null;
}
