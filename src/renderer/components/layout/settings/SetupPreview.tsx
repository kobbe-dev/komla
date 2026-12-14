import {
  CaretRight,
  Cloud,
  Desktop,
  Robot,
  TerminalWindow,
  Browser,
  Note,
  LockKey,
  Warning,
} from '@phosphor-icons/react';
import React from 'react';

import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { useSshHostsStore } from '@/stores/ssh-hosts.store';

import { localCopyUnsupported } from '../../../../shared/lib/local-copy-support';
import { setupPlan, type SetupPlanRow } from '../../../../shared/lib/setup-plan';
import { setupRule } from '../../../../shared/lib/setup-target';

import type { Action, SetupStep, SecretFileStatus } from '@/types';

interface PreviewProps {
  steps: SetupStep[];
  agentLayoutOrder: number;
  actions: Map<string, Action>;
  secretFiles: Record<string, SecretFileStatus>;
  keychain?: boolean;
  pendingSecrets: ReadonlySet<string>;
  onEdit: (index: number) => void;
}

export function SetupPreview(props: PreviewProps) {
  const hosts = useSshHostsStore((state) => state.hosts).filter((host) => !host.setupPending);
  const [machine, setMachine] = React.useState('');
  const host = hosts.find((h) => h.id === machine) ?? hosts[0];
  const showSsh = !!host || props.steps.some((step) => setupRule(step.destination).scope === 'ssh');
  const supported =
    !!host && !localCopyUnsupported(window.api.platform, host?.capabilities?.localCopy);
  return (
    <div className="space-y-4">
      <PlanCard {...props} title="Local workspace" ssh={false} supported />
      {showSsh && (
        <PlanCard {...props} title="SSH workspace" ssh supported={supported}>
          {hosts.length > 1 ? (
            <Select
              compact
              aria-label="SSH host"
              value={host?.id}
              onChange={(e) => setMachine(e.target.value)}
            >
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </Select>
          ) : (
            <span className="truncate text-xs text-muted-foreground">
              {host?.name ?? 'No SSH host configured'}
            </span>
          )}
        </PlanCard>
      )}
    </div>
  );
}

const places = {
  local: 'This computer',
  ssh: 'SSH host',
  'local-copy': 'This computer · Local copy',
  window: 'Komla window',
};

function PlanCard({
  steps,
  agentLayoutOrder,
  actions,
  secretFiles,
  keychain,
  pendingSecrets,
  onEdit,
  title,
  ssh,
  supported,
  children,
}: PreviewProps & {
  title: string;
  ssh: boolean;
  supported: boolean;
  children?: React.ReactNode;
}) {
  const rows = setupPlan({ steps, agentLayoutOrder, actions, ssh, localCopySupported: supported });
  const Icon = ssh ? Cloud : Desktop;
  return (
    <section className="overflow-hidden rounded-xl border border-border/60 bg-card/60">
      <div className="flex items-center justify-between gap-3 border-b border-border/50 bg-muted/30 px-4 py-3">
        <h4 className="flex shrink-0 items-center gap-2 text-sm font-medium">
          <Icon className="size-4 text-muted-foreground" />
          {title}
        </h4>
        {children}
      </div>
      <ol aria-label={title} className="divide-y divide-border/40">
        {rows.map((row) => {
          const step = row.stepIndex === null ? undefined : steps[row.stepIndex];
          return (
            <PlanItem
              key={row.stepIndex ?? 'agent'}
              row={row}
              step={step}
              action={step?.actionId ? actions.get(step.actionId) : undefined}
              secretWarning={
                step?.kind === 'secret-file'
                  ? secretProblem(secretFiles[step.id], keychain, pendingSecrets.has(step.id))
                  : undefined
              }
              onEdit={onEdit}
            />
          );
        })}
      </ol>
      {ssh && (
        <p className="border-t border-border/50 px-4 py-2 text-xs text-muted-foreground">
          SSH automations skip Workspace Setup.
        </p>
      )}
    </section>
  );
}

function secretProblem(
  status: SecretFileStatus | undefined,
  keychain: boolean | undefined,
  pending: boolean
) {
  if (pending) return 'Secret contents pending save';
  if (!status) return 'Secret file needs contents';
  if (status.storage === 'keychain' && keychain === false) return 'Keychain unavailable';
  return undefined;
}

function PlanItem({
  row,
  step,
  action,
  secretWarning,
  onEdit,
}: {
  row: SetupPlanRow;
  step?: SetupStep;
  action?: Action;
  secretWarning?: string;
  onEdit: PreviewProps['onEdit'];
}) {
  const warning = [row.warning, secretWarning].filter(Boolean).join(' · ');
  const line = (
    <>
      {stepIcon(step, action)}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium">{row.name}</span>
        <span className="block text-xs text-muted-foreground">
          {row.when === 'creation' ? 'On creation only' : 'Every start'}
        </span>
        {warning && (
          <span className="flex items-center gap-1 text-xs text-warning">
            <Warning />
            {warning}
          </span>
        )}
      </span>
      <span className="max-w-[46%] text-right text-xs text-muted-foreground">
        {places[row.location]}
      </span>
    </>
  );
  const index = row.stepIndex;
  if (!step || index === null)
    return <li className="flex items-center gap-3 py-3 pr-11 pl-4">{line}</li>;
  return (
    <li>
      <details className="group">
        <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-muted/40">
          {line}
          <CaretRight className="size-4 shrink-0 text-muted-foreground group-open:rotate-90" />
        </summary>
        <div className="flex items-start gap-3 pr-4 pb-3 pl-11">
          <code className="min-w-0 flex-1 rounded-md bg-muted/50 px-2 py-1.5 text-xs break-words whitespace-pre-wrap">
            {stepDetail(step, action)}
          </code>
          <Button size="sm" variant="outline" onClick={() => onEdit(index)}>
            Edit step
          </Button>
        </div>
      </details>
    </li>
  );
}

function stepIcon(step?: SetupStep, action?: Action) {
  const className = 'size-4 shrink-0 text-muted-foreground';
  if (!step || step.agent || (action && action.type !== 'command'))
    return <Robot className={className} />;
  if (step.kind === 'browser') return <Browser className={className} />;
  if (step.kind === 'note') return <Note className={className} />;
  if (step.kind === 'secret-file') return <LockKey className={className} />;
  return <TerminalWindow className={className} />;
}

function stepDetail(step: SetupStep, action?: Action) {
  if (step.kind === 'secret-file') return step.file || 'No path set';
  if (step.kind === 'browser') return step.urls?.join('\n') || 'Open the development server';
  if (step.kind === 'note') return 'Open a blank note';
  if (step.agent) return 'Start another agent';
  if (step.actionId) return action?.content || 'Missing Quick Command';
  return step.command || 'Open a terminal';
}
