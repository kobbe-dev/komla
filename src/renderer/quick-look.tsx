import ReactDOM from 'react-dom/client';

import { PoppedOutQuickLook } from '@/components/terminal/PoppedOutQuickLook';
import {
  applyPalette,
  getActivePalette,
  pausePaletteCache,
  readStoredPaletteId,
} from '@/lib/palette-runtime';
import { applyAccent, readStoredAccent } from '@/lib/primary-color';

import './styles/globals.css';

// Sync the active palette and accent before React mounts so Monaco, EditorSurface, and CSS tokens
// match Komla's main window from the first frame without overwriting the main window's cache.
pausePaletteCache(true);
applyPalette(readStoredPaletteId());
const storedAccent = readStoredAccent();
if (storedAccent) applyAccent(storedAccent, getActivePalette().mode);

// Quick Look file viewer, popped out into a window of its own (see quick-look-window.service.ts).
ReactDOM.createRoot(document.getElementById('root')!).render(<PoppedOutQuickLook />);
