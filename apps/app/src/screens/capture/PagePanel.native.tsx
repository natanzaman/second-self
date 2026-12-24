import { CameraView, useCameraPermissions } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { enqueue, newId } from "../../lib/outbox";
import type { PickedFile } from "../../lib/pick";
import { space, useTheme } from "../../theme";
import { LinkText } from "../../ui/controls";
import { InkTrace } from "../../ui/InkTrace";
import { CameraGlyph, CheckGlyph, Key } from "../../ui/Key";
import { PageThumbs } from "./PageThumbs";
import { Hint, KeyArea, Stage, type PanelProps } from "./parts";

/**
 * Pages on the phone: the camera opens in place of the trace, the key is the
 * shutter, and each page joins the row until you save them as one entry.
 */
export function PagePanel({ date, ways, onBusy, onProblem, active }: PanelProps) {
  const { colors } = useTheme();
  const [, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [pages, setPages] = useState<PickedFile[]>([]);
  const [shooting, setShooting] = useState(false);
  const [ready, setReady] = useState(false);
  const [taking, setTaking] = useState(false);
  // State changes only after a render; the ref stops a second tap at once.
  const sending = useRef(false);

  // Only one camera preview can be live, so it closes when you look elsewhere.
  useEffect(() => {
    if (!active) setShooting(false);
  }, [active]);
  useEffect(() => {
    onBusy(shooting);
    if (!shooting) setReady(false);
  }, [shooting, onBusy]);

  async function openCamera() {
    onProblem(null);
    // Asked for here, the first time a page is photographed, not at launch.
    const permission = await requestPermission();
    if (!permission.granted) {
      onProblem("Second Self isn't allowed to use the camera. Allow it in Settings, then try again.");
      return;
    }
    setShooting(true);
  }

  async function shoot() {
    if (!camera.current || !ready || taking) return;
    setTaking(true);
    try {
      const picture = await camera.current.takePictureAsync({ quality: 0.9 });
      const name = `page-${Date.now()}.jpg`;
      setPages((list) => [...list, { name, mime: "image/jpeg", uri: picture.uri, lastModified: Date.now(), text: async () => "" }]);
      setShooting(false);
    } catch {
      onProblem("The photo couldn't be taken. Try again.");
    } finally {
      setTaking(false);
    }
  }

  async function save() {
    if (pages.length === 0 || sending.current) return;
    sending.current = true;
    onProblem(null);
    try {
      await enqueue(
        { id: newId(), kind: "photo", origin: "live", occurredOn: date, occurredAt: new Date().toISOString() },
        pages.map((page) => ({ kind: "image" as const, mime: page.mime, name: page.name, uri: page.uri })),
      );
      // A page added while this was saving stays for the next entry.
      setPages((list) => list.filter((page) => !pages.includes(page)));
    } catch {
      onProblem("Couldn't save this on the device. Your pages are still here. Try again.");
    } finally {
      sending.current = false;
    }
  }

  const saveLabel = `Save ${pages.length === 1 ? "page" : `${pages.length} pages`}`;

  return (
    <>
      <Stage>
        {shooting ? (
          <View style={{ flex: 1, minHeight: 300, marginHorizontal: space.gutter, borderRadius: 12, overflow: "hidden", backgroundColor: "#000" }}>
            <CameraView ref={camera} style={{ flex: 1 }} facing="back" mode="picture" onCameraReady={() => setReady(true)} />
          </View>
        ) : pages.length > 0 ? (
          <PageThumbs pages={pages} onRemove={(index) => setPages((list) => list.filter((_, i) => i !== index))} />
        ) : (
          <InkTrace />
        )}
      </Stage>
      {ways}
      <KeyArea>
        {shooting ? (
          <Key label="Take the photo" glyph={<CameraGlyph color={colors.paper} />} disabled={!ready || taking} onPress={() => void shoot()} />
        ) : pages.length > 0 ? (
          <Key label={saveLabel} glyph={<CheckGlyph color={colors.paper} />} onPress={() => void save()} />
        ) : (
          <Key label="Photograph a page" glyph={<CameraGlyph color={colors.paper} />} onPress={() => void openCamera()} />
        )}
        <Hint>
          {shooting ? (
            <>
              Fit the page in the frame. <LinkText label="Close the camera" onPress={() => setShooting(false)} />
            </>
          ) : pages.length === 0 ? (
            "Photograph a page from your paper journal."
          ) : (
            <>
              {saveLabel} <LinkText label="Add another page" onPress={() => void openCamera()} />
            </>
          )}
        </Hint>
      </KeyArea>
    </>
  );
}
