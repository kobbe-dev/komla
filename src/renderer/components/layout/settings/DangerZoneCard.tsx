import { CaretDown, CaretUp, Warning } from '@phosphor-icons/react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

import { SETTINGS_SEARCH_TARGET_EVENT, settingsCardId } from './settings-search';

/**
 * Settings' one style for destructive actions: a red-edged card, folded until asked for, so its
 * buttons are never a stray click away. Each action still confirms in a dialog of its own.
 */
export function DangerZoneCard({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLElement>(null);
  // A search result for one of its actions opens it, so the action shows.
  useEffect(() => {
    const section = ref.current;
    if (!section) return;
    const openForSearch = () => setOpen(true);
    section.addEventListener(SETTINGS_SEARCH_TARGET_EVENT, openForSearch);
    return () => section.removeEventListener(SETTINGS_SEARCH_TARGET_EVENT, openForSearch);
  }, []);
  return (
    <section
      ref={ref}
      id={settingsCardId('Danger zone')}
      className="scroll-mt-6 overflow-hidden rounded-xl border border-destructive/20 bg-card/70 shadow-xs ring-offset-4 ring-offset-background transition-shadow duration-300 data-[search-target]:ring-2 data-[search-target]:ring-primary/40"
    >
      <button
        type="button"
        className="flex w-full items-center justify-between px-5 py-4 text-left transition-colors hover:bg-destructive/5"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <div className="flex items-center gap-2">
          <Warning className="size-4 text-error/70" />
          <h3 className="text-sm font-semibold text-error/70">Danger zone</h3>
        </div>
        {open ? (
          <CaretUp className="size-3.5 text-error/50" />
        ) : (
          <CaretDown className="size-3.5 text-error/50" />
        )}
      </button>
      {open && (
        <div className="border-t border-destructive/20 [&>*]:px-5 [&>*]:py-4 [&>*+*]:border-t [&>*+*]:border-destructive/10">
          {children}
        </div>
      )}
    </section>
  );
}
