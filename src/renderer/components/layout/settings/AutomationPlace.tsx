import { Flask, Folder } from '@phosphor-icons/react';

import { ProjectMark } from '@/components/projects/ProjectMark';
import { getProjectColor } from '@/lib/project-colors';
import { cn } from '@/lib/utils';

import type { Automation } from '../../../../shared/types/automation';
import type { Project } from '@/types';

/** A folder's last name, as `~/code/notes` reads `notes`. */
export function folderName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;
}

/**
 * Where an automation's runs start, set beside its name: its project's mark and name, its folder,
 * or Scratch.
 * Alike automations in different projects read the same otherwise.
 */
export function AutomationPlace({
  automation,
  projects,
  className,
}: {
  automation: Pick<Automation, 'scratch' | 'folder' | 'projectId' | 'projectName'>;
  projects: readonly Pick<Project, 'id' | 'name' | 'color' | 'kind' | 'icon'>[];
  className?: string;
}) {
  const classes = cn(
    'flex min-w-0 max-w-[50%] shrink-0 items-center gap-1 text-ui text-muted-foreground',
    className
  );
  if (automation.scratch) {
    return (
      <span className={classes} title="Runs in a new Scratch workspace">
        <Flask
          aria-hidden="true"
          className="light-darken size-3 shrink-0"
          style={{ color: getProjectColor('Scratch') }}
        />
        <span className="truncate">Scratch</span>
      </span>
    );
  }
  if (automation.folder !== undefined) {
    return (
      <span className={classes} title={`Runs in ${automation.folder}`}>
        <Folder aria-hidden="true" className="size-3 shrink-0" />
        <span className="truncate">{folderName(automation.folder)}</span>
      </span>
    );
  }
  const project = projects.find((candidate) => candidate.id === automation.projectId);
  // Without a project of that id here, only the name saved with the automation is known.
  const name = project?.name || automation.projectName;
  if (!name) return null;
  return (
    <span className={classes} title={`Runs in ${name}`}>
      <ProjectMark
        // A muted dot there, so it can't pass for another project's color.
        project={project}
        iconClassName="size-3"
        dotClassName="size-1.5"
      />
      <span className="truncate">{name}</span>
    </span>
  );
}
