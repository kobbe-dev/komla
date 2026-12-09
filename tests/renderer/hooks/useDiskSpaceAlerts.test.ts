import { describe, expect, it } from 'vitest';

import {
  diskAlertText,
  worsenedAlerts,
  worstAlert,
} from '../../../src/renderer/hooks/useDiskSpaceAlerts';

import type { DiskSpaceAlert } from '../../../src/shared/types/resource-usage';

const GB = 1024 ** 3;

function alert(overrides: Partial<DiskSpaceAlert> = {}): DiskSpaceAlert {
  return {
    hostId: null,
    mountPoint: '/',
    totalBytes: 500 * GB,
    freeBytes: 8 * GB,
    level: 'low',
    ...overrides,
  };
}

describe('disk space alerts', () => {
  it('toasts a disk that runs low, and again only once it is nearly full', () => {
    const low = alert();
    const critical = alert({ freeBytes: GB, level: 'critical' });
    expect(worsenedAlerts([], [low])).toEqual([low]);
    expect(worsenedAlerts([low], [alert({ freeBytes: 7 * GB })])).toEqual([]);
    expect(worsenedAlerts([low], [critical])).toEqual([critical]);
    expect(worsenedAlerts([critical], [low])).toEqual([]);
    // The same disk name on an SSH host is another disk.
    const host = alert({ hostId: 'devbox' });
    expect(worsenedAlerts([low], [low, host])).toEqual([host]);
  });

  it('names the disk and its machine', () => {
    const hostName = (id: string) => (id === 'devbox' ? 'Devbox' : id);
    expect(diskAlertText(alert(), hostName)).toBe(
      'Disk space low: / on this computer has 8.0 GB free'
    );
    expect(
      diskAlertText(
        alert({
          hostId: 'devbox',
          mountPoint: '/home',
          freeBytes: 300 * 1024 ** 2,
          level: 'critical',
        }),
        hostName
      )
    ).toBe('Disk nearly full: /home on Devbox has 300 MB free');
  });

  it('puts the fullest disk first', () => {
    const fuller = alert({ hostId: 'devbox', freeBytes: GB });
    expect(worstAlert([alert(), fuller])).toBe(fuller);
    expect(worstAlert([])).toBeUndefined();
  });
});
