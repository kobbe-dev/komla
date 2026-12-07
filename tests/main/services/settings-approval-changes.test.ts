import { describe, expect, it } from 'vitest';

import {
  describeActionChanges,
  describeSetupChanges,
  diffApprovalChange,
} from '../../../src/main/services/settings-approval-changes';

import type { Action, AgentPreset, SetupStep } from '../../../src/shared/types';

describe('settings-approval-changes', () => {
  describe('diffApprovalChange', () => {
    it('records previousContent, added/removed moreContent, renamed title, and duplicate detail labels safely', () => {
      const result = diffApprovalChange(
        {
          kind: 'status-item',
          title: 'Old Title',
          contentLabel: 'Command',
          content: 'echo old',
          moreContent: [
            { label: 'Keep', content: 'same' },
            { label: 'Edit', content: 'before-edit' },
            { label: 'Remove', content: 'removed-cmd' },
          ],
          details: [
            { label: 'Agent', value: 'Claude' },
            { label: 'Agent', value: 'High' },
            { label: 'Timeout', value: '30s' },
          ],
        },
        {
          kind: 'status-item',
          title: 'New Title',
          contentLabel: 'Command',
          content: 'echo new',
          moreContent: [
            { label: 'Keep', content: 'same' },
            { label: 'Edit', content: 'after-edit' },
            { label: 'Add', content: 'added-cmd' },
          ],
          details: [
            { label: 'Agent', value: 'Claude' },
            { label: 'Agent', value: 'Max' },
            { label: 'Projects', value: 'komla' },
          ],
        }
      );

      expect(result).toEqual({
        operation: 'edit',
        kind: 'status-item',
        title: 'New Title',
        contentLabel: 'Command',
        content: 'echo new',
        previousContent: 'echo old',
        moreContent: [
          { label: 'Keep', content: 'same' },
          { label: 'Edit', content: 'after-edit', previous: 'before-edit' },
          { label: 'Add', content: 'added-cmd', previous: '' },
          { label: 'Remove', content: '', previous: 'removed-cmd' },
        ],
        details: [
          { label: 'Name', value: 'New Title', previous: 'Old Title' },
          { label: 'Agent', value: 'Claude' },
          { label: 'Agent', value: 'Max', previous: 'High' },
          { label: 'Projects', value: 'komla', previous: 'Not set' },
          { label: 'Timeout', value: 'Not set', previous: '30s' },
        ],
      });
    });

    it('does not emit duplicate Name details when before already contains a Name detail', () => {
      const result = diffApprovalChange(
        {
          kind: 'action',
          title: 'Old',
          details: [{ label: 'Name', value: 'Old' }],
        },
        {
          kind: 'action',
          title: 'New',
          details: [],
        }
      );

      expect(result.details).toEqual([{ label: 'Name', value: 'Not set', previous: 'Old' }]);
    });

    it('handles content added from undefined and removed to undefined', () => {
      const added = diffApprovalChange(
        { kind: 'sidebar-panel', title: 'Panel', details: [] },
        {
          kind: 'sidebar-panel',
          title: 'Panel',
          contentLabel: 'Command',
          content: 'ls',
          details: [],
        }
      );
      expect(added).toMatchObject({ contentLabel: 'Command', content: 'ls', previousContent: '' });

      const removed = diffApprovalChange(
        {
          kind: 'sidebar-panel',
          title: 'Panel',
          contentLabel: 'Command',
          content: 'ls',
          details: [],
        },
        { kind: 'sidebar-panel', title: 'Panel', details: [] }
      );
      expect(removed).toMatchObject({
        contentLabel: 'Command',
        content: '',
        previousContent: 'ls',
      });
    });
  });

  describe('describeActionChanges', () => {
    const presets: AgentPreset[] = [];

    it('diffs edited action content, type, and title', () => {
      const before: Action[] = [{ id: 'a1', title: 'Lint', type: 'prompt', content: 'Run lint' }];
      const after: Action[] = [
        { id: 'a1', title: 'Lint & test', type: 'command', content: 'npm run lint' },
      ];

      expect(describeActionChanges(before, after, presets)).toEqual([
        {
          operation: 'edit',
          kind: 'action',
          title: 'Lint & test',
          contentLabel: 'Command',
          content: 'npm run lint',
          previousContent: 'Run lint',
          details: [
            { label: 'Name', value: 'Lint & test', previous: 'Lint' },
            { label: 'Type', value: 'Command', previous: 'Prompt' },
          ],
        },
      ]);
    });
  });

  describe('describeSetupChanges', () => {
    it('diffs trash cleanup edits and clears script cleanly when disabled', () => {
      const base = {
        setupSteps: [] as SetupStep[],
        agentPlacement: 'tab' as const,
        agentLayoutOrder: 0,
        trashCleanupScript: 'rm -rf dist',
      };

      const edited = describeSetupChanges(
        base,
        { ...base, trashCleanupScript: 'rm -rf dist build' },
        []
      );
      expect(edited).toEqual([
        {
          operation: 'change',
          kind: 'trash-cleanup',
          title: 'Trash cleanup',
          contentLabel: 'Script',
          content: 'rm -rf dist build',
          previousContent: 'rm -rf dist',
          details: [],
        },
      ]);

      const disabled = describeSetupChanges(base, { ...base, trashCleanupScript: '' }, []);
      expect(disabled).toEqual([
        {
          operation: 'change',
          kind: 'trash-cleanup',
          title: 'Trash cleanup',
          contentLabel: 'Script',
          content: '',
          previousContent: 'rm -rf dist',
          details: [{ label: 'Status', value: 'Disabled', previous: 'Enabled' }],
        },
      ]);
    });

    it('resolves previous setup step action against beforeActions', () => {
      const beforeActions: Action[] = [
        { id: 'act-old', title: 'Old install', type: 'command', content: 'npm ci' },
      ];
      const afterActions: Action[] = [
        { id: 'act-new', title: 'New install', type: 'command', content: 'pnpm install' },
      ];
      const beforeStep: SetupStep = {
        id: 'step-1',
        name: 'Install',
        actionId: 'act-old',
        command: '',
        placement: 'tab',
        destination: 'workspace-repository',
        trigger: 'workspace-creation',
      };
      const afterStep: SetupStep = {
        ...beforeStep,
        actionId: 'act-new',
      };

      const changes = describeSetupChanges(
        {
          setupSteps: [beforeStep],
          agentPlacement: 'tab',
          agentLayoutOrder: 0,
          trashCleanupScript: '',
        },
        {
          setupSteps: [afterStep],
          agentPlacement: 'tab',
          agentLayoutOrder: 0,
          trashCleanupScript: '',
        },
        afterActions,
        beforeActions
      );

      expect(changes).toEqual([
        expect.objectContaining({
          operation: 'edit',
          kind: 'setup-step',
          content: 'pnpm install',
          previousContent: 'npm ci',
          details: expect.arrayContaining([
            { label: 'Quick command', value: 'New install', previous: 'Old install' },
          ]),
        }),
      ]);
    });
  });
});
