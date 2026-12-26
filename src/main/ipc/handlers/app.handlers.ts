import { randomUUID } from 'crypto';
import { writeFileSync, rmSync, mkdirSync } from 'fs';
import { join } from 'path';

import { app, clipboard, ClipboardItem, nativeImage, type NativeImage } from 'electron';

import { IPC } from '../../../shared/constants/ipc-channels';
import { agentUsageService } from '../../services/agent-usage/agent-usage.service';
import { announcementService, type Announcement } from '../../services/announcement.service';
import { errorReportingService } from '../../services/error-reporting.service';
import { feedbackService, FeedbackResult } from '../../services/feedback.service';
import { getKomlaBasePath } from '../../services/paths';
import { diskSpaceService } from '../../services/resource-usage/disk-space.service';
import { resourceUsageService } from '../../services/resource-usage/resource-usage.service';
import { updateService } from '../../services/update.service';
import { newStagedAttachmentDir } from '../../services/workspace/staged-attachments';
import { workspaceFileService } from '../../services/workspace-file.service';
import { workspaceService } from '../../services/workspace.service';
import { handleIpc } from '../validation/ipc-validators';

import type { AgentUsage } from '../../../shared/types/agent-usage';
import type { DiskSpaceAlert, MachineResourceUsage } from '../../../shared/types/resource-usage';

export interface SystemMetrics {
  cpuPercent: number;
  memoryMB: number;
}

export function getSystemMetrics(): SystemMetrics {
  const metrics = app.getAppMetrics();

  let totalCpu = 0;
  let totalMemoryKB = 0;
  for (const proc of metrics) {
    totalCpu += proc.cpu.percentCPUUsage;
    totalMemoryKB += proc.memory.workingSetSize;
  }

  return {
    cpuPercent: Math.round(totalCpu * 10) / 10,
    memoryMB: Math.round(totalMemoryKB / 1024),
  };
}

function clipboardImagePreferredName(now = new Date()): string {
  const timestamp = now.toISOString().replace(/[:.]/g, '-');
  return `clipboard-image-${timestamp}.png`;
}

function isImageMimeType(type: string): type is `image/${string}` {
  return type.startsWith('image/');
}

// Electron 44 removed clipboard.readImage(); images now come from
// clipboard.read() as MIME-typed blobs.
async function readClipboardImage(): Promise<NativeImage | null> {
  for (const item of await clipboard.read()) {
    const type = item.types.includes('image/png') ? 'image/png' : item.types.find(isImageMimeType);
    if (!type) continue;
    const blob = await item.getType(type);
    return nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
  }
  return null;
}

/**
 * Saves the clipboard image for a prompt whose workspace doesn't exist yet; creating
 * the workspace imports it.
 */
export async function stageClipboardImage(now = new Date()): Promise<string | null> {
  const image = await readClipboardImage();
  if (!image || image.isEmpty()) return null;

  const png = image.toPNG();
  if (png.length === 0) return null;

  const imagePath = join(newStagedAttachmentDir(now), clipboardImagePreferredName(now));
  writeFileSync(imagePath, png);
  return imagePath;
}

export async function importClipboardImage(
  workspaceId: string,
  executionLocation: 'workspace' | 'local-copy' = 'workspace'
): Promise<string | null> {
  const image = await readClipboardImage();
  if (!image || image.isEmpty()) return null;

  const png = image.toPNG();
  if (png.length === 0) return null;

  const tempDir = join(app.getPath('temp'), 'komla-clipboard-images');
  mkdirSync(tempDir, { recursive: true });
  const tempPath = join(tempDir, `${randomUUID()}.png`);

  try {
    writeFileSync(tempPath, png);
    return await workspaceFileService.importExternalFile(
      workspaceId,
      tempPath,
      clipboardImagePreferredName(),
      executionLocation
    );
  } finally {
    rmSync(tempPath, { force: true });
  }
}

export async function writeClipboardImage(pngBase64: string): Promise<void> {
  const bytes = Buffer.from(pngBase64, 'base64');
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) {
    throw new Error('Invalid PNG image data');
  }
  const png = image.toPNG();
  if (png.length === 0) {
    throw new Error('Invalid PNG image data');
  }
  await clipboard.write([
    new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) }),
  ]);
}

