import { CodexRuntime } from './codex-runtime.mjs';
import { ClaudeRuntime } from './claude-runtime.mjs';
import { OpenCodeRuntime } from './opencode-runtime.mjs';
import { GrokRuntime } from '../grok-bridge.mjs';
import { AntigravityRuntime } from '../antigravity.mjs';

export function createRuntime(session, { opencode, grok, antigravity, codexQuota } = {}) {
  if (session.client === 'codex') return new CodexRuntime(session.id, { accountQuota: codexQuota });
  if (session.client === 'claude') return new ClaudeRuntime(session.id);
  if (session.client === 'opencode') return new OpenCodeRuntime(session.id, opencode);
  if (session.client === 'grok' && grok) return new GrokRuntime(session.id, grok);
  if (session.client === 'antigravity' && antigravity) return new AntigravityRuntime(session.id, antigravity);
  throw new Error('Unsupported native client.');
}
