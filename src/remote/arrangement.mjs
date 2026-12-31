import { basename } from 'node:path';
import { containsDirectory } from '../directory-service.mjs';
import { groupAddress } from '../project-groups.mjs';
import { islandState, percentOf } from '../../public/island-state.mjs';
import { ringLevel } from '../../public/context-ring.mjs';

// The sessions of a phone's list, and how they are arranged: by directory and
// by the user's groups, as in the sidebar of the management page. A phone can
// change the groups. Directories come from the computer only.
const DAYS_30 = 30 * 24 * 3600e3, LIMIT = 200;
const STATES = { attention: 'waiting', maintaining: 'working', running: 'working', quota: 'limited', paused: 'idle', idle: 'idle' };
const folder = path => basename(String(path || '').replaceAll('\\', '/'));
const text = (value, most) => typeof value === 'string' ? value.slice(0, most) : '';

export class Arrangement {
  constructor({ store, groups, discover, claudeState, thresholds, onChange = () => {} }) { Object.assign(this, { store, groups, discover, claudeState, thresholds, onChange }); }
  // Claude sessions, which a phone can open; with `all`, those of other
  // programs too, which it can only see. Grouped ones are listed at any age.
  async sessions({ all = false, counted = true } = {}) {
    const grouped = new Set(all ? this.groups.list().flatMap(g => g.members.map(groupAddress)) : []), cutoff = Date.now() - DAYS_30;
    return this.store.snapshotList().filter(s => s.session && (all || s.session.client === 'claude') && (s.runtime?.connected || Date.parse(s.session.updatedAt || 0) > cutoff || grouped.has(groupAddress(s.session))))
      .map(s => this.row(s, all, counted))
      .sort((a, b) => (a.state === 'offline') - (b.state === 'offline') || String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, LIMIT);
  }
  row(s, all, counted) {
    const claude = s.session.client === 'claude', cycle = this.store.activeCycle(s.session), stopped = cycle?.state === 'needs_attention', address = groupAddress(s.session), limits = this.thresholds(s.session);
    const percent = claude ? s.usage?.usedPercent ?? s.runtime?.usage?.usedPercent ?? null : percentOf(s.usage || s.lastUsage);
    return { id: claude ? s.session.id : address, ...(all ? { address, client: s.session.client } : {}), name: s.session.name || '未命名会话', folder: folder(s.session.cwd),
      state: claude ? this.claudeState(s, stopped, counted) : STATES[islandState({ ...s, cycle }, Date.now(), counted)] ?? 'offline', updatedAt: s.session.updatedAt ?? null,
      percent, level: ringLevel(percent, limits), model: s.runtime?.model ?? null, maintaining: Boolean(cycle) && !stopped, stopped, threshold: limits.hard };
  }
  // Only names of directories are told, never their paths.
  layout() {
    const sessions = this.store.snapshotList().filter(s => s.session?.cwd).map(s => [groupAddress(s.session), s.session.cwd]);
    return {
      directories: this.store.directories().filter(d => d.enabled !== false).map(d => ({ id: d.id, name: text(d.label && d.label !== d.path ? d.label : folder(d.path), 120), members: sessions.filter(([, cwd]) => containsDirectory(cwd, d.path, d.recursive)).map(([address]) => address) })),
      groups: this.groups.list().map(g => ({ id: g.id, name: g.name, revision: g.revision, members: g.members.map(m => ({ address: groupAddress(m), name: m.name, client: m.client, folder: folder(m.cwd) })) })),
      restart: this.store.restartConfirmation.list().filter(r => r.status === 'pending' || r.connected).map(r => ({ id: r.id, revision: r.revision, bootId: r.bootId, address: groupAddress(r.session), client: r.session.client, name: r.session.name || '未命名会话', work: r.work.map(w => w.label).join('；'), connected: r.connected, later: r.status === 'deferred' })),
    };
  }
  async save({ id, revision, name, members }, device) {
    const saved = this.groups.save({ id: id ?? undefined, expectedRevision: revision ?? 0, name, members }, (await this.discover()).sessions);
    await this.onChange('group-saved', device, saved.id);
  }
  async remove({ id, revision }, device) { this.groups.remove({ id, expectedRevision: revision }); await this.onChange('group-removed', device, id); }
  async reorder({ ids }, device) { this.groups.reorder({ ids }); await this.onChange('groups-reordered', device, null); }
}
