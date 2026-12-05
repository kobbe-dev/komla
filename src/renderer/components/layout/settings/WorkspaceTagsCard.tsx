import { DotsThree, PencilSimple, Plus, Shapes, Trash, X } from '@phosphor-icons/react';
import { useRef, useState } from 'react';

import { SettingsCard } from '@/components/layout/settings/SettingsCard';
import { SettingsRow } from '@/components/layout/settings/SettingsRow';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { IconButton } from '@/components/ui/icon-button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { TagGlyph } from '@/components/workspaces/WorkspaceTagBadge';
import { ToneDot, WORKSPACE_TAGS_CARD } from '@/components/workspaces/WorkspaceTagMenu';
import {
  deleteWorkspaceTag,
  PULL_REQUEST_TAG_STATE_LABELS,
  saveWorkspaceTags,
  updateWorkspaceTag,
  useWorkspaceTags,
  WORKSPACE_TAG_TONE_LABELS,
} from '@/lib/workspace-tags';
import { useConfigStore } from '@/stores/config.store';
import { useToastStore } from '@/stores/toast.store';

import {
  findWorkspaceTag,
  isWorkspaceTagIcon,
  MAX_WORKSPACE_TAG_LENGTH,
  MAX_WORKSPACE_TAGS,
  normalizeWorkspaceTagName,
  withWorkspaceTag,
  WORKSPACE_TAG_TONES,
  type WorkspaceTagDefinition,
  type WorkspaceTagTone,
} from '../../../../shared/lib/workspace-tags';
import { MAX_STATUS_ICON_BYTES } from '../../../../shared/types/status-items';

/** The tags a workspace's Tag menu offers: their names, colors, and whether a prompt ends them. */
export function WorkspaceTagsCard() {
  const tags = useWorkspaceTags();
  const tagsFromPullRequests = useConfigStore((s) => s.config?.tagsFromPullRequests === true);
  const updateConfig = useConfigStore((s) => s.updateConfig);
  return (
    <SettingsCard
      title={WORKSPACE_TAGS_CARD}
      description="Say why a workspace waits, shown on its card"
    >
      <div className="flex flex-col py-1.5!">
        {tags.map((tag) => (
          <TagRow key={tag.name} tag={tag} />
        ))}
        <NewTagRow tags={tags} />
      </div>
      <SettingsRow label="Tag from pull requests" description={pullRequestTaggingSummary(tags)}>
        <Switch
          checked={tagsFromPullRequests}
          onCheckedChange={(checked) => void updateConfig({ tagsFromPullRequests: checked })}
        />
      </SettingsRow>
    </SettingsCard>
  );
}

/** What tagging from pull requests adds, in one line. */
function pullRequestTaggingSummary(tags: readonly WorkspaceTagDefinition[]): string {
  const names = (['in-review', 'needs-changes'] as const)
    .map((state) => tags.find((tag) => tag.pullRequestState === state)?.name)
    .filter(Boolean);
  if (names.length === 0) return 'Its tags were deleted, so it adds none';
  return `Tags PRs ${names.join(' / ')}, via gh every 5 min`;
}

/** "+ New tag", which opens into a name field until the tag is added or Esc closes it. */
function NewTagRow({ tags }: { tags: readonly WorkspaceTagDefinition[] }) {
  const [open, setOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const normalized = normalizeWorkspaceTagName(newName);
  const full = tags.length >= MAX_WORKSPACE_TAGS;
  const taken = !!normalized && !!findWorkspaceTag(tags, normalized);
  const canAdd = !!normalized && !taken && !full;
  const close = () => {
    setOpen(false);
    setNewName('');
  };
  if (!open) {
    return (
      <div className="py-1">
        <Button
          variant="ghost"
          size="sm"
          disabled={full}
          onClick={() => setOpen(true)}
          // Pulled left, so its icon lines up with the tags' dots.
          className="-ml-2 h-7 gap-1.5 px-2 text-muted-foreground hover:text-foreground"
        >
          <Plus className="size-3.5" />
          New tag
        </Button>
      </div>
    );
  }
  return (
    <form
      className="flex items-center gap-2 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canAdd) return;
        saveWorkspaceTags(withWorkspaceTag(tags, normalized));
        close();
      }}
    >
      <Input
        autoFocus
        aria-label="New tag name"
        // Esc closes the field, not Settings.
        data-handles-escape
        placeholder="Tag name"
        value={newName}
        maxLength={MAX_WORKSPACE_TAG_LENGTH}
        onChange={(event) => setNewName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
        onBlur={() => {
          if (!newName.trim()) close();
        }}
        className="h-7 max-w-60 text-[13px]"
      />
      <Button type="submit" size="sm" variant="outline" disabled={!canAdd} className="h-7">
        Add
      </Button>
      {taken && <span className="text-ui text-muted-foreground">Already a tag</span>}
    </form>
  );
}

