import { useState } from 'react';

import { SettingsRow } from '@/components/layout/settings/SettingsRow';
import { Input } from '@/components/ui/input';
import {
  isValidTerminalBackgroundColor,
  paletteOverridesTerminalBackground,
} from '@/lib/terminal-background-settings';
import { useCustomizationStore } from '@/stores/customization.store';

interface TerminalBackgroundColorRowProps {
  activePaletteId: string;
}

function backgroundDescription(
  shown: boolean,
  darkTheme: boolean,
  followSystem: boolean
): string | undefined {
  if (shown) return undefined;
  if (darkTheme) {
    return 'For Komla Dark, shown while your system is dark';
  }
  if (followSystem) {
    return 'Set by your themes; pick Komla Dark as dark theme to choose';
  }
  return 'Set by your theme; pick Komla Dark to choose your own';
}

export function TerminalBackgroundColorRow({ activePaletteId }: TerminalBackgroundColorRowProps) {
  const { theme, terminalConfig, updateTerminalConfig } = useCustomizationStore();
  const savedBackground = terminalConfig?.colors.background ?? '#13171b';
  const [draft, setDraft] = useState<string | null>(null);
  const [syncedBackground, setSyncedBackground] = useState(savedBackground);
  if (savedBackground !== syncedBackground) {
    setSyncedBackground(savedBackground);
    setDraft(null);
  }
  const terminalBackgroundInput = draft ?? savedBackground;
  const shownThemeUsesColor = !paletteOverridesTerminalBackground(activePaletteId);
  // Following the system, Komla Dark as the dark theme uses the color while the system is dark.
  const followSystem = theme?.followSystem === true;
  const darkThemeUsesColor =
    followSystem && theme !== null && !paletteOverridesTerminalBackground(theme.palette);
  const isPaletteControlled = !shownThemeUsesColor && !darkThemeUsesColor;

  const updateTerminalBackground = (background: string) => {
    if (!terminalConfig || !isValidTerminalBackgroundColor(background)) return;
    void updateTerminalConfig({
      colors: {
        ...terminalConfig.colors,
        background,
      },
    });
  };

  return (
    <SettingsRow
      label="Background color"
      description={backgroundDescription(shownThemeUsesColor, darkThemeUsesColor, followSystem)}
      disabled={isPaletteControlled}
    >
      {({ controlId, descriptionId }) => (
        <div className="flex items-center gap-2">
          <Input
            type="color"
            aria-label="Pick background color"
            disabled={isPaletteControlled}
            value={
              isValidTerminalBackgroundColor(terminalConfig?.colors.background ?? '')
                ? terminalConfig!.colors.background
                : '#13171b'
            }
            onChange={(e) => {
              const color = e.target.value;
              setDraft(color);
              updateTerminalBackground(color);
            }}
            className="h-9 w-12 cursor-pointer p-1"
          />
          <Input
            id={controlId}
            aria-describedby={descriptionId}
            disabled={isPaletteControlled}
            value={terminalBackgroundInput}
            onChange={(e) => {
              const color = e.target.value;
              setDraft(color);
              updateTerminalBackground(color);
            }}
            className="w-28 font-mono text-xs"
            spellCheck={false}
          />
        </div>
      )}
    </SettingsRow>
  );
}
