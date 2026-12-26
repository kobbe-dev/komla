import { readStorage, removeStorage, writeStorage } from './storage';

/**
 * Marks onboarding as started-but-unfinished by remembering the project the
 * setup wizard created. The wizard only resumes when this marker exists, so
 * existing users who have projects but never ran onboarding are unaffected.
 */
const ONBOARDING_PROJECT_STORAGE_KEY = 'komla.onboardingProjectId';

export function readOnboardingProjectId(): string | null {
  return readStorage(ONBOARDING_PROJECT_STORAGE_KEY);
}

export function storeOnboardingProjectId(projectId: string): void {
  writeStorage(ONBOARDING_PROJECT_STORAGE_KEY, projectId);
}

export function clearOnboardingProjectId(): void {
  removeStorage(ONBOARDING_PROJECT_STORAGE_KEY);
}
