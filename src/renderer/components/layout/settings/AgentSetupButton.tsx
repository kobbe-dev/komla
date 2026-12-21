import { Check, Copy, RocketLaunch } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { type NewWorkspaceDialogPrefill, openNewWorkspaceDialog } from '@/stores/dialogs.store';

import type { ReactNode } from 'react';

/** Copies an agent prompt, to paste into an agent already running here, on an SSH host or a VM. */
export function CopyPromptButton({ prompt }: { prompt: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <IconButton
      variant="ghost"
      size="sm"
      label={copied ? 'Copied' : 'Copy prompt'}
      className="text-muted-foreground hover:text-foreground"
      onClick={() => {
        window.api.copyToClipboard(prompt);
        setCopied(true);
      }}
    >
      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </IconButton>
  );
}

interface AgentSetupButtonProps {
  /** What the agent is asked; it changes settings through the `komla` CLI. */
  prompt: string;
  label?: string;
  /** What the agent will do, in the button's tooltip. */
  description?: ReactNode;
  icon?: ReactNode;
  /** A filled button, for a page with nothing set up yet. */
  primary?: boolean;
  variant?: 'ghost' | 'outline';
  prefill?: NewWorkspaceDialogPrefill;
  className?: string;
}

/**
 * Starts an agent in a new workspace with a prompt to set this page's settings up through the
 * `komla` CLI, and copies the prompt for an agent that's already running.
 */
export function AgentSetupButton({
  prompt,
  label = 'Set up with an agent',
  description,
  icon = <RocketLaunch className="mr-1.5 size-3.5" />,
  primary,
  variant = 'ghost',
  prefill,
  className,
}: AgentSetupButtonProps) {
  const button = (
    <Button
      variant={primary ? 'default' : variant}
      size="sm"
      className={cn(
        !primary && variant === 'ghost' && 'text-muted-foreground hover:text-foreground'
      )}
      onClick={() => openNewWorkspaceDialog({ prompt, prefill })}
    >
      {icon}
      {label}
    </Button>
  );

  return (
    <div className={cn('flex shrink-0 items-center gap-0.5', className)}>
      {description ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-xs text-xs">
            {description}
          </TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
      <CopyPromptButton prompt={prompt} />
    </div>
  );
}
