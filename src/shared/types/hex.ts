/** Hex's download page, with a download for each platform. */
export const HEX_DOWNLOAD_URL = 'https://anoma.ly/hex';

/** Which program turns speech into text: Komla's own model, or the Hex app. */
export type VoiceEngine = 'builtin' | 'hex';

export type HexDictationAction = 'start' | 'stop' | 'toggle' | 'cancel';

/** What Hex is doing with the microphone, as `hex status` reports it. */
export type HexCaptureState = 'idle' | 'recording' | 'transcribing' | 'unknown';

export interface HexStatus {
  installed: boolean;
  running: boolean;
  capture: HexCaptureState;
}

export type HexDictationResult =
  | { ok: true; changed: boolean }
  | { ok: false; code: string; message: string };

/**
 * Whether to offer Komla's built-in engine: only to people who already use it, with a
 * model downloaded or one picked, so it can be removed once they've moved to Hex.
 */
export function offersBuiltinVoice(
  engine: VoiceEngine | undefined,
  builtinModelDownloaded: boolean | null
): boolean {
  return engine === 'builtin' || builtinModelDownloaded === true;
}

/**
 * The engine dictation uses. Hex, unless the built-in engine is offered: then the one
 * picked, or else Hex once it is installed, so installing it is all it takes to switch.
 */
export function resolveVoiceEngine(
  engine: VoiceEngine | undefined,
  hexInstalled: boolean | null,
  builtinModelDownloaded: boolean | null
): VoiceEngine {
  if (!offersBuiltinVoice(engine, builtinModelDownloaded)) return 'hex';
  return engine ?? (hexInstalled ? 'hex' : 'builtin');
}
