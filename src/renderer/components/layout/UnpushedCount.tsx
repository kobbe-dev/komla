import { CloudArrowDown, CloudArrowUp, CloudWarning } from '@phosphor-icons/react';

/**
 * Commits origin doesn't have, as a cloud and a count. ↑N is reserved for commits ahead of the
 * target branch, so the two never read as the same number.
 */
export function UnpushedCount({ count }: { count: number }) {
  return (
    <span className="flex items-center gap-0.5 text-xs text-ahead">
      <CloudArrowUp className="size-3.5" aria-hidden />
      {count}
      <span className="sr-only"> not pushed</span>
    </span>
  );
}

/** Commits on origin this branch doesn't have yet; ↓N is reserved for the target branch. */
export function BehindRemoteCount({ count }: { count: number }) {
  return (
    <span className="flex items-center gap-0.5 text-xs text-behind">
      <CloudArrowDown className="size-3.5" aria-hidden />
      {count}
      <span className="sr-only"> to pull</span>
    </span>
  );
}

/**
 * A branch against its copy on origin, as one cloud without a count for the status bar, where
 * the numbers are kept for ↑/↓ against the target: up for commits to push, down for commits to
 * pull, a warning for both. The counts are read out, and shown in the tooltip and menu.
 */
export function OriginSyncMark({ ahead, behind }: { ahead: number; behind: number }) {
  if (ahead === 0 && behind === 0) return null;
  const label = [ahead > 0 && `${ahead} not pushed`, behind > 0 && `${behind} to pull`]
    .filter(Boolean)
    .join(', ');
  const Icon = ahead > 0 && behind > 0 ? CloudWarning : ahead > 0 ? CloudArrowUp : CloudArrowDown;
  const color = ahead > 0 && behind > 0 ? 'text-warning' : ahead > 0 ? 'text-ahead' : 'text-behind';
  return (
    <span className={`flex items-center ${color}`}>
      <Icon className="size-3.5" aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}
