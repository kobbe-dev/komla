import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock('../../../../src/main/services/resource-usage/resource-usage.service', () => ({
  localDiskFolders: () => [],
  resourceUsageService: { get: vi.fn(), onRead: vi.fn() },
}));
vi.mock('../../../../src/main/services/workspace.service', () => ({
  workspaceService: { list: () => [] },
}));

import {
  DiskSpaceService,
  type DiskSpaceServiceDependencies,
} from '../../../../src/main/services/resource-usage/disk-space.service';

import type { DiskSpace, MachineResourceUsage } from '../../../../src/shared/types/resource-usage';

const GB = 1024 ** 3;

function disk(freeGb: number, mountPoint = '/'): DiskSpace {
  return { mountPoint, totalBytes: 500 * GB, freeBytes: freeGb * GB };
}

function setup(overrides: Partial<DiskSpaceServiceDependencies> = {}) {
  const broadcast = vi.fn();
  let onRead: ((usage: MachineResourceUsage) => void) | undefined;
  const service = new DiskSpaceService({
    readLocal: async () => [],
    readHost: async () => null,
    hostIds: () => [],
    onMachineRead: (listener) => {
      onRead = listener;
      return () => (onRead = undefined);
    },
    broadcast,
    ...overrides,
  });
  return { service, broadcast, read: (usage: MachineResourceUsage) => onRead?.(usage) };
}

describe('DiskSpaceService', () => {
  it('tells windows only when an alert comes, changes or goes', async () => {
    const readLocal = vi.fn<() => Promise<DiskSpace[]>>();
    const { service, broadcast } = setup({ readLocal });

    readLocal.mockResolvedValue([disk(50)]);
    await service.checkLocal();
    expect(broadcast).not.toHaveBeenCalled();

    readLocal.mockResolvedValue([disk(8)]);
    await service.checkLocal();
    expect(broadcast).toHaveBeenLastCalledWith([{ ...disk(8), hostId: null, level: 'low' }]);

    readLocal.mockResolvedValue([disk(50)]);
    await service.checkLocal();
    expect(broadcast).toHaveBeenLastCalledWith([]);
    expect(service.get()).toEqual([]);
  });

  it('keeps a host that could not be read as it was, and forgets one without workspaces', async () => {
    const readHost = vi.fn<(hostId: string) => Promise<DiskSpace[] | null>>();
    const hostIds = vi.fn(() => ['devbox']);
    const { service } = setup({ readHost, hostIds });

    readHost.mockResolvedValue([disk(1, '/home')]);
    await service.checkHosts();
    expect(service.get()).toEqual([{ ...disk(1, '/home'), hostId: 'devbox', level: 'critical' }]);

    readHost.mockResolvedValue(null);
    await service.checkHosts();
    expect(service.get()).toHaveLength(1);

    hostIds.mockReturnValue([]);
    await service.checkHosts();
    expect(service.get()).toEqual([]);
  });

  it('takes the disks of a machine whatever read it, and stops when stopped', () => {
    const { service, read } = setup();
    service.start();
    read({
      hostId: 'devbox',
      machine: {
        cores: 1,
        cpuPercent: null,
        memoryTotalBytes: null,
        memoryAvailableBytes: null,
        disks: [disk(5)],
      },
      workspaces: [],
      komla: [],
      otherProcesses: { cpuPercent: null, memoryBytes: 0 },
    });
    service.stop();
    expect(service.get()).toEqual([{ ...disk(5), hostId: 'devbox', level: 'low' }]);
  });
});
