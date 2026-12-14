import React from 'react';

import { Select } from '@/components/ui/select';
import { useSshHostsStore } from '@/stores/ssh-hosts.store';

import { localCopyUnsupported } from '../../../../shared/lib/local-copy-support';
import { setupStepPane } from '../../../../shared/lib/setup-panes';
import {
  desktopPathVariableIn,
  setupLocation,
  setupRule,
  shouldRunSetupStep,
} from '../../../../shared/lib/setup-target';

import type { Action, SetupStep, SshHost } from '@/types';

export function SetupPreview({
  steps,
  agentLayoutOrder,
  actions,
}: {
  steps: SetupStep[];
  agentLayoutOrder: number;
  actions: Map<string, Action>;
}) {
  const hosts = useSshHostsStore((state) => state.hosts);
  const [machine, setMachine] = React.useState('');
  const [phase, setPhase] = React.useState<'create' | 'start'>('create');
  const host = hosts.find((h) => h.id === machine);
  const rows = previewRows(steps, agentLayoutOrder, actions, host, phase);
  return (
    <details className="mb-3 rounded-xl border border-border/60 bg-card/50 px-4 py-3 text-xs">
      <summary className="cursor-pointer font-medium">Preview setup</summary>
      <div className="mt-3 flex flex-wrap gap-2">
        {hosts.length > 0 && (
          <Select
            compact
            aria-label="Preview workspace"
            value={host?.id ?? ''}
            onChange={(e) => setMachine(e.target.value)}
          >
            <option value="">Local workspace</option>
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                SSH · {h.name}
              </option>
            ))}
          </Select>
        )}
        <Select
          compact
          aria-label="Preview when"
          value={phase}
          onChange={(e) => setPhase(e.target.value === 'create' ? 'create' : 'start')}
        >
          <option value="create">On creation</option>
          <option value="start">On restart</option>
        </Select>
      </div>
      <ol className="mt-2 divide-y divide-border/50">
        {rows.map(({ name, place, warning }, index) => (
          <li key={index} className="flex items-center gap-3 py-2">
            <span className="text-muted-foreground">{index + 1}</span>
            <span className="flex-1 truncate">{name}</span>
            <span className={warning ? 'text-warning' : 'text-muted-foreground'}>{place}</span>
          </li>
        ))}
      </ol>
      {host && <p className="mt-1 text-muted-foreground">SSH automations skip Workspace Setup.</p>}
    </details>
  );
}

function previewRows(
  steps: SetupStep[],
  agentLayoutOrder: number,
  actions: Map<string, Action>,
  host: SshHost | undefined,
  phase: 'create' | 'start'
) {
  const ssh = !!host;
  const rows: { name: string; place: string; warning?: boolean }[] = [];
  const workspace = ssh ? 'SSH host' : 'This computer';
  const unavailable = localCopyUnsupported(window.api.platform, host?.capabilities?.localCopy);
  const copy = {
    place: unavailable ? 'Local copy unavailable' : 'This computer · Local copy',
    warning: unavailable,
  };
  const ordered: (SetupStep | null)[] = [...steps];
  ordered.splice(Math.max(0, agentLayoutOrder), 0, null);
  for (const step of ordered) {
    if (!step) {
      rows.push({ name: 'Agent', place: workspace });
      continue;
    }
    if (!shouldRunSetupStep(step, phase)) continue;
    const name = step.name || 'Unnamed';
    if (setupStepPane(step)) {
      rows.push({ name, place: 'Komla window' });
      continue;
    }
    const location = setupLocation(step.destination, ssh);
    if (!location) continue;
    const action = step.actionId ? actions.get(step.actionId) : undefined;
    if (step.actionId && !action) {
      rows.push({ name, place: 'Missing Quick Command', warning: true });
      continue;
    }
    const launchesAgent = step.agent || (action && action.type !== 'command');
    if (launchesAgent && setupRule(step.destination).target === 'desktop') {
      rows.push({ name, place: 'Requires workspace machine', warning: true });
      continue;
    }
    if (!launchesAgent && step.kind !== 'secret-file') {
      const command = action?.content ?? step.command;
      if (step.placement === 'background' && !command.trim()) continue;
      if (ssh && location === 'workspace' && desktopPathVariableIn(command)) {
        rows.push({ name, place: 'Desktop path unavailable on SSH', warning: true });
        continue;
      }
    }
    rows.push({ name, ...(location === 'local-copy' ? copy : { place: workspace }) });
  }
  return rows;
}
