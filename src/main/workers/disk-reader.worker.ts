// Reads the disks of the folders Komla watches, in an Electron utility process of its own (see
// services/resource-usage/local-disks.ts), so a read that never returns holds this process's
// worker threads rather than those of the main process, which carry every keystroke to a terminal.
import { readFolderDisk } from '../services/resource-usage/folder-disk';

import type { DiskReaderRequest, DiskReaderResponse } from '../services/resource-usage/local-disks';

const port = process.parentPort;

port.on('message', (event) => {
  const request = event.data as DiskReaderRequest;
  if (request.type === 'exit') {
    process.exit(0);
    return;
  }
  void readFolderDisk(request.folder).then((disk) =>
    port.postMessage({ id: request.id, disk } satisfies DiskReaderResponse)
  );
});

port.postMessage({ type: 'ready' } satisfies DiskReaderResponse);
