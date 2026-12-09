import { describe, expect, it } from 'vitest';

import { diskAlerts, diskLevel } from '../../../src/shared/lib/disk-space';

const GB = 1024 ** 3;

describe('disk space', () => {
  it('calls a disk low under 10 GB free and critical under 2 GB, however big it is', () => {
    expect(diskLevel(100 * GB)).toBe('ok');
    expect(diskLevel(10 * GB)).toBe('ok');
    expect(diskLevel(9.9 * GB)).toBe('low');
    expect(diskLevel(2 * GB)).toBe('low');
    expect(diskLevel(1.9 * GB)).toBe('critical');
  });

  it('keeps a disk at its level until it has a GB more than the limit', () => {
    expect(diskLevel(10.5 * GB, 'low')).toBe('low');
    expect(diskLevel(11.1 * GB, 'low')).toBe('ok');
    expect(diskLevel(2.5 * GB, 'critical')).toBe('critical');
    expect(diskLevel(3.1 * GB, 'critical')).toBe('low');
    expect(diskLevel(10.5 * GB, 'critical')).toBe('low');
  });

  it("alerts a machine's low disks, at the levels they had", () => {
    const disks = [
      { mountPoint: '/', totalBytes: 500 * GB, freeBytes: 2.5 * GB },
      { mountPoint: '/data', totalBytes: 2000 * GB, freeBytes: 90 * GB },
    ];
    const previous = [
      { hostId: 'host', mountPoint: '/', totalBytes: 500 * GB, freeBytes: GB, level: 'critical' },
    ] as const;
    expect(diskAlerts('host', disks, [...previous])).toEqual([
      { ...disks[0], hostId: 'host', level: 'critical' },
    ]);
    // Another machine's disk of the same name is its own.
    expect(diskAlerts(null, disks, [...previous])).toEqual([
      { ...disks[0], hostId: null, level: 'low' },
    ]);
  });
});
