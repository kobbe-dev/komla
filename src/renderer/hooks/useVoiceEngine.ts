import { useEffect } from 'react';

import { useConfigStore } from '@/stores/config.store';
import { useVoiceStore } from '@/stores/voice.store';

import { offersBuiltinVoice, resolveVoiceEngine, type VoiceEngine } from '../../shared/types/hex';

/** The engine dictation uses now, for code outside React. */
export function currentVoiceEngine(): VoiceEngine {
  const voice = useVoiceStore.getState();
  return resolveVoiceEngine(
    useConfigStore.getState().config?.voice?.engine,
    voice.hexStatus?.installed ?? null,
    voice.builtinModelDownloaded
  );
}

/**
 * Checks for Hex again, so one installed since the last check is used, and for built-in
 * models if not yet known, then gives the engine.
 */
export async function refreshVoiceEngine(): Promise<VoiceEngine> {
  const voice = useVoiceStore.getState();
  await Promise.all([
    voice.loadHexStatus().catch(() => null),
    voice.builtinModelDownloaded === null ? voice.loadModels().catch(() => null) : null,
  ]);
  return currentVoiceEngine();
}

/**
 * The engine dictation uses, and whether the built-in one is offered at all; checks for
 * Hex and built-in models the first time they're needed.
 */
export function useVoiceEngine(): { engine: VoiceEngine; offersBuiltin: boolean } {
  const engine = useConfigStore((s) => s.config?.voice?.engine);
  const hexInstalled = useVoiceStore((s) => s.hexStatus?.installed ?? null);
  const builtinModelDownloaded = useVoiceStore((s) => s.builtinModelDownloaded);
  const loadHexStatus = useVoiceStore((s) => s.loadHexStatus);
  const loadModels = useVoiceStore((s) => s.loadModels);
  useEffect(() => {
    if (hexInstalled === null) void loadHexStatus().catch(() => {});
  }, [hexInstalled, loadHexStatus]);
  useEffect(() => {
    if (builtinModelDownloaded === null) void loadModels().catch(() => {});
  }, [builtinModelDownloaded, loadModels]);
  return {
    engine: resolveVoiceEngine(engine, hexInstalled, builtinModelDownloaded),
    offersBuiltin: offersBuiltinVoice(engine, builtinModelDownloaded),
  };
}
