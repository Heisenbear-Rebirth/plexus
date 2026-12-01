// Claude Desktop chat. Nothing can be pushed into a chat, so a message to it
// waits in the Plexus ledger until the chat reads it with check_messages.
// The app starts one MCP process for all of its chats: they share one address.
export const DESKTOP_CHAT_ID = 'claude-chat';
export const DESKTOP_CHAT_ADDRESS = 'desktop:' + DESKTOP_CHAT_ID;

export function createDesktopAdapter({ root }) {
  // The chat has no working directory; it belongs to the installation
  // directory so the access policy still decides whether it may talk.
  const session = () => ({ client: 'desktop', id: DESKTOP_CHAT_ID, name: 'Claude 桌面聊天', cwd: root, status: 'mailbox', live: false, updatedAt: null });
  return {
    // Not listed in discovery: it has no native state for the monitor to sample.
    async list() { return { sessions: [], warnings: [] }; },
    async find(id) { return typeof id === 'string' && id.toLowerCase() === DESKTOP_CHAT_ID ? session() : null; },
    async send({ targetId }) {
      return { status: 'submitted', transport: 'desktop-inbox', targetId, submittedAt: new Date().toISOString(),
        detail: '已存入 Claude 桌面聊天的收件箱，聊天调用 check_messages 时读取。' };
    },
  };
}
