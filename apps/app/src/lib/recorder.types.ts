export interface RecordingOptions {
  video: boolean;
  /** The day the entry is about. Defaults to today. */
  occurredOn?: string;
  /** Set when the recording is added to an existing session. */
  entryId?: number;
}

export interface Recording {
  id: string;
  startedAt: number;
  /** 0..1, the current loudness of the microphone. */
  level(): number;
  /** Stop and send. Resolves once the recording is safely queued. */
  stop(): Promise<void>;
  /** Stop and throw the recording away. */
  discard(): Promise<void>;
  /** Resolves if the system ends the recording itself (a call, a lost microphone). What was captured is kept. */
  interrupted: Promise<void>;
  /** Browser only: the live camera and microphone stream, for the viewfinder. */
  stream?: unknown;
}

/** The person said no to the microphone or camera. */
export class PermissionDenied extends Error {
  constructor(public device: "microphone" | "camera") {
    super(`No permission to use the ${device}.`);
  }
}
