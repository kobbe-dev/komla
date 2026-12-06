import { GitFork, GitMerge } from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { usePushConflictStore } from '@/stores/push-conflict.store';

import type { PushConflictResolution } from '@/stores/push-conflict.store';

/** Git's message as a sentence. */
function asSentence(message: string): string {
  return /[.!?]$/.test(message) ? message : `${message}.`;
}

/**
 * Asks how to bring in what origin has before pushing again. The ways stack, so long labels
 * never push the dialog wider; the first is the default and takes the focus.
 */
export function PushConflictDialog() {
  const conflict = usePushConflictStore((s) => s.conflict);
  const resolve = usePushConflictStore((s) => s.resolve);
  const allowRebase = conflict?.options.allowRebase ?? false;

  const choices: {
    resolution: PushConflictResolution;
    label: string;
    detail: string;
    icon: React.ReactNode;
  }[] = [
    ...(allowRebase
      ? [
          {
            resolution: 'rebase-and-push' as const,
            label: 'Rebase and push',
            detail: 'Keeps history linear',
            icon: <GitFork />,
          },
        ]
      : []),
    {
      resolution: 'pull-and-push',
      label: 'Merge and push',
      detail: 'Adds a merge commit',
      icon: <GitMerge />,
    },
  ];

  return (
    <Dialog
      open={conflict !== null}
      onOpenChange={(open) => {
        if (!open) resolve('cancel');
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Push rejected</DialogTitle>
          <DialogDescription>
            {asSentence(conflict?.message ?? 'Remote has new commits')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-2">
          {choices.map((choice, index) => (
            <Button
              key={choice.resolution}
              variant={index === 0 ? 'default' : 'outline'}
              autoFocus={index === 0}
              className="h-auto justify-start gap-3 py-2 text-left whitespace-normal"
              onClick={() => resolve(choice.resolution)}
            >
              {choice.icon}
              <span className="flex min-w-0 flex-col">
                <span>{choice.label}</span>
                <span className="text-xs font-normal opacity-70">{choice.detail}</span>
              </span>
            </Button>
          ))}
          <Button variant="ghost" onClick={() => resolve('cancel')}>
            Cancel
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
