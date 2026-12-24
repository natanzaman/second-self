import { useRef, useState } from "react";
import { enqueue, newId } from "../../lib/outbox";
import { photographPages, type PickedFile } from "../../lib/pick";
import { useTheme } from "../../theme";
import { LinkText } from "../../ui/controls";
import { InkTrace } from "../../ui/InkTrace";
import { CameraGlyph, CheckGlyph, Key } from "../../ui/Key";
import { PageThumbs } from "./PageThumbs";
import { Hint, KeyArea, Stage, type PanelProps } from "./parts";

/** Pages in the browser: the phone's camera through a file input, or any image file. */
export function PagePanel({ date, ways, onProblem }: PanelProps) {
  const { colors } = useTheme();
  const [pages, setPages] = useState<PickedFile[]>([]);
  // State changes only after a render; the ref stops a second tap at once.
  const sending = useRef(false);

  async function add() {
    const added = await photographPages();
    setPages((list) => [...list, ...added]);
  }

  async function save() {
    if (pages.length === 0 || sending.current) return;
    sending.current = true;
    onProblem(null);
    try {
      await enqueue(
        { id: newId(), kind: "photo", origin: "live", occurredOn: date, occurredAt: new Date().toISOString() },
        pages.map((page) => ({ kind: "image" as const, mime: page.mime || "image/jpeg", name: page.name, blob: page.blob })),
      );
      // A page added while this was saving stays for the next entry.
      setPages((list) => list.filter((page) => !pages.includes(page)));
    } catch {
      onProblem("Couldn't save this on the device. Your pages are still here. Try again.");
    } finally {
      sending.current = false;
    }
  }

  const label = pages.length === 0 ? "Photograph a page" : `Save ${pages.length === 1 ? "page" : `${pages.length} pages`}`;

  return (
    <>
      <Stage>{pages.length > 0 ? <PageThumbs pages={pages} onRemove={(index) => setPages((list) => list.filter((_, i) => i !== index))} /> : <InkTrace />}</Stage>
      {ways}
      <KeyArea>
        <Key label={label} glyph={pages.length > 0 ? <CheckGlyph color={colors.paper} /> : <CameraGlyph color={colors.paper} />} onPress={() => void (pages.length > 0 ? save() : add())} />
        <Hint>
          {pages.length === 0 ? (
            "Photograph a page from your paper journal."
          ) : (
            <>
              {label} <LinkText label="Add another page" onPress={() => void add()} />
            </>
          )}
        </Hint>
      </KeyArea>
    </>
  );
}
