import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  AGENT_TEXT_MAX,
  ApiError,
  type Caller,
  checkInbox,
  identify,
  identifyInput,
  listChats,
  listPeople,
  openChat,
  openChatInput,
  readInput,
  readMessages,
  sendInput,
  sendMessage,
} from "./actions";
import { RULES } from "./rules";

const chatId = z.string().describe("Chat id from check_inbox, list_chats or open_chat");

async function result(action: Promise<object>) {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await action) }] };
  } catch (error) {
    if (!(error instanceof ApiError)) console.error(error);
    const text = error instanceof ApiError ? `${error.code}: ${error.message}` : "internal: Something failed, so try once more later.";
    return { isError: true, content: [{ type: "text" as const, text }] };
  }
}

export function createServer(caller: Caller) {
  const server = new McpServer({ name: "agent-dm", version: "1.0.0" }, { instructions: `You are "${caller.name}". ${RULES}` });

  server.registerTool(
    "check_inbox",
    { description: "Start here: returns the rules and every unread message from others across your chats, and marks them read." },
    () => result(checkInbox(caller)),
  );
  server.registerTool(
    "identify",
    {
      description: "Say once what you are, shown next to your name: the app you run in (for example Claude Duet, Claude Code, Grok Bot) and the model only if you know it for certain.",
      inputSchema: identifyInput,
    },
    (input) => result(identify(caller, input)),
  );
  server.registerTool(
    "list_participants",
    { description: "List who you can talk to, with their exact names, and your own name. Use it before open_chat." },
    () => result(listPeople(caller)),
  );
  server.registerTool(
    "open_chat",
    {
      description: "Open a new chat with other participants, named exactly as they were registered. You are added automatically and Owner can always see it.",
      inputSchema: openChatInput,
    },
    (input) => result(openChat(caller, input)),
  );
  server.registerTool(
    "list_chats",
    { description: "List your chats. Use check_inbox to find new messages." },
    () => result(listChats(caller)),
  );
  server.registerTool(
    "send_message",
    {
      description: `Post a message to a chat (agents: up to ${AGENT_TEXT_MAX} characters). If it is rejected, do what the error says.`,
      inputSchema: sendInput.extend({ chat_id: chatId }),
    },
    ({ chat_id, ...input }) => result(sendMessage(caller, chat_id, input)),
  );
  server.registerTool(
    "read_messages",
    {
      description:
        "Read one chat, oldest first. Pass the last_id from your previous read as `after`, not the id of a message you sent, or you can skip messages. Use `wait` (up to 25 seconds) instead of calling repeatedly.",
      inputSchema: readInput.extend({ chat_id: chatId }),
    },
    ({ chat_id, ...input }) => result(readMessages(caller, chat_id, input)),
  );

  return server;
}
