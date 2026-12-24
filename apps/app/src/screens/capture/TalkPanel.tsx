import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { duration } from "../../lib/dates";
import { canRecord, PermissionDenied, startRecording, type Recording } from "../../lib/recorder";
import { space, timerType, useTheme } from "../../theme";
import { LinkText } from "../../ui/controls";
import { InkTrace } from "../../ui/InkTrace";
import { Key } from "../../ui/Key";
import { T } from "../../ui/Text";
import { Hint, KeyArea, Stage, type PanelProps } from "./parts";

const HOLD_MS = 450;

export function TalkPanel({ date, ways, onBusy, onProblem, active }: PanelProps) {
  const theme = useTheme();
  const [recording, setRecording] = useState<Recording | null>(null);
  const [starting, setStarting] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const recordingRef = useRef<Recording | null>(null);
  // Read after the wait for the microphone, when this render's values are old.
  const mounted = useRef(true);
  const activeRef = useRef(active);
  activeRef.current = active;
  const pressRef = useRef<{ at: number; wasRecording: boolean } | null>(null);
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

  // A recording in progress is never thrown away by leaving the screen.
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
    const timer = setInterval(() => setElapsed(Date.now() - recording.startedAt), 250);
    // If the system ends the recording (a call comes in), it has been saved: reset the key.
    void recording.interrupted.then(() => {
      if (recordingRef.current !== recording) return;
      recordingRef.current = null;
      setRecording(null);
      onBusy(false);
    });
    return () => clearInterval(timer);
  }, [recording, onBusy]);

  const level = useCallback(() => recordingRef.current?.level() ?? 0, []);

  async function begin() {
    if (recordingRef.current || starting) return;
    onProblem(null);
    setStarting(true);
    onBusy(true);
    try {
      const next = await startRecording({ video: false, occurredOn: date });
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
          ? "Second Self isn't allowed to use the microphone. Allow it in settings, then try again."
          : "Couldn't start the microphone. Check that nothing else is using it.",
      );
    } finally {
      setStarting(false);
    }
  }

  // Tap starts a session and tap again stops it. Press and hold records only
  // while held: the quickest possible note.
  function press() {
    pressRef.current = { at: Date.now(), wasRecording: !!recordingRef.current };
    if (!recordingRef.current) void begin();
  }

  function release() {
    const pressed = pressRef.current;
    pressRef.current = null;
    if (!pressed) return;
    const held = Date.now() - pressed.at >= HOLD_MS;
    if (pressed.wasRecording || (held && recordingRef.current)) void end(true);
  }

  return (
    <>
      <Stage>
        <InkTrace level={recording ? level : undefined} />
        {recording && (
          <T
            accessibilityRole="timer"
            accessibilityLabel="Recording time"
            testID="recording-timer"
            style={[timerType(theme), { position: "absolute", left: space.gutter, bottom: 0 }]}
          >
            {duration(elapsed)}
          </T>
        )}
      </Stage>
      {ways}
      <KeyArea>
        {/* The key is never disabled while the microphone is starting: disabling a
            control in the middle of a press loses the release, and a later tap
            elsewhere would then be taken for the end of a hold. */}
        <Key label={recording ? "Stop and save" : "Start recording"} recording={!!recording} disabled={!supported} onPressIn={press} onPressOut={release} />
        <Hint>
          {recording ? (
            <>
              Recording. Tap to stop and save. <LinkText label="Discard" onPress={() => void end(false)} />
            </>
          ) : !supported ? (
            "This browser can't record here. Record with your phone's own recorder, then import the file."
          ) : (
            "Tap to start, tap again to save. Or hold, talk and let go."
          )}
        </Hint>
      </KeyArea>
    </>
  );
}
