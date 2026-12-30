import { publicClaudeSelection } from './claude-context-channel.mjs';

// What a paired phone may do in a session. This is the whole list: each action
// takes named fields that are checked here, and nothing else reaches Claude.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_PROMPT = 100000;
// Turning permission checks off stays on the computer.
export const REMOTE_MODES = ['default', 'acceptEdits', 'plan', 'auto'];
const FIELDS = {
  send: ['text'], 'send-now': ['uuid'], 'take-back': ['uuid'], interrupt: [], answer: ['permissionId', 'behavior', 'always', 'destination', 'plan', 'answers', 'message'],
  mode: ['mode'], model: ['model'], effort: ['effort'],
};
const PLACES = ['session', 'localSettings', 'projectSettings', 'userSettings'];
// The words the editor sends for a refusal, so Claude reacts the same way.
const REJECTED = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).";
const REFUSED = REJECTED + ' STOP what you are doing and wait for the user to tell you how to proceed.';
const REASON = REJECTED + ' The user provided the following reason for the rejection: ';
const AGENT_REFUSED = 'Permission for this tool use was denied. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). The user declined it.';
const fail = error => ({ error });

export class RemoteActions {
  constructor({ state, feed, audit, ready, toClaude, toEditor, request }) {
    Object.assign(this, { state, feed, audit, ready, toClaude, toEditor, request });
    this.done = new Map(); // A repeated request after a lost reply gets the first result.
  }
  run(body) {
    const { sessionId, instanceId, requestId, action, device, ...input } = body;
    if (!UUID.test(requestId || '') || !Object.hasOwn(FIELDS, action) || Object.keys(input).some(key => !FIELDS[action].includes(key))) return Promise.resolve(fail('invalid_request'));
    const signature = JSON.stringify([action, input]), earlier = this.done.get(requestId);
    if (earlier) return earlier.signature === signature ? earlier.result : Promise.resolve(fail('request_id_reused'));
    const result = this.execute(action, input, requestId, typeof device === 'string' ? device.slice(0, 80) : null)
      .catch(error => fail(error.outcome === 'unknown' ? 'unconfirmed' : error.outcome === 'failed' ? 'rejected' : 'failed'));
    this.done.set(requestId, { signature, result });
    while (this.done.size > 500) this.done.delete(this.done.keys().next().value);
    return result;
  }
  async execute(action, input, requestId, device) {
    if (!await this.ready()) return fail('not_ready');
    // Recorded before it happens, without the text.
    await this.audit({ type: 'remote_action', action, requestId, device, ...(input.permissionId ? { permissionId: input.permissionId, behavior: input.behavior } : {}) });
    return this[action.replace(/-(\w)/g, (_, letter) => letter.toUpperCase())](input, requestId);
  }
  async send({ text }, requestId) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_PROMPT) return fail('invalid_text');
    this.toClaude({ type: 'user', session_id: this.state.sessionId, uuid: requestId, parent_tool_use_id: null, origin: { kind: 'human' }, message: { role: 'user', content: [{ type: 'text', text }] } });
    return { status: 'sent', uuid: requestId };
  }
  async sendNow({ uuid }) {
    if (!UUID.test(uuid || '')) return fail('invalid_request');
    if (!this.feed.queue.has(uuid)) return fail('not_queued');
    if (!this.feed.features.includes('interrupt_send_now_v1')) return fail('unsupported');
    this.state.remoteInterrupt();
    const result = await this.request({ subtype: 'interrupt', send_now: true, message_uuid: uuid });
    return { status: 'sent', outcome: typeof result.send_now === 'string' ? result.send_now : null };
  }
  async takeBack({ uuid }) {
    if (!UUID.test(uuid || '')) return fail('invalid_request');
    const result = await this.request({ subtype: 'cancel_async_message', message_uuid: uuid });
    return result.cancelled ? { status: 'cancelled' } : fail('not_queued');
  }
  async interrupt() {
    this.state.remoteInterrupt();
    await this.request({ subtype: 'interrupt' });
    return { status: 'interrupted' };
  }
  async answer({ permissionId, behavior, always = false, destination, plan, answers, message }) {
    const asked = this.feed.permissions.get(permissionId);
    if (!asked) return fail('already_answered');
    let response;
    if (behavior === 'allow') {
      if (typeof always !== 'boolean' || destination !== undefined && !PLACES.includes(destination) || message !== undefined) return fail('invalid_request');
      let updatedInput = asked.input, updatedPermissions = [];
      if (always) {
        // Only what Claude itself offered can be granted beyond this one use.
        const rules = asked.suggestions.filter(s => ['addRules', 'addDirectories'].includes(s?.type)), modes = asked.suggestions.filter(s => s?.type === 'setMode');
        updatedPermissions = rules.some(s => s.type === 'addRules') ? rules : [...rules, ...modes];
        if (!updatedPermissions.length || updatedPermissions.some(s => s.type === 'setMode' && !REMOTE_MODES.includes(s.mode))) return fail('invalid_request');
        updatedPermissions = updatedPermissions.map(s => destination && s.type !== 'setMode' ? { ...s, destination } : s);
      }
      if (plan !== undefined) {
        if (asked.tool !== 'ExitPlanMode' || !['default', 'acceptEdits', 'auto'].includes(plan)) return fail('invalid_request');
        if (plan === 'default') updatedPermissions = [{ type: 'setMode', mode: 'default', destination: 'session' }];
        else await this.request({ subtype: 'set_permission_mode', mode: plan });
      }
      if (answers !== undefined) {
        const questions = asked.tool === 'AskUserQuestion' && Array.isArray(asked.input.questions) ? asked.input.questions.map(q => q.question) : [];
        if (!answers || typeof answers !== 'object' || Object.entries(answers).some(([key, value]) => !questions.includes(key) || typeof value !== 'string' || value.length > 20000)) return fail('invalid_request');
        updatedInput = { ...asked.input, answers };
      }
      response = { behavior: 'allow', updatedInput, updatedPermissions };
    } else if (behavior === 'deny') {
      if (message !== undefined && (typeof message !== 'string' || message.length > 20000)) return fail('invalid_request');
      const told = message?.trim();
      response = told ? { behavior: 'deny', message: `${REASON} ${told}`, interrupt: false, decisionClassification: 'user_reject', typedFeedback: told }
        : asked.agentId ? { behavior: 'deny', message: AGENT_REFUSED, interrupt: false, decisionClassification: 'user_reject' }
        : { behavior: 'deny', message: asked.tool === 'ExitPlanMode' ? 'User chose to stay in plan mode and continue planning' : REFUSED, interrupt: true, decisionClassification: 'user_reject' };
    } else return fail('invalid_request');
    if (!this.feed.permissions.has(permissionId)) return fail('already_answered');
    if (asked.toolUseId) response.toolUseID = asked.toolUseId;
    this.toClaude({ type: 'control_response', response: { subtype: 'success', request_id: permissionId, response } });
    // Closes the same question in the editor. A late answer from there is ignored by Claude.
    this.toEditor({ type: 'control_cancel_request', request_id: permissionId });
    return { status: 'answered' };
  }
  // Report what Claude really uses now, which may differ from what was asked.
  async reread() {
    const selection = publicClaudeSelection(await this.request({ subtype: 'get_settings' }));
    this.state.remoteSelection(selection); return { status: 'changed', ...selection };
  }
  async mode({ mode }) {
    if (!REMOTE_MODES.includes(mode)) return fail('invalid_request');
    await this.request({ subtype: 'set_permission_mode', mode });
    return { status: 'changed' };
  }
  async model({ model }) {
    if (!this.feed.models.some(m => m.value === model)) return fail('invalid_request');
    await this.request({ subtype: 'set_model', model });
    return this.reread();
  }
  async effort({ effort }) {
    if (!this.feed.models.some(m => m.efforts.includes(effort))) return fail('invalid_request');
    await this.request({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } });
    return this.reread();
  }
}