export function registerAppHandlers(): void {
  handleIpc(IPC.APP_GET_SYSTEM_METRICS, async (): Promise<SystemMetrics> => {
    return getSystemMetrics();
  });

  handleIpc(IPC.RESOURCE_USAGE_GET, (_, [hostId, options]): Promise<MachineResourceUsage> =>
    resourceUsageService.get(hostId, options)
  );

  handleIpc(IPC.DISK_SPACE_GET, (): DiskSpaceAlert[] => diskSpaceService.get());
  handleIpc(IPC.AGENT_USAGE_GET, (): AgentUsage => agentUsageService.get());
  handleIpc(IPC.AGENT_USAGE_REFRESH, (_, [options]): Promise<AgentUsage> =>
    agentUsageService.refresh(options)
  );

  handleIpc(IPC.ANNOUNCEMENTS_GET, async (): Promise<Announcement[]> => {
    return announcementService.getActive();
  });

  handleIpc(IPC.ANNOUNCEMENTS_DISMISS, async (_, [id]): Promise<void> => {
    announcementService.dismiss(id);
  });

  handleIpc(IPC.APP_GET_VERSION, async (): Promise<string> => {
    return app.getVersion();
  });

  handleIpc(IPC.APP_GET_BASE_PATH, async (): Promise<string> => {
    return getKomlaBasePath();
  });

  handleIpc(IPC.APP_INSTALL_UPDATE, async (): Promise<boolean> => updateService.installUpdate());

  handleIpc(IPC.APP_CHECK_UPDATES, async (): Promise<void> => {
    updateService.checkForUpdates();
  });

  handleIpc(IPC.APP_DOWNLOAD_UPDATE, async (): Promise<void> => {
    updateService.downloadUpdate();
  });

  handleIpc(IPC.FEEDBACK_SELECT_SCREENSHOTS, async (): Promise<string[]> => {
    return feedbackService.selectScreenshots();
  });

  handleIpc(IPC.FEEDBACK_SEND, async (_, [payload]): Promise<FeedbackResult> => {
    return feedbackService.sendFeedback(payload);
  });

  handleIpc(IPC.ERROR_REPORT, async (_, [error]) => {
    const err = new Error(error.message);
    err.stack = error.stack;
    // The type is lost over IPC; the stack's first line still names it (`TypeError: …`).
    const name = error.stack?.match(/^(\w*Error)\b/)?.[1];
    if (name) err.name = name;
    await errorReportingService.report(err, error.type, error.context);
  });

  handleIpc(IPC.DATA_DELETE_ALL_WORKSPACES, async (): Promise<void> => {
    await workspaceService.deleteAll();
  });

  handleIpc(IPC.DATA_CLEAR_LOGS, async (): Promise<void> => {
    const logsPath = join(getKomlaBasePath(), 'logs');
    rmSync(logsPath, { recursive: true, force: true });
  });

  handleIpc(IPC.CLIPBOARD_WRITE_TEXT, async (_, [text]): Promise<void> => {
    await clipboard.writeText(text);
  });

  handleIpc(IPC.CLIPBOARD_WRITE_IMAGE, async (_, [pngBase64]): Promise<void> => {
    await writeClipboardImage(pngBase64);
  });

  handleIpc(IPC.CLIPBOARD_READ_TEXT, async (): Promise<string> => {
    return clipboard.readText();
  });

  // Fires a real clipboard event at what has focus in the window, as the Edit menu's items do. A
  // renderer can't do this itself: Electron has no execCommand('paste').
  handleIpc(IPC.CLIPBOARD_RUN_COMMAND, (event, [command]) => {
    event.sender[command]();
  });

  handleIpc(
    IPC.CLIPBOARD_IMPORT_IMAGE,
    async (_, [workspaceId, executionLocation]): Promise<string | null> => {
      return importClipboardImage(workspaceId, executionLocation);
    }
  );

  handleIpc(IPC.CLIPBOARD_STAGE_IMAGE, (): Promise<string | null> => stageClipboardImage());
}
