import { useEffect } from 'react';
import { create } from 'zustand';

import { useSshHostsStore } from '@/stores/ssh-hosts.store';
import { useToastStore } from '@/stores/toast.store';

import type { DiskSpaceAlert } from '../../shared/types/resource-usage';

const GB = 1024 ** 3;

/** Disks running out of space, as the main process last said. */
export const useDiskSpaceStore = create<{ alerts: DiskSpaceAlert[] }>(() => ({ alerts: [] }));

/** Free space, to a tenth of a GB, or MB once under one. */
export function formatFreeSpace(bytes: number): string {
  return bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

function sameDisk(a: DiskSpaceAlert, b: DiskSpaceAlert): boolean {
  return a.hostId === b.hostId && a.mountPoint === b.mountPoint;
}

/** The alerts that are new, or went from low to critical, since the previous ones. */
export function worsenedAlerts(
  previous: readonly DiskSpaceAlert[],
  next: readonly DiskSpaceAlert[]
): DiskSpaceAlert[] {
  return next.filter((alert) => {
    const before = previous.find((other) => sameDisk(other, alert));
    return !before || (before.level === 'low' && alert.level === 'critical');
  });
}

/** The fullest disk first. */
export function worstAlert(alerts: readonly DiskSpaceAlert[]): DiskSpaceAlert | undefined {
  return [...alerts].sort((a, b) => a.freeBytes - b.freeBytes)[0];
}

/** Which disk, on which machine, as `/ on this computer` or `/home on devbox`. */
export function diskPlace(alert: DiskSpaceAlert, hostName: (hostId: string) => string): string {
  return `${alert.mountPoint} on ${alert.hostId === null ? 'this computer' : hostName(alert.hostId)}`;
}

export function diskAlertText(alert: DiskSpaceAlert, hostName: (hostId: string) => string): string {
  const free = `${diskPlace(alert, hostName)} has ${formatFreeSpace(alert.freeBytes)} free`;
  return alert.level === 'critical' ? `Disk nearly full: ${free}` : `Disk space low: ${free}`;
}

export function hostNameFromStore(hostId: string): string {
  return useSshHostsStore.getState().hosts.find((host) => host.id === hostId)?.name ?? hostId;
}

/**
 * Keeps the disk space alerts current in this window, and shows a toast when a disk runs low or
 * nearly full: a nearly full one stays until dismissed.
 */
export function useDiskSpaceAlerts(): void {
  useEffect(() => {
    let cancelled = false;
    const apply = (alerts: DiskSpaceAlert[]) => {
      if (cancelled) return;
      const previous = useDiskSpaceStore.getState().alerts;
      useDiskSpaceStore.setState({ alerts });
      const { addToast, removeToastWithKey } = useToastStore.getState();
      for (const alert of worsenedAlerts(previous, alerts)) {
        addToast(
          diskAlertText(alert, hostNameFromStore),
          alert.level === 'critical' ? 'error' : 'info',
          { key: `disk-space:${alert.hostId ?? ''}:${alert.mountPoint}` }
        );
      }
      // A disk with room again takes its toast with it.
      for (const alert of previous) {
        if (!alerts.some((other) => sameDisk(other, alert))) {
          removeToastWithKey(`disk-space:${alert.hostId ?? ''}:${alert.mountPoint}`);
        }
      }
    };
    const unsubscribe = window.api.onDiskSpaceAlertsChange(apply);
    window.api.getDiskSpaceAlerts().then(apply, () => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);
}
