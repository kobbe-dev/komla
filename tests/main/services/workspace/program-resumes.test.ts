import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/main/lib/wsl', () => ({ isWslMode: () => false }));

import {
  forgetProgramResume,
  isResumableProgram,
  planRestoredTerminals,
  programResumeCommand,
  remoteProgramResumeCommand,
  readRestartResumes,
  recordProgramResume,
  restoreProgramResume,
  resumeHost,
  runsOnSshHost,
  takeRestartResumes,
} from '../../../../src/main/services/workspace/program-resumes';
import { pinPlatform } from '../../../helpers/platform';

import type { Workspace } from '../../../../src/shared/types';

// The programs the agent presets start.
const PRESETS = ['claude', 'pi'];

function workspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: 'ws-1',
    terminals: [
      { id: 't1', name: 'One', status: 'running', createdAt: 1 },
      { id: 't2', name: 'Two', status: 'running', createdAt: 2 },
    ],
    ...overrides,
  } as Workspace;
}

describe('program resumes', () => {
  it('resumes only programs an agent preset starts, by name or path', () => {
    expect(isResumableProgram(['pi', '--session', 'x'], PRESETS, 'linux')).toBe(true);
    expect(isResumableProgram(['/usr/local/bin/claude', '-r', 'x'], PRESETS, 'linux')).toBe(true);
    expect(isResumableProgram(['vim'], PRESETS, 'linux')).toBe(false);
    expect(isResumableProgram(['Pi'], PRESETS, 'linux')).toBe(false);
  });

  it('never takes a launcher or shell a preset starts its agent with for the agent', () => {
    const executables = ['npx', 'bash', 'claude'];
    expect(isResumableProgram(['npx', 'other-package'], executables, 'linux')).toBe(false);
    expect(isResumableProgram(['/bin/bash', '-c', 'x'], executables, 'linux')).toBe(false);
    expect(isResumableProgram(['NPX.CMD', 'x'], executables, 'win32')).toBe(false);
    expect(isResumableProgram(['claude'], executables, 'linux')).toBe(true);
  });

  it('matches Windows programs without case or extension', () => {
    expect(isResumableProgram(['C:\\tools\\PI.CMD', '--session', 'x'], PRESETS, 'win32')).toBe(
      true
    );
    expect(isResumableProgram(['claude.exe'], PRESETS, 'win32')).toBe(true);
  });

  it("records a local agent's command, and forgets it", () => {
    const ws = workspace();
    expect(recordProgramResume(ws, 't1', { argv: ['pi', '--session', 'a'] }, PRESETS)).toBe(true);
    expect(recordProgramResume(ws, 't1', { argv: ['pi', '--session', 'a'] }, PRESETS)).toBe(false);
    expect(ws.programResumes).toEqual({ t1: { argv: ['pi', '--session', 'a'] } });

    expect(recordProgramResume(ws, 't1', null, PRESETS)).toBe(true);
    expect(ws.programResumes).toBeUndefined();
  });

  it("leaves the agent's command alone when another program in its Terminal reports", () => {
    const ws = workspace({ programResumes: { t1: { argv: ['pi'] } } });
    expect(recordProgramResume(ws, 't1', { argv: ['pi'] }, PRESETS, 10)).toBe(false);
    // An editor the agent opened reports, then exits.
    expect(recordProgramResume(ws, 't1', { argv: ['vim', '-S', 's.vim'] }, PRESETS, 20)).toBe(
      false
    );
    expect(recordProgramResume(ws, 't1', null, PRESETS, 20)).toBe(false);
    expect(ws.programResumes).toEqual({ t1: { argv: ['pi'] } });

    expect(recordProgramResume(ws, 't1', null, PRESETS, 10)).toBe(true);
    expect(ws.programResumes).toBeUndefined();
  });

  it('records nothing for a Terminal it lacks', () => {
    expect(recordProgramResume(workspace(), 'gone', { argv: ['pi'] }, PRESETS)).toBe(false);
  });

  describe('in an SSH workspace', () => {
    const ssh = (overrides: Partial<Workspace> = {}) =>
      workspace({
        backend: { kind: 'ssh' } as Workspace['backend'],
        terminals: [
          { id: 't1', name: 'One', status: 'running', createdAt: 1 },
          {
            id: 'copy',
            name: 'Copy',
            status: 'running',
            createdAt: 2,
            executionLocation: 'local-copy',
          },
        ],
        ...overrides,
      });

    beforeEach(() => pinPlatform('win32'));

    it("records an agent on the host, matched and quoted as the host's, and not a Local copy's", () => {
      const ws = ssh();
      expect(runsOnSshHost(ws, 't1')).toBe(true);
      expect(runsOnSshHost(ws, 'copy')).toBe(false);
      // Matched as the Linux host names it, not as this Windows computer would.
      expect(recordProgramResume(ws, 't1', { argv: ['pi'] }, ['PI.CMD'])).toBe(false);
      expect(
        recordProgramResume(ws, 't1', { argv: ['pi', '-c', 'a b'], cwd: '/srv/app' }, PRESETS)
      ).toBe(true);
      expect(recordProgramResume(ws, 'copy', { argv: ['pi'] }, PRESETS)).toBe(false);
      expect(resumeHost(ws)).toEqual({ platform: 'linux', wsl: false, remote: true });
      expect(programResumeCommand(ws.programResumes!.t1, 'linux', false)).toBe(
        "cd -- '/srv/app' && 'pi' '-c' 'a b'"
      );
    });

    it("restarts with commands whose folders are on the host, which this computer can't check", () => {
      const ws = ssh({ programResumes: { t1: { argv: ['pi'], cwd: '/srv/app' } } });
      const taken = readRestartResumes(ws, 't1', PRESETS, () => false);
      expect(taken.primary).toEqual({
        terminalId: 't1',
        resume: { argv: ['pi'], cwd: '/srv/app' },
      });
    });
  });

  it('forgets a closed tab’s command only', () => {
    const ws = workspace({ programResumes: { t1: { argv: ['pi'] }, t2: { argv: ['claude'] } } });
    expect(forgetProgramResume(ws, 't1')).toBe(true);
    expect(forgetProgramResume(ws, 't1')).toBe(false);
    expect(ws.programResumes).toEqual({ t2: { argv: ['claude'] } });
  });

  it("reads the primary Terminal's command apart from the others, without gone directories", () => {
    const ws = workspace({
      programResumes: {
        t1: { argv: ['pi', '--session', 'one'] },
        t2: { argv: ['claude', '--resume', 'two'] },
        t3: { argv: ['pi', '--session', 'three'], cwd: '/gone' },
      },
    });

    expect(readRestartResumes(ws, 't2', PRESETS, (path) => path !== '/gone')).toEqual({
      primary: { terminalId: 't2', resume: { argv: ['claude', '--resume', 'two'] } },
      others: [{ terminalId: 't1', resume: { argv: ['pi', '--session', 'one'] } }],
      unusable: ['t3'],
    });
    expect(Object.keys(ws.programResumes!)).toEqual(['t1', 't2', 't3']);
  });

  it('takes them, so a second restart meanwhile runs none, and puts back one that failed', () => {
    const ws = workspace({ programResumes: { t1: { argv: ['pi'] } } });
    const taken = takeRestartResumes(ws, 't1', PRESETS);
    expect(ws.programResumes).toBeUndefined();
    expect(takeRestartResumes(ws, 't1', PRESETS)).toEqual({ others: [], unusable: [] });

    restoreProgramResume(ws, taken.primary!);
    expect(ws.programResumes).toEqual({ t1: { argv: ['pi'] } });
  });

  it('finds the primary by its saved mark only while the workspace has no primary Terminal', () => {
    const relaunched = workspace({
      terminals: [],
      programResumes: { old1: { argv: ['pi'] }, old2: { argv: ['claude'], primary: true } },
    });
    expect(readRestartResumes(relaunched, undefined, PRESETS).primary).toEqual({
      terminalId: 'old2',
      resume: { argv: ['claude'], primary: true },
    });

    // A tab the user opened since is the primary now, and its agent never reported.
    const reopened = workspace({
      programResumes: { old2: { argv: ['claude'], primary: true } },
    });
    expect(readRestartResumes(reopened, 't1', PRESETS)).toEqual({
      others: [{ terminalId: 'old2', resume: { argv: ['claude'], primary: true } }],
      unusable: [],
    });
  });

  it("puts back the primary's command marked, as its Terminal is gone after a restart", () => {
    const ws = workspace({ terminals: [] });
    restoreProgramResume(ws, { terminalId: 'old', resume: { argv: ['pi'] } }, true);
    expect(readRestartResumes(ws, undefined, PRESETS).primary?.terminalId).toBe('old');
  });

  it('runs no saved command whose preset is gone', () => {
    const ws = workspace({
      programResumes: { t1: { argv: ['pi'] }, t2: { argv: ['gone-agent'] } },
    });
    expect(readRestartResumes(ws, 't1', PRESETS)).toEqual({
      primary: { terminalId: 't1', resume: { argv: ['pi'] } },
      others: [],
      unusable: ['t2'],
    });
  });

  it("keeps no command for a setup step's Terminal, as the step starts its program again", () => {
    const ws = workspace({
      terminals: [
        { id: 't1', name: 'Reviewer', status: 'running', createdAt: 1, setupStepId: 's' },
      ],
    });
    expect(recordProgramResume(ws, 't1', { argv: ['pi', '--session', 'r'] }, PRESETS)).toBe(false);
    expect(ws.programResumes).toBeUndefined();
  });

  it('quotes each element whole for a POSIX shell', () => {
    expect(
      programResumeCommand(
        { argv: ['pi', '--session', "it's $HOME; rm -rf ~"], cwd: '/home/u/my app' },
        'linux',
        false
      )
    ).toBe(`cd -- '/home/u/my app' && 'pi' '--session' 'it'"'"'s $HOME; rm -rf ~'`);
  });

  it('calls the program with literal arguments in PowerShell', () => {
    expect(
      programResumeCommand({ argv: ['pi', '--session', 'a $b'], cwd: 'C:\\w' }, 'win32', false)
    ).toBe(
      "Set-Location -LiteralPath 'C:\\w' -ErrorAction Stop; & { $PSNativeCommandArgumentPassing = 'Legacy'; & 'pi' '--session' 'a $b' }"
    );
  });

  it("never leaves a program's text where Komla fills in its {{placeholders}}", () => {
    const resume = { argv: ['pi', '{{workspacePath}}', 'a{{b'], cwd: '/w/{{x}}' };
    const posix = programResumeCommand(resume, 'linux', false);
    expect(posix).not.toContain('{{');
    expect(posix).toBe(`cd -- '/w/{''{x}}' && 'pi' '{''{workspacePath}}' 'a{''{b'`);
    const powerShell = programResumeCommand(resume, 'win32', false);
    expect(powerShell).not.toContain('{{');
    expect(powerShell).toContain(`('{' + '{workspacePath}}')`);
  });

  it('keeps an empty argument in PowerShell, which drops a bare one', () => {
    expect(programResumeCommand({ argv: ['agent', '', 'x'] }, 'win32', false)).toBe(
      `& { $PSNativeCommandArgumentPassing = 'Legacy'; & 'agent' '""' 'x' }`
    );
  });
});

