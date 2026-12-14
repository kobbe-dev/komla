import { localCopyUnsupported as unsupported } from '../../shared/lib/local-copy-support';

import type { SshHostCapabilities } from '../../shared/types/ssh';

export function localCopyUnsupported(capability?: SshHostCapabilities['localCopy']): boolean {
  return unsupported(process.platform, capability);
}
