import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import type { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';
import { describe, expect, it, vi } from 'vitest';

import { reuploadAtlasAfterMerge } from '../../../src/renderer/lib/xterm-webgl-atlas';

const require = createRequire(import.meta.url);

interface Page {
  name: string;
  version: number;
}

/**
 * A glyph atlas shared by every terminal drawn with the same font and colors. A merge tells each
 * of their addons, as `TextureAtlas._mergePages` does; the merged page starts at version 1.
 */
function sharedAtlas(pages: Page[]) {
  const listeners = new Set<() => void>();
  return {
    pages,
    listeners,
    merge(merged: Page[]) {
      pages.splice(0, pages.length, ...merged);
      for (const listener of listeners) listener();
    },
  };
}

/**
 * A WebGL addon as far as its glyph textures go. Its renderer copies an atlas page to the GPU only
 * when the page's version differs from the copy's, as `GlyphRenderer.render` in
 * @xterm/addon-webgl 0.19 does.
 */
function webglAddon(atlas: ReturnType<typeof sharedAtlas>) {
  const textures = atlas.pages.map(() => ({ version: -1, drawn: '' }));
  const addon = {
    onRemoveTextureAtlasCanvas: (listener: () => void) => {
      atlas.listeners.add(listener);
      return { dispose: () => atlas.listeners.delete(listener) };
    },
    _renderer: { _glyphRenderer: { value: { _atlasTextures: textures } } },
  };
  return {
    addon: addon as unknown as WebglAddon,
    draw() {
      atlas.pages.forEach((page, i) => {
        if (page.version !== textures[i].version) {
          textures[i] = { version: page.version, drawn: page.name };
        }
      });
      return textures.map((texture) => texture.drawn);
    },
  };
}

function terminal() {
  return { rows: 24, refresh: vi.fn() };
}

describe('reuploadAtlasAfterMerge', () => {
  it('copies a merged page to the GPU when it has the version of the page it replaced', () => {
    const atlas = sharedAtlas([{ name: 'merged-1', version: 1 }]);
    const fixed = webglAddon(atlas);
    const unfixed = webglAddon(atlas);
    const term = terminal();
    reuploadAtlasAfterMerge(term as unknown as Terminal, fixed.addon);
    expect(fixed.draw()).toEqual(['merged-1']);
    expect(unfixed.draw()).toEqual(['merged-1']);

    // A terminal sharing the atlas merges its pages, and a new merged page takes the slot.
    atlas.merge([{ name: 'merged-2', version: 1 }]);

    expect(unfixed.draw()).toEqual(['merged-1']);
    expect(fixed.draw()).toEqual(['merged-2']);
    expect(term.refresh).toHaveBeenCalledWith(0, 23);
  });

  it('reaches the private fields the installed addon still has', () => {
    // An upgrade that renames them would quietly reduce the fix to a redraw; look at it again then,
    // and drop it once the addon counts page versions across pages (0.20).
    const bundle = readFileSync(require.resolve('@xterm/addon-webgl'), 'utf8');
    for (const field of [
      '_renderer',
      '_glyphRenderer',
      '_atlasTextures',
      'onRemoveTextureAtlasCanvas',
    ]) {
      expect(bundle).toContain(field);
    }
    expect(bundle).not.toContain('nextVersion');
  });

  it('leaves an addon without the private glyph renderer alone', () => {
    const term = terminal();
    let listener: (() => void) | undefined;
    const addon = {
      onRemoveTextureAtlasCanvas: (callback: () => void) => {
        listener = callback;
        return { dispose() {} };
      },
    } as unknown as WebglAddon;

    reuploadAtlasAfterMerge(term as unknown as Terminal, addon);

    expect(() => listener?.()).not.toThrow();
    expect(term.refresh).toHaveBeenCalledWith(0, 23);
  });
});
