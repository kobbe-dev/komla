import type { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';

interface WebglAddonInternals {
  _renderer?: {
    _glyphRenderer?: { value?: { _atlasTextures?: { version: number }[] } };
  };
}

/**
 * Copies a terminal's whole glyph atlas to the GPU again after the atlas merges its pages. The
 * WebGL renderer copies a page only when its version differs from the copy it last made, but each
 * page counts versions from its own start and a merged page starts at 1. Once a merged page took
 * the place of an earlier merged page, every terminal sharing the atlas kept drawing the old page:
 * most of their text came out blank or garbled, all but what was drawn after the merge. The atlas
 * is shared by every terminal with the same font and colors, so long-running sessions in many
 * terminals reached it. Fixed upstream in @xterm/addon-webgl 0.20. Uses the addon's private glyph
 * renderer; if an upgrade removes it, this only redraws the terminal.
 */
export function reuploadAtlasAfterMerge(terminal: Terminal, addon: WebglAddon): void {
  addon.onRemoveTextureAtlasCanvas(() => {
    const textures = (addon as unknown as WebglAddonInternals)._renderer?._glyphRenderer?.value
      ?._atlasTextures;
    for (const texture of textures ?? []) texture.version = -1;
    terminal.refresh(0, terminal.rows - 1);
  });
}
