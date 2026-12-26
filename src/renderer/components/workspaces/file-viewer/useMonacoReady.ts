import { useEffect, useState } from 'react';

import { ensureMonacoInitialized } from '@/lib/monaco-loader';

export function useMonacoReady(
  enabled = true,
  reset = !enabled
): { isMonacoReady: boolean; monacoLoadError: string | null } {
  const [isMonacoReady, setIsMonacoReady] = useState(false);
  const [monacoLoadError, setMonacoLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      if (reset) {
        setIsMonacoReady(false);
        setMonacoLoadError(null);
      }
      return;
    }

    let cancelled = false;
    setMonacoLoadError(null);
    setIsMonacoReady(false);

    void ensureMonacoInitialized()
      .then(() => {
        if (!cancelled) setIsMonacoReady(true);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const message =
          error instanceof Error ? error.message : 'Unknown Monaco initialization error';
        setMonacoLoadError(`Failed to initialize editor: ${message}`);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, reset]);

  return { isMonacoReady, monacoLoadError };
}
