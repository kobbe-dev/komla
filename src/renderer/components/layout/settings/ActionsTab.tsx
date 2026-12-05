import { Info, NotePencil, Plus } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { getActionSettingsGroups } from '@/lib/action-menu-order';
import { getProjectColor } from '@/lib/project-colors';
import { openActionEditor } from '@/stores/action-editor.store';
import { useActionsStore } from '@/stores/actions.store';
import { useAgentPresetsStore } from '@/stores/agent-presets.store';
import { useProjectsStore } from '@/stores/projects.store';
import { useToastStore } from '@/stores/toast.store';

import { setupStepsUsingAction } from '../../../../shared/lib/action-references';

import { ActionListItem } from './ActionListItem';
import { DeleteActionDialog } from './DeleteActionDialog';
import { ProjectSetupSkillButton } from './ProjectSetupSkillButton';
import { SettingsCard } from './SettingsCard';

import type { Action, Project } from '@/types';

interface ActionsTabProps {
  onClose: () => void;
}

export function ActionsTab({ onClose: _onClose }: ActionsTabProps) {
  const { actions, loadActions, deleteAction } = useActionsStore();
  const { projects } = useProjectsStore();
  const addToast = useToastStore((s) => s.addToast);
  const { presets, loadPresets } = useAgentPresetsStore();

  const [isSavingAction, setIsSavingAction] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteActionId, setDeleteActionId] = useState<string | null>(null);

  useEffect(() => {
    void loadActions();
  }, [loadActions]);

  useEffect(() => {
    void loadPresets();
  }, [loadPresets]);

  const deleteTargetAction = useMemo(
    () => actions.find((action) => action.id === deleteActionId),
    [actions, deleteActionId]
  );

  const actionGroups = useMemo(
    () => getActionSettingsGroups(actions, projects),
    [actions, projects]
  );

  // Settings has no workspace to imply a project, so new Actions start global; the closed
  // Advanced disclosure says so.
  const handleCreateActionDraft = () => {
    openActionEditor({ actionId: null });
  };

  const handleEditAction = (id: string) => {
    openActionEditor({ actionId: id });
  };

  const handleDeleteAction = async () => {
    if (!deleteActionId) return;

    setIsSavingAction(true);
    try {
      await deleteAction(deleteActionId);
      addToast('Quick command deleted', 'success');
      setDeleteDialogOpen(false);
      setDeleteActionId(null);
    } catch {
      addToast('Failed to delete quick command', 'error');
    } finally {
      setIsSavingAction(false);
    }
  };

  const requestDelete = (id: string) => {
    setDeleteActionId(id);
    setDeleteDialogOpen(true);
  };

  return (
    <>
      <div className="space-y-6">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <h3 className="text-[13px] font-medium text-muted-foreground">
              {actions.length} quick command{actions.length !== 1 ? 's' : ''}
            </h3>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  className="text-muted-foreground-60 transition-colors hover:text-muted-foreground"
                  aria-label="About Quick Commands"
                >
                  <Info className="size-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="max-w-xs text-xs">
                Saved Prompts go to the agent; Terminal Commands run in a terminal.
              </TooltipContent>
            </Tooltip>
          </div>
          <div className="flex items-center gap-2">
            {projects.length > 0 && <ProjectSetupSkillButton />}
            {actions.length > 0 && (
              <Button variant="outline" size="sm" onClick={handleCreateActionDraft}>
                <Plus className="mr-1.5 size-3.5" />
                New quick command
              </Button>
            )}
          </div>
        </div>

        {actions.length === 0 ? (
          <EmptyState
            className="rounded-lg border-2 border-dashed border-border/60"
            icon={<NotePencil weight="duotone" />}
            title="No quick commands yet"
            description="Saved Prompts for the agent, or Terminal Commands to run."
            action={
              <Button size="sm" onClick={handleCreateActionDraft}>
                <Plus className="mr-1.5 size-3.5" />
                New quick command
              </Button>
            }
          />
        ) : (
          <div className="space-y-4">
            {actionGroups.map((group) => (
              <ActionGroup
                key={group.key}
                title={group.title}
                colors={group.projects.map(
                  (project) => project.color || getProjectColor(project.name)
                )}
                actions={group.actions}
                presets={presets}
                projects={projects}
                onEdit={handleEditAction}
                onDelete={requestDelete}
                deleteDisabled={isSavingAction}
              />
            ))}
          </div>
        )}
      </div>

      <DeleteActionDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        actionTitle={deleteTargetAction?.title}
        usedBy={deleteActionId ? setupStepsUsingAction(projects, deleteActionId) : []}
        onConfirm={() => void handleDeleteAction()}
        isBusy={isSavingAction}
      />
    </>
  );
}

interface ActionGroupProps {
  title: string;
  /** The section's project colors, in sidebar order. */
  colors: string[];
  actions: Action[];
  presets: Parameters<typeof ActionListItem>[0]['presets'];
  projects: Project[];
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  deleteDisabled: boolean;
}

function ActionGroup({
  title,
  colors,
  actions,
  presets,
  projects,
  onEdit,
  onDelete,
  deleteDisabled,
}: ActionGroupProps) {
  return (
    <SettingsCard
      title={title}
      icon={
        colors.length > 0 && (
          <span className="flex -space-x-0.5">
            {colors.map((color, index) => (
              <span
                key={index}
                className="size-2 rounded-full ring-2 ring-background"
                style={{ backgroundColor: color }}
              />
            ))}
          </span>
        )
      }
    >
      {actions.map((action) => (
        <ActionListItem
          key={action.id}
          action={action}
          iconColor={colors.length === 1 ? colors[0] : undefined}
          presets={presets}
          projects={projects}
          onEdit={onEdit}
          onDelete={onDelete}
          deleteDisabled={deleteDisabled}
        />
      ))}
    </SettingsCard>
  );
}
