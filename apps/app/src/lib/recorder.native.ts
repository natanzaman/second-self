import { AudioModule, AudioQuality, IOSOutputFormat, requestRecordingPermissionsAsync, setAudioModeAsync } from "expo-audio";
import { Paths } from "expo-file-system";
import { Platform } from "react-native";
import { today } from "./dates";
import { finishRecording, markRecording, newId, put, remove, type OutboxItem } from "./outbox";
import { PermissionDenied, type Recording, type RecordingOptions } from "./recorder.types";

export { PermissionDenied, type Recording, type RecordingOptions } from "./recorder.types";

// Voice recording on the phone. The recording keeps running with the screen
// locked or the app in the background (background audio is switched on in
// app.config.ts and in the audio mode below). The file is written straight
// into the app's documents and is listed in the outbox before recording
// starts, so it is found again on the next launch whatever happens.
//
// Video is recorded by the camera view itself: see FilmPanel.native.tsx.

// Speech-quality AAC, mono. About half a megabyte a minute.
//
// Known limit, to check on a real phone: an .m4a is only completed when the
// recorder stops. If the app is killed mid-recording (not merely locked or
// backgrounded), iOS may leave a file that cannot be read. If that proves to
// matter, record uncompressed instead: extension ".wav", outputFormat
// IOSOutputFormat.LINEARPCM, sampleRate 16000. A cut-off WAV stays readable,
// at about four times the size.
const SPEECH = {
  extension: ".m4a",
  sampleRate: 44100,
  numberOfChannels: 1,
  bitRate: 64000,
  isMeteringEnabled: true,
  directory: "document" as const,
  ...Platform.select({
    ios: { outputFormat: IOSOutputFormat.MPEG4AAC, audioQuality: AudioQuality.HIGH },
    default: { outputFormat: "mpeg4", audioEncoder: "aac" },
  }),
};

export function canRecord(): boolean {
  return true;
}

export async function startRecording(options: RecordingOptions): Promise<Recording> {
  if (options.video) throw new Error("Video is recorded by the camera view on this platform.");

  const permission = await requestRecordingPermissionsAsync();
  if (!permission.granted) throw new PermissionDenied("microphone");

  await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: true, allowsBackgroundRecording: true });

  const id = newId();
  // The flat option shape is what the native recorder takes (it is what
  // useAudioRecorder builds from a preset).
  const recorder = new AudioModule.AudioRecorder({ ...SPEECH, fileName: id } as ConstructorParameters<typeof AudioModule.AudioRecorder>[0]);
  await recorder.prepareToRecordAsync();

  const startedAt = Date.now();
  const documents = Paths.document.uri;
  const path = recorder.uri?.startsWith(documents) ? recorder.uri.slice(documents.length).replace(/^\/+/, "") : `${Platform.OS === "ios" ? "ExpoAudio" : "Audio"}/${id}.m4a`;
  const item: OutboxItem = {
    id,
    createdAt: new Date(startedAt).toISOString(),
    state: "recording",
    entryId: options.entryId,
    kind: "voice",
    origin: "live",
    occurredOn: options.occurredOn ?? today(),
    occurredAt: new Date(startedAt).toISOString(),
    inputs: [{ kind: "audio", mime: "audio/mp4", name: `recording-${id.slice(0, 8)}.m4a`, path }],
  };
  // Listed before the first sample is recorded.
  await put(item);
  markRecording(id, true);
  recorder.record();

  let finished: Promise<void> | null = null;
  const finish = () =>
    (finished ??= (async () => {
      try {
        if (recorder.isRecording) await recorder.stop();
      } catch {
        // Already stopped by the system.
      }
      subscription.remove();
      recorder.release();
      // Give the speaker back to playback.
      await setAudioModeAsync({ allowsRecording: false, allowsBackgroundRecording: false }).catch(() => undefined);
    })());

  const save = async () => {
    await finish();
    await finishRecording(id, { inputs: [{ ...item.inputs[0], durationMs: Date.now() - startedAt }] });
  };

  // A phone call or a lost microphone can end the recording without us.
  let stopping = false;
  let resolveInterrupted: () => void = () => undefined;
  const interrupted = new Promise<void>((resolve) => (resolveInterrupted = resolve));
  const subscription = recorder.addListener("recordingStatusUpdate", (status) => {
    if (stopping || !(status.isFinished || status.hasError)) return;
    stopping = true;
    void save().then(resolveInterrupted);
  });

  return {
    id,
    startedAt,
    interrupted,
    level() {
      // Metering is in decibels, about -160 (silence) to 0 (full scale).
      const decibels = recorder.getStatus().metering;
      if (decibels == null) return 0;
      return Math.max(0, Math.min(1, (decibels + 55) / 55));
    },
    async stop() {
      stopping = true;
      await save();
    },
    async discard() {
      stopping = true;
      await finish();
      // Gone from the outbox first: unmarked while still listed, it would be sent.
      try {
        await remove(id);
      } finally {
        markRecording(id, false);
      }
    },
  };
}
