import { CameraView, useCameraPermissions, useMicrophonePermissions } from "expo-camera";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { duration } from "../../lib/dates";
import { enqueue, newId } from "../../lib/outbox";
import { space } from "../../theme";
import { LinkText } from "../../ui/controls";
import { InkTrace } from "../../ui/InkTrace";
import { Key } from "../../ui/Key";
import { T } from "../../ui/Text";
import { Hint, KeyArea, Stage, type PanelProps } from "./parts";

/**
 * Film on the phone. The camera view does the recording: the first tap opens
 * it and starts as soon as the camera is ready, the second tap stops and saves.
 * The finished file is copied into the outbox before anything is sent.
 */
export function FilmPanel({ date, ways, onBusy, onProblem, active }: PanelProps) {
  const [, requestCamera] = useCameraPermissions();
  const [, requestMicrophone] = useMicrophonePermissions();
  const camera = useRef<CameraView>(null);
  const [open, setOpen] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const keep = useRef(true);
  const dateRef = useRef(date);
  dateRef.current = date;
  // Read after the permission prompts, when this render's values are old.
  const mounted = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;

  const stop = useCallback((save: boolean) => {
    keep.current = save;
    camera.current?.stopRecording();
  }, []);

  // A film in progress is saved, not lost, when you leave the screen.
  useEffect(() => {
    if (active || !open) return;
    if (startedAt !== null) return stop(true);
    // The camera was still opening, so there is nothing to save: close it before it starts.
    setOpen(false);
    onBusy(false);
  }, [active, open, startedAt, stop, onBusy]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      camera.current?.stopRecording();
    };
  }, []);

  useEffect(() => {
    if (startedAt === null) return;
    const timer = setInterval(() => setElapsed(Date.now() - startedAt), 250);
    return () => clearInterval(timer);
  }, [startedAt]);

  async function begin() {
    onProblem(null);
    onBusy(true);
    try {
      // Asked for here, the first time you film, not at launch.
      const cameraPermission = await requestCamera();
      const microphonePermission = cameraPermission.granted ? await requestMicrophone() : cameraPermission;
      if (!cameraPermission.granted || !microphonePermission.granted) {
        onBusy(false);
        onProblem("Second Self isn't allowed to use the camera and microphone. Allow them in Settings, then try again.");
        return;
      }
    } catch {
      onBusy(false);
      onProblem("Couldn't start the camera. Check that nothing else is using it.");
      return;
    }
    // The screen was left while the prompts were up: nothing has been filmed, so don't open the camera.
    if (!mounted.current || !activeRef.current) {
      onBusy(false);
      return;
    }
    keep.current = true;
    setOpen(true);
  }

  // Runs once the camera is live: record until stopped, then queue the file.
  async function record() {
    if (!camera.current || startedAt !== null) return;
    const started = Date.now();
    setStartedAt(started);
    setElapsed(0);
    try {
      const result = await camera.current.recordAsync();
      if (result?.uri && keep.current) {
        const id = newId();
        await enqueue({ id, kind: "video", origin: "live", occurredOn: dateRef.current, occurredAt: new Date(started).toISOString() }, [
          { kind: "video", mime: "video/quicktime", name: `film-${id.slice(0, 8)}.mov`, uri: result.uri, durationMs: Date.now() - started },
        ]);
      }
    } catch {
      onProblem("The camera stopped before the film could be saved.");
    } finally {
      setStartedAt(null);
      setOpen(false);
      onBusy(false);
    }
  }

  const recording = startedAt !== null;

  return (
    <>
      <Stage>
        {open ? (
          <View style={{ flex: 1, minHeight: 300, marginHorizontal: space.gutter, borderRadius: 12, overflow: "hidden", backgroundColor: "#000" }}>
            <CameraView ref={camera} style={{ flex: 1 }} facing="front" mode="video" mirror onCameraReady={() => void record()} />
          </View>
        ) : (
          <InkTrace />
        )}
      </Stage>
      {ways}
      <KeyArea>
        <Key label={open ? "Stop and save" : "Start filming"} recording={open} disabled={open && !recording} onPress={() => (open ? stop(true) : void begin())} />
        <Hint>
          {open ? (
            <>
              <T weight="bold">{duration(elapsed)} </T>
              Recording. Tap to stop and save. <LinkText label="Discard" onPress={() => stop(false)} />
            </>
          ) : (
            "Tap to start filming, tap again to save."
          )}
        </Hint>
      </KeyArea>
    </>
  );
}
