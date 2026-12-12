import { PushPin } from '@phosphor-icons/react';

import { hiddenInProjectUpdate, isHiddenInProject } from '@/lib/project-hidden-items';
import { panelView } from '@/lib/sidebar-tabs';
import { cn } from '@/lib/utils';
import { useConfigStore } from '@/stores/config.store';

/** Pinning prioritizes this panel when tabs run out of room. */
export function PanelPin({
  projectId,
  id,
  title,
}: {
  projectId: string;
  id: string;
  title: string;
}) {
  const config = useConfigStore((s) => s.config);
  const updateConfig = useConfigStore((s) => s.updateConfig);
  const pins = config?.projectPinnedPanels ?? {};
  const ids = pins[projectId] ?? [];
  const hidden = isHiddenInProject(config, projectId, panelView(id));
  const pinned = ids.includes(id) && !hidden;
  const label = `${pinned ? 'Unpin' : hidden ? 'Show and pin' : 'Pin'} ${title} in this project`;
  return (
    <button
      type="button"
      className={cn(
        'rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground',
        pinned && 'text-primary'
      )}
      title={label}
      aria-label={label}
      aria-pressed={pinned}
      onClick={() => {
        const rest = ids.filter((i) => i !== id);
        void updateConfig({
          projectPinnedPanels: { ...pins, [projectId]: pinned ? rest : [id, ...rest] },
          ...(hidden && hiddenInProjectUpdate(config, projectId, panelView(id), false)),
        });
      }}
    >
      <PushPin weight={pinned ? 'fill' : 'regular'} className="size-3.5" />
    </button>
  );
}
