import { posix as pathPosix } from 'path';

export function assertSafeRemoteRelativePath(filePath: string): void {
  if (filePath.includes('\0')) throw new Error('filePath contains invalid null byte');
  if (!filePath || filePath.trim().length === 0 || filePath.startsWith('/')) {
    throw new Error('filePath must be relative');
  }
  const normalized = pathPosix.normalize(filePath);
  if (normalized === '.' || normalized.split('/').some((segment) => segment === '..')) {
    throw new Error('filePath escapes the workspace');
  }
}
