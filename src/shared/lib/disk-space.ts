import type { DiskSpace, DiskSpaceAlert } from '../types/resource-usage';

const GB = 1024 ** 3;

/** Under this much free space, a disk is low. A fixed amount, so a large disk isn't low at 5%. */
export const DISK_LOW_BYTES = 10 * GB;
/** Under this much, it's nearly full: builds, git and agents start failing soon. */
export const DISK_CRITICAL_BYTES = 2 * GB;
// A disk stays at a level until it has this much more than the level's limit, so one hovering
// around a limit doesn't come and go with every read.
const RECOVERY_BYTES = GB;

export type DiskLevel = 'ok' | DiskSpaceAlert['level'];

/** How full a disk is, given the level it had at its previous read. */
export function diskLevel(freeBytes: number, previous: DiskLevel = 'ok'): DiskLevel {
  const under = (limit: number, held: boolean) => freeBytes < limit + (held ? RECOVERY_BYTES : 0);
  if (under(DISK_CRITICAL_BYTES, previous === 'critical')) return 'critical';
  if (under(DISK_LOW_BYTES, previous !== 'ok')) return 'low';
  return 'ok';
}

/** A machine's disks that are low, at the levels they had before where they had one. */
export function diskAlerts(
  hostId: string | null,
  disks: DiskSpace[],
  previous: readonly DiskSpaceAlert[] = []
): DiskSpaceAlert[] {
  return disks.flatMap((disk) => {
    const before = previous.find(
      (alert) => alert.hostId === hostId && alert.mountPoint === disk.mountPoint
    );
    const level = diskLevel(disk.freeBytes, before?.level);
    return level === 'ok' ? [] : [{ ...disk, hostId, level }];
  });
}
