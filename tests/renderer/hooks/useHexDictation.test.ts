// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useHexDictation } from '../../../src/renderer/hooks/useHexDictation';
import { useToastStore } from '../../../src/renderer/stores/toast.store';
import { useVoiceStore } from '../../../src/renderer/stores/voice.store';

import type { HexCaptureState } from '../../../src/shared/types/hex';

let capture: HexCaptureState;
const voiceHexDictation = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  capture = 'idle';
  voiceHexDictation.mockReset().mockResolvedValue({ ok: true, changed: true });
  global.window.api = {
    voiceHexDictation,
    voiceHexStatus: vi.fn(async () => ({ installed: true, running: true, capture })),
  } as unknown as typeof window.api;
  useToastStore.setState({ toasts: [] });
  useVoiceStore.setState({ hexStatus: null });
});

afterEach(() => {
  vi.useRealTimers();
});

async function started() {
  const hook = renderHook(() => useHexDictation());
  await act(async () => {
    hook.result.current.startRecording();
  });
  capture = 'recording';
  return hook;
}

describe('useHexDictation', () => {
  it('records once Hex says it started', async () => {
    const { result } = await started();
    expect(voiceHexDictation).toHaveBeenCalledWith('start');
    expect(result.current.isRecording).toBe(true);
  });

  it('transcribes until Hex’s text arrives, then is done', async () => {
    const { result } = await started();
    await act(async () => {
      result.current.stopAndTranscribe();
    });
    expect(voiceHexDictation).toHaveBeenLastCalledWith('stop');
    expect(result.current.isTranscribing).toBe(true);

    await act(async () => {
      document.dispatchEvent(new Event('paste'));
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(result.current.isTranscribing).toBe(false);
  });

  it('asks Hex to drop the text when transcribing is cancelled', async () => {
    const { result } = await started();
    await act(async () => {
      result.current.stopAndTranscribe();
    });
    await act(async () => {
      result.current.cancelTranscription();
    });
    expect(voiceHexDictation).toHaveBeenLastCalledWith('cancel');
    expect(result.current.isTranscribing).toBe(false);
  });

  it('stops waiting when Hex goes idle without pasting, as when it heard nothing', async () => {
    const { result } = await started();
    await act(async () => {
      result.current.stopAndTranscribe();
    });
    capture = 'idle';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700 + 1500);
    });
    expect(result.current.isTranscribing).toBe(false);
  });

  it('follows a recording stopped with Hex’s own shortcut', async () => {
    const { result } = await started();
    capture = 'transcribing';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(result.current.isTranscribing).toBe(true);
  });

  it('cancels the recording in Hex', async () => {
    const { result } = await started();
    act(() => result.current.cancelRecording());
    expect(voiceHexDictation).toHaveBeenLastCalledWith('cancel');
    expect(result.current.isRecording).toBe(false);
  });

  it('points to Settings when Hex isn’t installed', async () => {
    voiceHexDictation.mockResolvedValue({
      ok: false,
      code: 'not-installed',
      message: 'Hex isn’t installed.',
    });
    const { result } = renderHook(() => useHexDictation());
    await act(async () => {
      result.current.startRecording();
    });
    expect(result.current.isRecording).toBe(false);
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      message: 'Dictation uses Hex, which isn’t installed.',
      action: { label: 'Set up' },
    });
  });

  it('shows Hex’s reason when it refuses', async () => {
    voiceHexDictation.mockResolvedValue({
      ok: false,
      code: 'disabled',
      message: 'Dictation is off',
    });
    const { result } = renderHook(() => useHexDictation());
    await act(async () => {
      result.current.startRecording();
    });
    expect(useToastStore.getState().toasts[0]).toMatchObject({
      message: 'Hex: Dictation is off',
      type: 'error',
    });
  });
});
