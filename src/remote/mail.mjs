import { partyKey } from '../management-store.mjs';
import { deliveryLabels, deliveryNote, deliveryChoices } from '../../public/ui-state.mjs';

// The messages between sessions, as a phone reads them: newest first, with the
// start of the text; the whole text of one when it is opened.
const PREVIEW = 160, MOST = 1000;
const UNSENT = Object.keys(deliveryLabels).filter(status => !['submitted', 'discarded'].includes(status));
const party = s => ({ client: s?.client ?? null, name: s?.name || '未命名会话', address: s?.address ?? null });

export class Mail {
  constructor({ store, drain, onChange = () => {} }) { Object.assign(this, { store, drain, onChange }); }
  get revision() { return this.store.messageRevision; }
  row(m) { return { id: m.id, at: m.createdAt, status: m.status, label: deliveryLabels[m.status] ?? '待确认', from: party(m.from), to: party(m.to) }; }
  // Of all sessions, or only of `session`; `unsent` keeps to those that have not arrived.
  list({ session = null, q = '', unsent = false, limit = 40 } = {}) {
    const { messages, more } = this.store.page({ q: String(q).slice(0, 200), status: unsent ? UNSENT : 'all', limit: Math.max(1, Math.min(MOST, Math.floor(Number(limit)) || 40)),
      parties: session ? new Set([partyKey({ client: 'claude', id: session })]) : null });
    return { messages: messages.map(m => ({ ...this.row(m), preview: String(m.text || '').trim().slice(0, PREVIEW) })), more };
  }
  one(id) {
    const m = this.store.getMessage(id); if (!m) throw new Error('找不到这条消息。');
    return { ...this.row(m), text: String(m.text || ''), error: m.error || null, detail: m.detail || null, note: deliveryNote(m.status), choices: deliveryChoices(m.status) };
  }
  async decide(id, action) {
    const m = this.store.getMessage(id); if (!m) throw new Error('找不到这条消息。');
    if (!deliveryChoices(m.status).some(choice => choice.action === action)) throw new Error('这条消息的状态已经变了，请看最新的状态。');
    const keys = action === 'send' ? this.store.releaseHeld(null, [id]) : action === 'discard' ? (this.store.discardHeld([id]), []) : [this.store.resolveDelivery(id, action)];
    this.onChange(id); await Promise.all(keys.map(key => this.drain(key)));
    return this.one(id);
  }
}
