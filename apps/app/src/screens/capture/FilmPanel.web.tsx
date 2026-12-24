import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { duration } from "../../lib/dates";
import { canRecord, PermissionDenied, startRecording, type Recording } from "../../lib/recorder";
import { LinkText } from "../../ui/controls";
import { InkTrace } from "../../ui/InkTrace";
import { Key } from "../../ui/Key";
import { T } from "../../ui/Text";
import { Hint, KeyArea, Stage, type PanelProps } from "./parts";

/** Film in the browser: the camera and microphone through MediaRecorder, with a live viewfinder. */
export function FilmPanel({ date, ways, onBusy, onProblem, active }: PanelProps) {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [starting, setStarting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const recordingRef = useRef<Recording | null>(null);
  // Read after the wait for the microphone, when this render's values are old.
  const mounted = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;
  const viewfinder = useRef<HTMLVideoElement>(null);
  const supported = useMemo(canRecord, []);

  const end = useCallback(
    async (keep: boolean) => {
      const current = recordingRef.current;
      if (!current) return;
      recordingRef.current = null;
      setRecording(null);
      onBusy(false);
      if (keep) await current.stop();
      else await current.discard();
    },
    [onBusy],
  );

  // A film in progress is saved, not lost, when you leave the screen.
  useEffect(() => {
    if (!active) void end(true);
  }, [active, end]);
  useEffect(
    () => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        void recordingRef.current?.stop();
      };
    },
    [],
  );

  useEffect(() => {
    if (!recording) return;
    if (viewfinder.current) viewfinder.current.srcObject = recording.stream as MediaStream;
    const timer = window.setInterval(() => setElapsed(Date.now() - recording.startedAt), 250);
    void recording.interrupted.then(() => {
      if (recordingRef.current !== recording) return;
      recordingRef.current = null;
      setRecording(null);
      onBusy(false);
    });
    return () => window.clearInterval(timer);
  }, [recording, onBusy]);

  async function begin() {
    if (recordingRef.current || starting) return;
    onProblem(null);
    setStarting(true);
    onBusy(true);
    try {
      const next = await startRecording({ video: true, occurredOn: date });
      recordingRef.current = next;
      // The screen was left while the device was starting: end it the way leaving does.
      if (!mounted.current || !activeRef.current) {
        void end(true);
        return;
      }
      setElapsed(0);
      setRecording(next);
    } catch (error) {
      onBusy(false);
      onProblem(
        error instanceof PermissionDenied
          ? "Second Self isn't allowed to use the camera and microphone. Allow it in your browser's site settings, then try again."
          : "Couldn't start the camera. Check that nothing else is using it.",
      );
    } finally {
      setStarting(false);
    }
  }

  return (
    <>
      <Stage>
        {recording ? (
          <video
            ref={viewfinder}
            className="viewfinder"
            muted
            autoPlay
            playsInline
            style={{ alignSelf: "center", width: "min(100%, 22rem)", aspectRatio: "4 / 3", borderRadius: 12, background: "#000", objectFit: "cover", transform: "scaleX(-1)" }}
          />
        ) : (
          <InkTrace />
        )}
      </Stage>
      {ways}
      <KeyArea>
        <Key label={recording ? "Stop and save" : "Start filming"} recording={!!recording} disabled={!supported || starting} onPress={() => void (recording ? end(true) : begin())} />
        <Hint>
          {recording ? (
            <>
              <T weight="bold">{duration(elapsed)} </T>
              Recording. Tap to stop and save. <LinkText label="Discard" onPress={() => void end(false)} />
            </>
          ) : !supported ? (
            "This browser can't record here. Record with your phone's own recorder, then import the file."
          ) : (
            "Tap to start filming, tap again to save."
          )}
        </Hint>
      </KeyArea>
    </>
  );
}
