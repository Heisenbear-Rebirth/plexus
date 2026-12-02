import { readCodexRateLimits } from './adapters/codex.mjs';
import { publicCodexQuota } from './quota-state.mjs';

// One read per account per minute, independent of model turns or user input.
// A login without account windows (API key) is checked again after 30 minutes.
// Do not persist account IDs, reset-credit IDs or authentication information.
export class CodexAccountQuota {
  constructor({ read = readCodexRateLimits, intervalMs = 60000, noAccountMs = 30 * 60000, now = Date.now } = {}) {
    Object.assign(this, { reader: read, intervalMs, noAccountMs, now }); this.nextRead = 0; this.value = null; this.closed = false;
  }
  read() {
    if (this.inFlight) return this.inFlight;
    if (this.closed || this.now() < this.nextRead) return Promise.resolve(this.value);
    this.nextRead = this.now() + this.intervalMs;
    this.inFlight = (async () => publicCodexQuota(await this.reader()))()
      .catch(error => {
        const noAccount = error?.code === 'CODEX_NO_ACCOUNT';
        if (noAccount) this.nextRead = this.now() + this.noAccountMs;
        return { source: 'codex-account-rate-limits', status: 'unknown', ...(noAccount ? { account: 'none' } : {}), queriedAt: new Date(this.now()).toISOString(), windows: [] };
      })
      .then(value => { this.value = { ...value, nextCheckAt: new Date(this.nextRead).toISOString() }; return this.value; })
      .finally(() => { this.inFlight = null; });
    return this.inFlight;
  }
  async close() { this.closed = true; await this.inFlight; }
}
