/** @vitest-environment jsdom */
import { describe, expect, it } from 'vitest';

import {
  errorReason,
  machinesSummary,
} from '../../../../../src/renderer/components/layout/status-bar/ResourceUsageSegment';

import type { MachineResourceUsage } from '../../../../../src/shared/types/resource-usage';

const GB = 1024 ** 3;

function usage(cpuPercent: number, usedGb: number, error?: string): MachineResourceUsage {
  return {
    machine: {
      cores: 4,
      cpuPercent,
      memoryTotalBytes: 16 * GB,
      memoryAvailableBytes: (16 - usedGb) * GB,
    },
    workspaces: [],
    komla: [],
    otherProcesses: { cpuPercent: 0, memoryBytes: 0 },
    error,
  };
}

const machine = (name: string, reading: MachineResourceUsage | null) => ({
  hostId: name,
  name,
  usage: reading,
});

describe('machinesSummary', () => {
  it('says all is calm once every machine answered and none is nearly full', () => {
    expect(machinesSummary([machine('a', usage(100, 4)), machine('b', usage(40, 8))])).toBe(
      'All calm.'
    );
  });

  it('waits for a CPU figure before calling a machine calm', () => {
    const first = { ...usage(0, 4), machine: { ...usage(0, 4).machine, cpuPercent: null } };
    first.otherProcesses = { cpuPercent: null, memoryBytes: 0 };
    expect(machinesSummary([machine('a', first)])).toBeNull();
  });

  it('calls a machine calm without its core count, once its processes have CPU', () => {
    const noCores = { ...usage(100, 4), machine: { ...usage(100, 4).machine, cores: null } };
    expect(machinesSummary([machine('a', noCores)])).toBe('All calm.');
  });

  it('waits for the rest before calling them calm', () => {
    expect(machinesSummary([machine('a', usage(100, 4)), machine('b', null)])).toBeNull();
    expect(machinesSummary([machine('a', usage(380, 4)), machine('b', null)])).toBe(
      'a is nearly full.'
    );
  });

  it('names machines nearly full by CPU or memory, and those it could not read', () => {
    expect(
      machinesSummary([
        machine('a', usage(360, 4)),
        machine('b', usage(10, 14)),
        machine('c', usage(10, 2)),
        machine('d', usage(0, 0, 'ssh: Connection refused')),
      ])
    ).toBe("a and b are nearly full. d couldn't be read. The other is calm.");
  });
});

describe('errorReason', () => {
  it("finds ssh's reason under the command that failed", () => {
    expect(
      errorReason(
        "Command failed: ssh -o BatchMode=yes devbox sh -c 'ps -eo pid,ppid'\nssh: connect to host devbox port 22: Connection refused\n"
      )
    ).toBe('ssh: connect to host devbox port 22: Connection refused');
  });

  it("finds Windows PowerShell's message above its position and category lines", () => {
    expect(
      errorReason(
        'Command failed: powershell.exe -NoProfile -EncodedCommand SQBtAHAA\r\n#< CLIXML\r\nGet-CimInstance : Access denied\r\nAt line:3 char:5\r\n+ Get-CimInstance Win32_Process\r\n+ ~~~~~~~~~~~~~~~\r\n    + CategoryInfo          : PermissionDenied\r\n    + FullyQualifiedErrorId : HRESULT 0x80041003\r\n'
      )
    ).toBe('Get-CimInstance : Access denied');
  });

  it('keeps a one-line error as it is', () => {
    expect(errorReason('Needs a password or passphrase; open resource usage to enter it')).toBe(
      'Needs a password or passphrase; open resource usage to enter it'
    );
  });
});
