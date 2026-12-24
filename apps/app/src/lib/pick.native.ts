import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import type { PickedFile } from "./pick.types";

export { kindOf, type PickedFile } from "./pick.types";

/** On the phone a file can come from Files or from the photo library. */
export const importSources: { id: "files" | "photos"; label: string }[] = [
  { id: "files", label: "Import from Files" },
  { id: "photos", label: "Import from Photos" },
];

const picked = (name: string, mime: string, uri: string, extra: Partial<PickedFile> = {}): PickedFile => ({
  name,
  mime,
  uri,
  text: () => new File(uri).text(),
  ...extra,
});

async function fromFiles(types: string[], multiple: boolean): Promise<PickedFile[]> {
  // Copied into the app's cache so it stays readable after the picker closes;
  // the outbox then moves it somewhere durable.
  const result = await DocumentPicker.getDocumentAsync({ type: types, multiple, copyToCacheDirectory: true });
  if (result.canceled) return [];
  return result.assets.map((asset) => picked(asset.name, asset.mimeType ?? "", asset.uri, { lastModified: asset.lastModified }));
}

async function fromPhotos(multiple: boolean): Promise<PickedFile[]> {
  // The system photo picker needs no library permission: the app only ever
  // sees what you choose.
  const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images", "videos"], allowsMultipleSelection: multiple, quality: 1 });
  if (result.canceled) return [];
  return result.assets.map((asset) => {
    const video = asset.type === "video";
    const name = asset.fileName ?? `${video ? "video" : "photo"}-${Date.now()}.${video ? "mov" : "jpg"}`;
    return picked(name, asset.mimeType ?? (video ? "video/quicktime" : "image/jpeg"), asset.uri, { durationMs: asset.duration ?? undefined });
  });
}

export function pickImport(source: "files" | "photos" = "files"): Promise<PickedFile[]> {
  return source === "photos" ? fromPhotos(true) : fromFiles(["audio/*", "video/*", "image/*", "text/*"], true);
}

/** Pages are photographed with the in-app camera on the phone (see PagePanel.native.tsx). */
export function photographPages(): Promise<PickedFile[]> {
  return fromPhotos(true);
}

export function pickAddition(): Promise<PickedFile[]> {
  return fromFiles(["audio/*", "video/*", "image/*"], false);
}

/** An exported journal: one zip. The copy in the cache is removed once it has been sent (dropPicked). */
export async function pickJournalZip(): Promise<PickedFile | null> {
  return (await fromFiles(["application/zip"], false))[0] ?? null;
}
