import { useCallback, useEffect, useRef, useState } from 'react';

import { ipcErrorMessage } from '@/lib/ipc-error-message';
import { createLevelHistory } from '@/lib/level-history';
import { useToastStore } from '@/stores/toast.store';
import { useVoiceStore } from '@/stores/voice.store';

import type { HexDictationResult } from '../../shared/types/hex';
import type { UseVoiceInputReturn } from '@/hooks/useVoiceInput';

type Phase = 'idle' | 'starting' | 'recording' | 'transcribing';

/** How often to ask Hex what it is doing while it records or transcribes for us. */
const POLL_MS = 700;
/** Hex types or pastes its text in one go; this long without more input means it's done. */
const TEXT_SETTLE_MS = 300;
/** Once Hex is idle again, how long to wait for its paste before giving up on text. */
const PASTE_GRACE_MS = 1500;
/** Idle reads in a row that mean the recording ended in Hex itself (its own shortcut or Esc). */
const IDLE_READS_TO_END = 2;

function openVoiceSettings() {
  window.dispatchEvent(new CustomEvent('open-settings', { detail: 'voice' }));
}

function showHexError(result: Extract<HexDictationResult, { ok: false }>): void {
  const toasts = useToastStore.getState();
  if (result.code === 'not-installed') {
    toasts.addToast('Dictation uses Hex, which isn’t installed.', 'info', {
      action: { label: 'Set up', onClick: openVoiceSettings },
    });
    void useVoiceStore
      .getState()
      .loadHexStatus()
      .catch(() => {});
    return;
  }
  toasts.addToast(`Hex: ${result.message}`, 'error');
}

/**
 * Dictation through Hex, with the same shape as useVoiceInput. Hex records and pastes the
 * text into whatever has focus, so the caller keeps its text field focused. "Transcribing"
 * lasts until that text arrives, so a submit queued behind it sends the full prompt.
 */
export function useHexDictation(): UseVoiceInputReturn {
  const [phase, setPhaseState] = useState<Phase>('idle');
  const [duration, setDuration] = useState(0);
  // Hex shows its own levels; Komla gets none.
  const [levels] = useState(() => createLevelHistory(1));
  const phaseRef = useRef<Phase>('idle');
  // Bumped by every start and cancel, so a late answer from Hex for an older one is ignored.
  const attemptRef = useRef(0);
  const mountedRef = useRef(true);

  const setPhase = useCallback((next: Phase) => {
    phaseRef.current = next;
    if (mountedRef.current) setPhaseState(next);
  }, []);

  const run = useCallback(async (action: 'start' | 'stop' | 'cancel') => {
    try {
      return await window.api.voiceHexDictation(action);
    } catch (err) {
      return { ok: false, code: 'failed', message: ipcErrorMessage(err) } as const;
    }
  }, []);

  const startRecording = useCallback(async () => {
    if (phaseRef.current !== 'idle') return;
    const attempt = ++attemptRef.current;
    setPhase('starting');
    const result = await run('start');
    if (attempt !== attemptRef.current) {
      // Cancelled while Hex was starting: stop the recording that just began.
      if (result.ok) void run('cancel');
      return;
    }
    if (result.ok || result.code === 'busy') {
      setPhase('recording');
    } else {
      setPhase('idle');
      showHexError(result);
    }
  }, [run, setPhase]);

  const cancelRecording = useCallback(() => {
    const current = phaseRef.current;
    if (current !== 'starting' && current !== 'recording') return;
    attemptRef.current += 1;
    setPhase('idle');
    if (current === 'recording') void run('cancel');
  }, [run, setPhase]);

  const stopAndTranscribe = useCallback(async () => {
    if (phaseRef.current === 'starting') {
      cancelRecording();
      return;
    }
    if (phaseRef.current !== 'recording') return;
    const attempt = attemptRef.current;
    setPhase('transcribing');
    const result = await run('stop');
    // Re-read: the stop above may have taken long enough for anything to change.
    const phaseNow = phaseRef.current as Phase;
    if (attempt !== attemptRef.current || phaseNow !== 'transcribing') return;
    // Not recording: Hex already stopped it, and its text may still be on the way.
    if (!result.ok && result.code !== 'not-recording') {
      setPhase('idle');
      showHexError(result);
    }
  }, [cancelRecording, run, setPhase]);

  // Asks Hex to drop the text too, so it isn't pasted wherever focus goes next.
  const cancelTranscription = useCallback(() => {
    if (phaseRef.current !== 'transcribing') return;
    attemptRef.current += 1;
    setPhase('idle');
    void run('cancel');
  }, [run, setPhase]);

  // Duration while recording.
  useEffect(() => {
    if (phase !== 'recording') return;
    const startedAt = Date.now();
    setDuration(0);
    const timer = window.setInterval(
      () => setDuration(Math.floor((Date.now() - startedAt) / 1000)),
      250
    );
    return () => window.clearInterval(timer);
  }, [phase]);

  // Follow Hex while it works for us: its own shortcut can stop or cancel the recording,
  // and the text it pastes ends transcribing.
  useEffect(() => {
    if (phase !== 'recording' && phase !== 'transcribing') return;
    let disposed = false;
    let polling = false;
    let idleReads = 0;
    let settleTimer: number | null = null;
    let graceTimer: number | null = null;

    const finish = () => {
      if (!disposed && phaseRef.current === 'transcribing') setPhase('idle');
    };
    const onText = () => {
      if (phaseRef.current !== 'transcribing') return;
      if (graceTimer) window.clearTimeout(graceTimer);
      if (settleTimer) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(finish, TEXT_SETTLE_MS);
    };
    const onInput = (event: Event) => {
      if (event instanceof InputEvent && event.inputType.startsWith('insert')) onText();
    };

    const poll = window.setInterval(() => {
      if (polling) return;
      polling = true;
      void useVoiceStore
        .getState()
        .loadHexStatus()
        .then(({ running, capture }) => {
          if (disposed) return;
          const idle = !running || capture === 'idle';
          idleReads = idle ? idleReads + 1 : 0;
          if (phaseRef.current === 'recording') {
            if (capture === 'transcribing') setPhase('transcribing');
            else if (idleReads >= IDLE_READS_TO_END) setPhase('idle');
          } else if (idle && !graceTimer && !settleTimer) {
            graceTimer = window.setTimeout(finish, PASTE_GRACE_MS);
          }
        })
        .catch(() => {})
        .finally(() => {
          polling = false;
        });
    }, POLL_MS);

    document.addEventListener('paste', onText, true);
    document.addEventListener('input', onInput, true);
    return () => {
      disposed = true;
      window.clearInterval(poll);
      if (settleTimer) window.clearTimeout(settleTimer);
      if (graceTimer) window.clearTimeout(graceTimer);
      document.removeEventListener('paste', onText, true);
      document.removeEventListener('input', onInput, true);
    };
  }, [phase, setPhase]);

  // A recording Komla started ends with it.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (phaseRef.current === 'recording' || phaseRef.current === 'transcribing') {
        void window.api.voiceHexDictation('cancel');
      }
      attemptRef.current += 1;
      phaseRef.current = 'idle';
    };
  }, []);

  return {
    isRecording: phase === 'recording',
    isStarting: phase === 'starting',
    isTranscribing: phase === 'transcribing',
    levels,
    duration,
    remainingSeconds: null,
    startRecording,
    stopAndTranscribe,
    cancelRecording,
    cancelTranscription,
  };
}
