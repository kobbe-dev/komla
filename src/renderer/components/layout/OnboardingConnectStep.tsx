import { Lightbulb } from '@phosphor-icons/react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { AgentPresetIcon } from '@/components/terminal/AgentPresetIcon';
import { Callout } from '@/components/ui/callout';
import { Switch } from '@/components/ui/switch';
import { reportsOwnStatus } from '@/lib/agent-status-reports';
import { listAgentNames } from '@/utils/agent-name';

import { OnboardingStepHeader } from './OnboardingChrome';
import { agentNotificationStatus, setAgentNotifications } from './settings/agent-notifications';
import { HooksHelp, KomlaSkillHelp } from './settings/IntegrationHelp';

import type { AgentIntegrationFilter } from './settings/AgentIntegrations';
import type { KomlaSkillStatus } from '../../../shared/types/komla-skill';
import type { AgentPreset } from '@/types';

// An agent on the Launch step: its template name, the name shown for it, and its icon.
export interface LaunchAgent {
  name: string;
  label: string;
  preset: Pick<AgentPreset, 'name' | 'openCommand'>;
}

/** What Komla has set up for an agent with one-click integration. */
export interface AgentConnection {
  agent: AgentIntegrationFilter;
  notifications: boolean;
  /** What turning on its notifications changes, shown under its name. */
  changes: { label: string; value: string }[];
}

async function loadConnection(agent: AgentIntegrationFilter): Promise<AgentConnection> {
  const notifications = await agentNotificationStatus(agent);
  return {
    agent,
    notifications: notifications.isConfigured,
    changes: notifications.isConfigured
      ? []
      : [{ label: 'Adds hooks to', value: notifications.path }],
  };
}

async function loadConnections(agents: AgentIntegrationFilter[]): Promise<AgentConnection[]> {
  return Promise.all(
    agents.map(async (agent) => {
      try {
        return await loadConnection(agent);
      } catch (err) {
        console.error(`Failed to check the ${agent} integration:`, err);
        // Unknown counts as off, so the switch can still turn it on.
        return { agent, notifications: false, changes: [] };
      }
    })
  );
}

/**
 * Checks what Komla has set up for these agents while `enabled`, and turns one agent's
 * notifications on or off at a time. `errors` holds what failed in each agent's last change.
 */
export function useAgentConnections(agents: readonly AgentIntegrationFilter[], enabled: boolean) {
  const key = agents.join(',');
  const [loaded, setLoaded] = useState<{
    key: string;
    connections: AgentConnection[];
  } | null>(null);
  const [pending, setPending] = useState<AgentIntegrationFilter | null>(null);
  const [errors, setErrors] = useState<Partial<Record<AgentIntegrationFilter, string>>>({});

  useEffect(() => {
    if (!enabled || !key) return;
    let cancelled = false;
    void loadConnections(key.split(',') as AgentIntegrationFilter[]).then((connections) => {
      if (!cancelled) setLoaded({ key, connections });
    });
    return () => {
      cancelled = true;
    };
  }, [key, enabled]);

  const connections = loaded?.key === key ? loaded.connections : null;

  const toggle = async (agent: AgentIntegrationFilter, on: boolean) => {
    if (!connections || pending) return;
    setPending(agent);
    const error = await setAgentNotifications(agent, on);
    const [updated] = await loadConnections([agent]);
    setLoaded(
      (current) =>
        current && {
          ...current,
          connections: current.connections.map((c) => (c.agent === agent ? updated : c)),
        }
    );
    setErrors((current) => ({ ...current, [agent]: error || undefined }));
    setPending(null);
  };

  return { connections, pending, errors, toggle };
}

function IntegrationSwitch({
  label,
  agentLabel,
  help,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  agentLabel: string;
  /** What turning it on does, behind an info icon beside the label. */
  help: ReactNode;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <label htmlFor={id}>{label}</label>
      {help}
      <Switch
        id={id}
        aria-label={`${agentLabel} ${label}`}
        className="ml-0.5"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </div>
  );
}

/**
 * Checks the Komla skill while `enabled`, and turns it on or off for every agent at once, since it
 * goes in the shared skills folders. `addedHere` says it was turned on here and is still on, for
 * the wizard to show the launch defaults once it closes instead of stacking them on it.
 */
export function useKomlaSkill(enabled: boolean) {
  const [status, setStatus] = useState<KomlaSkillStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addedHere, setAddedHere] = useState(false);
  // Counts status checks, so only the latest one sets the switch: a check started on entering the
  // step must not undo a change made while it ran.
  const checks = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    const check = ++checks.current;
    window.api
      .getKomlaSkillStatus()
      .then((next) => check === checks.current && setStatus(next))
      .catch((err) => {
        console.error('Failed to check the Komla skill:', err);
        // Unknown counts as off, so the switch can still turn it on.
        if (check === checks.current) {
          setStatus((current) => current ?? { isConfigured: false, paths: [] });
        }
      });
    return () => {
      // Leaving the step drops the check.
      if (check === checks.current) checks.current++;
    };
  }, [enabled]);

  const toggle = async (on: boolean) => {
    if (pending) return;
    const check = ++checks.current;
    setPending(true);
    setError(null);
    try {
      await (on ? window.api.enableKomlaSkill() : window.api.disableKomlaSkill());
    } catch (err) {
      console.error('Failed to change the Komla skill:', err);
      setError(on ? 'Couldn’t add the skill' : 'Couldn’t remove the skill');
    }
    try {
      const next = await window.api.getKomlaSkillStatus();
      if (check === checks.current) setStatus(next);
      setAddedHere((current) => next.isConfigured && (on || current));
    } catch {
      // Keeps the last status.
    }
    setPending(false);
  };

  return { status, pending, error, addedHere, toggle };
}

