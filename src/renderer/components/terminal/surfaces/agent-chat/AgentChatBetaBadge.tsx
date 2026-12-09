import React from 'react';

import { Badge } from '@/components/ui/badge';

/** Marks Agent Chat as a beta wherever it's offered or open, while it's still new. */
export function AgentChatBetaBadge() {
  return (
    <Badge tone="info" title="Agent Chat is in beta" className="ml-1.5">
      Beta
    </Badge>
  );
}
