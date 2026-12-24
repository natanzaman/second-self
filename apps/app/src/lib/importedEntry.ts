import type { Entry, EntryInput, ImportedFrom, ImportSource, InputKind } from "@second-self/shared";

// What the app says about an entry that came from an old journal. No model
// reads its originals until the owner asks ("off"), and its pictures are never
// read as handwriting, so nothing may claim to be under way when it is not.

const INPUT_NAMES: Record<InputKind, string> = { text: "Written", audio: "Recording", image: "Page", video: "Film" };
const DOING: Record<InputKind, string> = { text: "Reading", audio: "Transcribing", image: "Reading the page", video: "Transcribing" };
const NOT_READING = "Getting ready";

export const SOURCE_NAMES: Record<ImportSource, string> = { day_one: "Day One", apple_journal: "Apple Journal" };

type Mode = Pick<Entry, "ai">;
type Underway = Pick<Entry, "ai" | "status">;

/** Whether models read less of this entry than of one captured here. */
export function heldBack({ ai }: Mode): boolean {
  return ai === "off" || ai === "quiet";
}

const processing = ({ status }: Pick<Entry, "status">) => status === "saved" || status === "processing";

/** A picture that came with an imported entry, rather than a page photographed to be read. */
export function isPhoto(entry: Mode, input: Pick<EntryInput, "kind" | "role">): boolean {
  return heldBack(entry) && input.kind === "image" && input.role === "original";
}

export interface InputWords {
  name: string;
  /** What is being done to it now, shown as working. */
  working: string | null;
  /** Said quietly in place of the text it does not have. */
  note: string | null;
}

/** How one input is named, and what stands where its text would be. */
export function inputWords(entry: Underway, input: Pick<EntryInput, "kind" | "role" | "status" | "transcript">): InputWords {
  const usual = { name: INPUT_NAMES[input.kind], working: DOING[input.kind], note: null };
  if (input.transcript || input.status === "failed") return { ...usual, working: null };
  if (!heldBack(entry) || input.role === "addition") return usual;
  if (input.kind === "image") return { name: "Photo", working: null, note: null };
  if (input.kind === "text") return { ...usual, working: processing(entry) ? (entry.ai === "off" ? NOT_READING : usual.working) : null };
  if (processing(entry) && !(entry.ai === "off" && input.status === "stored")) return usual;
  return { ...usual, working: null, note: "Not transcribed." };
}

/** What is being done to an entry that is not ready yet. */
export function entryDoing(entry: Pick<Entry, "ai" | "kind"> & { inputs: Pick<EntryInput, "kind" | "role" | "status">[] }): string {
  if (!heldBack(entry)) return entry.kind === "photo" ? DOING.image : entry.kind === "text" ? DOING.text : DOING.audio;
  const next = entry.inputs.find((input) => {
    if (input.kind === "text" || (input.status !== "stored" && input.status !== "processing")) return false;
    return input.role === "addition" || (entry.ai === "quiet" && input.kind !== "image");
  });
  if (next) return DOING[next.kind];
  return entry.ai === "off" ? NOT_READING : DOING.text;
}

/** "From Day One. Lisbon, Portugal. Tagged travel, food. Starred. Could not come in: map.pdf." */
export function cameFrom({ source, place, tags, starred, left_out }: ImportedFrom): string {
  return [
    `From ${SOURCE_NAMES[source]}`,
    place?.trim(),
    tags.length > 0 && `Tagged ${tags.join(", ")}`,
    starred && "Starred",
    left_out.length > 0 && `Could not come in: ${left_out.join(", ")}`,
  ]
    .filter(Boolean)
    .map((part) => `${String(part).replace(/\.$/, "")}.`)
    .join(" ");
}

/** What becomes of something added to this entry. */
export function additionLine({ ai }: Mode): string {
  return ai === "off"
    ? "Notes are kept with this entry. Recordings, films and pages you add are turned into text, but AI doesn't look for people or plans in any of it."
    : "Anything you add is read together with the original, as context.";
}

/** The import page, at one import when given. A plain string: cast it to Href where it is opened. */
export function importPath(id?: number): string {
  return id === undefined ? "/import" : `/import?id=${id}`;
}