export type KomlaSkillState = ReturnType<typeof useKomlaSkill>;

function KomlaSkillRow({ skill }: { skill: KomlaSkillState }) {
  const id = useId();
  const { status, pending, error } = skill;
  return (
    <div className="flex min-h-12 items-center gap-3 rounded-xl border border-border bg-background/40 px-4 py-2.5">
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center gap-1.5">
          <label htmlFor={id} className="text-sm font-medium">
            Komla skill
          </label>
          <KomlaSkillHelp />
        </div>
        <p className="text-xs text-muted-foreground">
          Teaches your agents the <code className="font-mono">komla</code> command, to start other
          agents, preview pages and set up projects, in any terminal.{' '}
          <a
            href={`${window.api.websiteUrl}/komla-cli`}
            className="font-medium whitespace-nowrap text-foreground/85 underline decoration-foreground/25 underline-offset-2 transition-colors hover:text-foreground hover:decoration-foreground/60"
            target="_blank"
            rel="noopener noreferrer"
          >
            CLI docs ↗
          </a>
        </p>
        {error && <p className="text-xs text-error">{error}.</p>}
      </div>
      <Switch
        id={id}
        aria-label="Komla skill"
        className="shrink-0"
        checked={status?.isConfigured ?? false}
        disabled={!status || pending}
        onCheckedChange={(on) => void skill.toggle(on)}
      />
    </div>
  );
}

// What hooks add for these agents. Notifications work without them only when every agent here
// reports its own status.
function connectSummary(
  agents: OnboardingConnectStepProps['agents'],
  others: LaunchAgent[]
): string {
  if (others.length > 0 || !agents.every((agent) => reportsOwnStatus(agent.filter))) {
    return 'Hooks tell Komla when an agent finishes or needs you, and name each workspace after its task. We recommend turning them on.';
  }
  const status =
    agents.length > 1
      ? 'They already tell Komla when they finish or need you.'
      : 'It already tells Komla when it finishes or needs you.';
  return `${status} Hooks add workspace names that follow your task, and mark done only once a turn has really finished. Recommended.`;
}

interface OnboardingConnectStepProps {
  /** Agents with one-click integration, each with the integration it uses. */
  agents: (LaunchAgent & { filter: AgentIntegrationFilter })[];
  /** Agents that set up their own integration, later from Tips. */
  others: LaunchAgent[];
  connections: AgentConnection[] | null;
  /** The agent whose notifications are being turned on or off. */
  pending: AgentIntegrationFilter | null;
  /** What failed in each agent's last change. */
  errors: Partial<Record<AgentIntegrationFilter, string>>;
  onToggle: (agent: AgentIntegrationFilter, on: boolean) => void;
  /** The Komla skill, one switch for every agent. */
  skill: KomlaSkillState;
}

export function OnboardingConnectStep({
  agents,
  others,
  connections,
  pending,
  errors,
  onToggle,
  skill,
}: OnboardingConnectStepProps) {
  const total = agents.length + others.length;
  const othersNames = listAgentNames(others.map((agent) => agent.label));
  const othersTitle = `${othersNames} can set ${others.length > 1 ? 'themselves' : 'itself'} up`;

  return (
    <div className="space-y-5">
      <OnboardingStepHeader
        title={`Connect your ${total > 1 ? 'agents' : 'agent'}`}
        description={connectSummary(agents, others)}
      />

      {agents.length > 0 && (
        <div className="space-y-2">
          <ul
            aria-label="Agents with one-click setup"
            className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-background/40"
          >
            {agents.map((agent) => {
              const connection = connections?.find((c) => c.agent === agent.filter);
              const error = errors[agent.filter];
              const switchDisabled = !connection || pending !== null;
              return (
                <li key={agent.name} className="flex min-h-12 items-center gap-3 px-4 py-2.5">
                  <AgentPresetIcon preset={agent.preset} className="size-4 shrink-0" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-sm font-medium">{agent.label}</p>
                    {connection?.changes.map((change) => (
                      <p key={change.label} className="text-xs text-muted-foreground">
                        {change.label}{' '}
                        <code className="font-mono break-all text-foreground/80">
                          {change.value}
                        </code>
                      </p>
                    ))}
                    {agent.filter === 'codex' && (
                      <p className="text-xs text-muted-foreground">
                        Codex asks you to approve Komla’s hooks: run{' '}
                        <code className="font-mono">/hooks</code> in Codex.
                      </p>
                    )}
                    {error && <p className="text-xs text-error">{error}.</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-4">
                    <IntegrationSwitch
                      label="Hooks"
                      agentLabel={agent.label}
                      help={<HooksHelp agent={agent.label} integration={agent.filter} />}
                      checked={connection?.notifications ?? false}
                      disabled={switchDisabled}
                      onChange={(on) => onToggle(agent.filter, on)}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {others.length > 0 && (
        <Callout
          role="note"
          aria-label={othersTitle}
          title={othersTitle}
          icon={<Lightbulb className="size-4" weight="fill" />}
        >
          After setup, open Tips and run “Connect {othersNames} to Komla”.{' '}
          {others.length > 1 ? 'Each agent adds' : 'The agent adds'} Komla’s hooks itself, asking
          before it changes a file.
        </Callout>
      )}

      <KomlaSkillRow skill={skill} />
    </div>
  );
}
