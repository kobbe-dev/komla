/**
 * @vitest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DangerZoneCard } from '../../../../../src/renderer/components/layout/settings/DangerZoneCard';
import {
  SETTINGS_SEARCH_TARGET_EVENT,
  settingsCardId,
} from '../../../../../src/renderer/components/layout/settings/settings-search';

describe('DangerZoneCard', () => {
  it('starts folded and opens when a search result scrolls to it', () => {
    render(
      <DangerZoneCard>
        <button type="button">Delete project</button>
      </DangerZoneCard>
    );
    expect(screen.queryByRole('button', { name: 'Delete project' })).toBeNull();

    act(() => {
      document
        .getElementById(settingsCardId('Danger zone'))!
        .dispatchEvent(new Event(SETTINGS_SEARCH_TARGET_EVENT));
    });

    expect(screen.getByRole('button', { name: 'Danger zone' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Delete project' })).toBeInTheDocument();
  });
});
