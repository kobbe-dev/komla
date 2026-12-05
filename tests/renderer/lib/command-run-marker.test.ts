import { describe, expect, it } from 'vitest';

import {
  commandRunMarker,
  commandRunMarkerLabel,
} from '../../../src/renderer/lib/command-run-marker';

describe('commandRunMarker', () => {
  it('shows a quiet command running, and one that failed, but not one that ended well', () => {
    expect(
      commandRunMarker([{ quietCommand: true, commandRun: { running: true, startedAt: 1 } }])
    ).toEqual({ kind: 'running' });
    expect(
      commandRunMarker([
        { quietCommand: true, commandRun: { running: true, startedAt: 1 } },
        {
          quietCommand: true,
          commandRun: { running: false, startedAt: 1, exitCode: 2, message: 'npm test failed' },
        },
      ])
    ).toEqual({ kind: 'failed', exitCode: 2, message: 'npm test failed' });
    expect(
      commandRunMarker([
        { quietCommand: true, commandRun: { running: false, startedAt: 1, exitCode: 0 } },
      ])
    ).toBeUndefined();
    // Stopped with Ctrl-C, it said nothing of how it went.
    expect(
      commandRunMarker([{ quietCommand: true, commandRun: { running: false, startedAt: 1 } }])
    ).toBeUndefined();
    expect(commandRunMarker([{}])).toBeUndefined();
  });

  it('labels the marker for its tooltip', () => {
    expect(commandRunMarkerLabel({ kind: 'running' })).toBe('Command running');
    expect(commandRunMarkerLabel({ kind: 'failed', exitCode: 1 })).toBe(
      'Command failed with exit code 1'
    );
  });
});
