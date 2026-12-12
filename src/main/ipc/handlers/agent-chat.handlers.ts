import { IPC } from '../../../shared/constants/ipc-channels';
import { agentChatAvailability } from '../../services/agent-chat/agent-availability';
import { agentChatService } from '../../services/agent-chat/agent-chat.service';
import { handleIpc } from '../validation/ipc-validators';

export function registerAgentChatHandlers(): void {
  handleIpc(IPC.AGENT_CHAT_START, (event, [request]) =>
    agentChatService.start(request, event.sender)
  );
  handleIpc(IPC.AGENT_CHAT_RESTART, (event, [chatId]) =>
    agentChatService.restart(chatId, event.sender)
  );
  handleIpc(IPC.AGENT_CHAT_PROMPT, (_, [chatId, text]) => agentChatService.prompt(chatId, text));
  handleIpc(IPC.AGENT_CHAT_CANCEL, (_, [chatId]) => agentChatService.cancel(chatId));
  handleIpc(IPC.AGENT_CHAT_SEND_QUEUED_NOW, (_, [chatId, messageId]) =>
    agentChatService.sendQueuedNow(chatId, messageId)
  );
  handleIpc(IPC.AGENT_CHAT_UNQUEUE, (_, [chatId, messageId]) =>
    agentChatService.unqueue(chatId, messageId)
  );
  handleIpc(IPC.AGENT_CHAT_RESPOND_PERMISSION, (_, [chatId, entryId, optionId]) =>
    agentChatService.respondToPermission(chatId, entryId, optionId)
  );
  handleIpc(IPC.AGENT_CHAT_ANSWER_QUESTION, (_, [chatId, entryId, answers]) =>
    agentChatService.answerQuestion(chatId, entryId, answers)
  );
  handleIpc(IPC.AGENT_CHAT_SET_CONFIG_OPTION, (_, [chatId, configId, value]) =>
    agentChatService.setConfigOption(chatId, configId, value)
  );
  handleIpc(IPC.AGENT_CHAT_HAND_OFF_TO_TERMINAL, (_, [chatId]) =>
    agentChatService.handOffToTerminal(chatId)
  );
  handleIpc(IPC.AGENT_CHAT_CLOSE, (_, [chatId]) => agentChatService.close(chatId));
  handleIpc(IPC.AGENT_CHAT_LAUNCH_OPENED, (_, [workspaceId, chatId]) =>
    agentChatService.launchOpened(workspaceId, chatId)
  );
  handleIpc(IPC.AGENT_CHAT_AVAILABILITY, (_, [workspaceId]) => agentChatAvailability(workspaceId));
}