function TagRow({ tag }: { tag: WorkspaceTagDefinition }) {
  const [name, setName] = useState(tag.name);
  const nameInput = useRef<HTMLInputElement>(null);
  const iconInput = useRef<HTMLInputElement>(null);
  const rename = () => {
    if (normalizeWorkspaceTagName(name) === tag.name) return;
    const { error } = updateWorkspaceTag(tag.name, { name });
    if (error) {
      useToastStore.getState().addToast(error, 'error');
      setName(tag.name);
    }
  };
  return (
    // Tighter than the card's other rows, so a list of tags reads as one list.
    <div className="group/tag flex items-center gap-2 py-0.5">
      <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
        {tag.icon ? (
          <TagGlyph tag={{ icon: tag.icon }} className="size-3.5" />
        ) : (
          <ToneDot tone={tag.tone} />
        )}
      </span>
      <Input
        ref={nameInput}
        aria-label="Tag name"
        data-handles-escape
        value={name}
        maxLength={MAX_WORKSPACE_TAG_LENGTH}
        onChange={(event) => setName(event.target.value)}
        onBlur={rename}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') setName(tag.name);
        }}
        // Plain text until pointed at or focused, so the list reads as tags, not a form.
        className="-ml-1 h-7 max-w-60 min-w-24 flex-1 border-transparent bg-transparent px-1 text-[13px] shadow-none hover:bg-foreground/[0.05] focus-visible:border-input focus-visible:bg-transparent focus-visible:ring-0 focus-visible:ring-offset-0"
      />
      {tag.pullRequestState && (
        <Badge title={PULL_REQUEST_TAG_STATE_LABELS[tag.pullRequestState]}>from PRs</Badge>
      )}
      <span aria-hidden className="flex-1" />
      <input
        ref={iconInput}
        type="file"
        accept=".svg,.png,.webp,.gif,.jpg,.jpeg"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          void tagIconFromFile(file).then(({ icon, error }) => {
            if (error) useToastStore.getState().addToast(error, 'error');
            else updateWorkspaceTag(tag.name, { icon });
          });
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton label={`${tag.name} options`}>
            <DotsThree weight="bold" />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuRadioGroup
            value={tag.tone}
            onValueChange={(tone) =>
              updateWorkspaceTag(tag.name, { tone: tone as WorkspaceTagTone })
            }
          >
            {WORKSPACE_TAG_TONES.map((tone) => (
              <DropdownMenuRadioItem key={tone} value={tone} indicator="check">
                <ToneDot tone={tone} />
                {WORKSPACE_TAG_TONE_LABELS[tone].label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => iconInput.current?.click()}>
            <Shapes />
            {tag.icon ? 'Change Icon...' : 'Choose Icon...'}
          </DropdownMenuItem>
          {tag.icon && (
            <DropdownMenuItem onSelect={() => updateWorkspaceTag(tag.name, { icon: undefined })}>
              <X />
              Remove Icon
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            // After the menu hands the focus back to its trigger, so the name keeps it.
            onSelect={() => setTimeout(() => nameInput.current?.select(), 0)}
          >
            <PencilSimple />
            Rename
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => deleteWorkspaceTag(tag.name)}>
            <Trash />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const ICON_TYPES: Record<string, string> = {
  svg: 'image/svg+xml',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
};

/** An image file as the base64 data URL a tag keeps, or why it can't be one. */
async function tagIconFromFile(file: File): Promise<{ icon?: string; error?: string }> {
  const type = ICON_TYPES[file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase()];
  if (!type || file.size === 0 || file.size > MAX_STATUS_ICON_BYTES) {
    return {
      error: `Tag icons are SVG, PNG, WebP, GIF or JPEG files of at most ${MAX_STATUS_ICON_BYTES / 1024} KB.`,
    };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const icon = `data:${type};base64,${btoa(binary)}`;
  return isWorkspaceTagIcon(icon) ? { icon } : { error: "Couldn't read that icon." };
}
