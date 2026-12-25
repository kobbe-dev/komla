import { BrowserWindow } from 'electron';

import { IPC } from '../../../shared/constants/ipc-channels';
import { diskAlerts } from '../../../shared/lib/disk-space';
import { sendIpcEvent } from '../../lib/ipc-events';
import { workspaceService } from '../workspace.service';

import { readLocalDisks } from './local-disks';
import { localDiskFolders, resourceUsageService } from './resource-usage.service';

import type {
  DiskSpace,
  DiskSpaceAlert,
  MachineResourceUsage,
} from '../../../shared/types/resource-usage';

// statfs is a few syscalls, so this computer can be read often enough to catch a build or an
// install filling a disk in minutes.
const LOCAL_INTERVAL_MS = 60_000;
// An SSH host is read over ssh with its processes, so less often. Hosts are also read whenever
// the status bar or the resource usage popover reads them.
const HOST_INTERVAL_MS = 5 * 60_000;

function hostsWithWorkspaces(): string[] {
  const hostIds = new Set<string>();
  for (const workspace of workspaceService.list()) {
    if (workspace.backend?.kind === 'ssh') hostIds.add(workspace.backend.hostId);
  }
  return [...hostIds];
}

export interface DiskSpaceServiceDependencies {
  readLocal: () => Promise<DiskSpace[]>;
  /** Reads a host's disks, unasked and without asking for a password; null if it can't. */
  readHost: (hostId: string) => Promise<DiskSpace[] | null>;
  hostIds: () => string[];
  /** Calls back with each read of a machine's resource usage, until unsubscribed. */
  onMachineRead: (listener: (usage: MachineResourceUsage) => void) => () => void;
  broadcast: (alerts: DiskSpaceAlert[]) => void;
}

/**
 * Watches the disks of this computer and of SSH hosts with workspaces while Komla runs, and tells
 * every window which ones are running out of space.
 */
export class DiskSpaceService {
  private alerts: DiskSpaceAlert[] = [];
  private timers: ReturnType<typeof setInterval>[] = [];
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly dependencies: DiskSpaceServiceDependencies) {}

  get(): DiskSpaceAlert[] {
    return this.alerts;
  }

  start(): void {
    if (this.timers.length > 0) return;
    // Whatever reads a machine, the status bar or the popover, gives its disks too.
    this.unsubscribe = this.dependencies.onMachineRead((usage) => {
      if (!usage.error && usage.machine.disks)
        this.record(usage.hostId ?? null, usage.machine.disks);
    });
    void this.checkLocal();
    this.timers.push(
      setInterval(() => void this.checkLocal(), LOCAL_INTERVAL_MS),
      setInterval(() => void this.checkHosts(), HOST_INTERVAL_MS)
    );
    for (const timer of this.timers) timer.unref?.();
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** A machine's disks as just read, by this service or by a resource usage read. */
  record(hostId: string | null, disks: DiskSpace[]): void {
    const others = this.alerts.filter((alert) => alert.hostId !== hostId);
    const next = [...others, ...diskAlerts(hostId, disks, this.alerts)];
    if (JSON.stringify(next) === JSON.stringify(this.alerts)) return;
    this.alerts = next;
    this.dependencies.broadcast(next);
  }

  async checkLocal(): Promise<void> {
    this.record(null, await this.dependencies.readLocal());
  }

  async checkHosts(): Promise<void> {
    const hostIds = this.dependencies.hostIds();
    // A host whose workspaces are all gone is no longer watched.
    const gone = this.alerts.filter(
      (alert) => alert.hostId !== null && !hostIds.includes(alert.hostId)
    );
    for (const hostId of new Set(gone.map((alert) => alert.hostId!))) this.record(hostId, []);
    await Promise.all(
      hostIds.map(async (hostId) => {
        const disks = await this.dependencies.readHost(hostId);
        // A host that can't be read keeps the alerts it had.
        if (disks) this.record(hostId, disks);
      })
    );
  }
}

export const diskSpaceService = new DiskSpaceService({
  readLocal: () => readLocalDisks(localDiskFolders()),
  readHost: async (hostId) => {
    const usage = await resourceUsageService.get(hostId, {
      prompt: false,
      // A read the bar or the popover made recently serves.
      maxAgeMs: HOST_INTERVAL_MS / 2,
    });
    return usage.error ? null : (usage.machine.disks ?? null);
  },
  hostIds: hostsWithWorkspaces,
  onMachineRead: (listener) => resourceUsageService.onRead(listener),
  broadcast: (alerts) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) sendIpcEvent(window.webContents, IPC.DISK_SPACE_CHANGED, alerts);
    }
  },
});
