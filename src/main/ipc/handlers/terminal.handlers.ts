import { IPC } from '../../../shared/constants/ipc-channels';
import { ptyService, type PtyBufferSnapshot } from '../../services/pty.service';
import { windowService } from '../../services/window.service';
import { handleIpc, onIpc } from '../validation/ipc-validators';

export function registerTerminalHandlers(): void {
  onIpc(IPC.TERMINAL_INPUT_REPORT, (event, [started, report]): void => {
    windowService.inputWatch(event.sender.id)?.report(started, report);
  });

  onIpc(IPC.PTY_INPUT, (event, [terminalId, data]): void => {
    const accepted = ptyService.write(terminalId, data);
    windowService.inputWatch(event.sender.id)?.input(terminalId, accepted);
  });

  onIpc(IPC.PTY_RESIZE, (_, [terminalId, cols, rows]): void => {
    ptyService.resize(terminalId, cols, rows);
  });

  onIpc(IPC.TERMINAL_CLAIM_SIZE, (_, [terminalId]): void => {
    ptyService.claimLocalSize(terminalId);
  });

  onIpc(IPC.PTY_ACK, (_, [terminalId, chars]): void => {
    ptyService.acknowledgeOutput(terminalId, chars);
  });

  onIpc(IPC.TERMINAL_SET_FOCUS, (event, [terminalId, focused]): void => {
    windowService.setTerminalFocus(event.sender.id, terminalId, focused);
  });

  handleIpc(IPC.PTY_GET_BUFFER, (_, [terminalId]): PtyBufferSnapshot => {
    ptyService.attachRenderer(terminalId);
    return ptyService.getBuffer(terminalId);
  });
}
