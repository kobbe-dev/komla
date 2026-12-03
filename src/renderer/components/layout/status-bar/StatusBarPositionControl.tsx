import { SegmentedControl } from '@/components/ui/segmented-control';
import { useConfigStore } from '@/stores/config.store';

import {
  DEFAULT_STATUS_BAR_POSITION,
  type StatusBarPosition,
} from '../../../../shared/lib/status-bar-size';

const POSITION_OPTIONS: { value: StatusBarPosition; label: string }[] = [
  { value: 'bottom', label: 'Bottom' },
  { value: 'top', label: 'Top' },
];

/** Picks which edge of the window the status bar runs along, in Settings and the customize panel. */
export function StatusBarPositionControl({
  size = 'sm',
  disabled,
}: {
  size?: 'xs' | 'sm';
  disabled?: boolean;
}) {
  const value = useConfigStore((s) => s.config?.statusBarPosition ?? DEFAULT_STATUS_BAR_POSITION);
  const updateConfig = useConfigStore((s) => s.updateConfig);
  return (
    <SegmentedControl
      aria-label="Status bar position"
      size={size}
      disabled={disabled}
      value={value}
      onValueChange={(statusBarPosition) => void updateConfig({ statusBarPosition })}
      options={POSITION_OPTIONS}
    />
  );
}