describe('planRestoredTerminals', () => {
  const pi = (terminalId: string) => ({
    terminalId,
    resume: { argv: ['pi', '--session', terminalId] },
  });
  const terminal = (terminalId: string, name = terminalId) => ({
    type: 'leaf' as const,
    pane: { kind: 'terminal' as const, terminalId, name },
  });

  it("resumes each saved terminal's agent in the layout's order, and leaves out a shell", () => {
    const layout = { tabs: [terminal('agent-c'), terminal('shell', 'Build'), terminal('agent-b')] };
    expect(planRestoredTerminals(layout, [pi('agent-b'), pi('agent-c')])).toEqual([
      { restoredFrom: 'agent-c', name: 'agent-c', resume: pi('agent-c') },
      { restoredFrom: 'agent-b', name: 'agent-b', resume: pi('agent-b') },
    ]);
  });

  it("starts an agent the layout doesn't show after the others, and a terminal only once", () => {
    const layout = { tabs: [terminal('agent-b'), terminal('agent-b')] };
    expect(planRestoredTerminals(layout, [pi('agent-c'), pi('agent-b')])).toEqual([
      { restoredFrom: 'agent-b', name: 'agent-b', resume: pi('agent-b') },
      { restoredFrom: 'agent-c', resume: pi('agent-c') },
    ]);
    expect(planRestoredTerminals(undefined, [pi('agent-c')])).toEqual([
      { restoredFrom: 'agent-c', resume: pi('agent-c') },
    ]);
  });
});

describe('remoteProgramResumeCommand', () => {
  it("runs the fallback in a folder gone from the SSH host, which Komla can't check first", () => {
    const resume = { argv: ['claude', '--resume', 'a b'], cwd: '/home/dev/sub' };
    expect(remoteProgramResumeCommand(resume, 'claude --continue')).toBe(
      "if cd -- '/home/dev/sub'; then 'claude' '--resume' 'a b'; else claude --continue; fi"
    );
    expect(remoteProgramResumeCommand(resume, null)).toBe(
      "cd -- '/home/dev/sub' && 'claude' '--resume' 'a b'"
    );
    expect(remoteProgramResumeCommand({ argv: ['claude'] }, 'claude --continue')).toBe("'claude'");
  });
});
