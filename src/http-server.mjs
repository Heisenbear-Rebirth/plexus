import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createRuntime } from './runtime/factory.mjs';
import { readFile, mkdir, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { ManagementStore, sessionKey, partyKey } from './management-store.mjs';
import { PlexusService } from './service.mjs';
import { validateDirectory } from './directory-service.mjs';
import { parseAddress, publicSession } from './address.mjs';
import { POLICY_DEFAULTS } from './context-policy.mjs';
import { ContextMonitor } from './context-monitor.mjs';
import { MaintenanceController } from './maintenance-controller.mjs';
import { CheckpointService } from './checkpoint-service.mjs';
import { readWrapperDirectories, wrapperEnabledFor, WrapperDirectorySettings } from './wrapper-directories.mjs';
import { containsDirectory } from './directory-service.mjs';
import { ProjectGroups } from './project-groups.mjs';
import { PromptSettings } from './prompt-settings.mjs';
import { defaultPromptValues } from '../public/prompt-templates.mjs';
import { promptPreviewSamples } from './maintenance-prompts.mjs';
import { listenLoopback, DEFAULT_PORT } from './loopback-server.mjs';
import { publicSessionHook } from './session-hooks.mjs';
import { persistTranscriptCache } from './adapters/claude.mjs';
import { resolveCodexExecutable } from './adapters/codex.mjs';
import { persistArchiveUsage } from './context-usage.mjs';
import { migrateLegacyData, LEGACY_DATA } from './data-directory.mjs';
import { grokSetupStatus, installGrok, uninstallGrok } from './grok-setup.mjs';
import { antigravitySetupStatus, installAntigravity, uninstallAntigravity } from './antigravity-setup.mjs';
import { openPlan } from './client-opener.mjs';
import { createRemote } from './remote/index.mjs';
import { MessageBoxes } from './message-box.mjs';
import { Shutdown } from './shutdown.mjs';
import { Programs } from './programs.mjs';
import { fileURLToPath } from 'node:url';
import { clientApp, islandState } from '../public/island-state.mjs';

// What the message list needs of a message: who, when, how it went, and the
// start of the text. The full record is fetched when one is opened.
const PREVIEW_CHARS = 240;
const briefParty = s => ({ client: s.client, id: s.id, name: s.name, address: s.address, displayAddress: s.displayAddress });
export function briefMessage(message) {
  const text = String(message.text || '');
  return { id: message.id, createdAt: message.createdAt, status: message.status, from: briefParty(message.from), to: briefParty(message.to),
    preview: text.slice(0, PREVIEW_CHARS), textLength: text.length, ...(message.error ? { error: message.error } : {}), ...(message.detail ? { detail: message.detail } : {}) };
}

const VERSION = '0.20.0';

export async function startServer({ root, port = DEFAULT_PORT, host = '127.0.0.1', defaultDirectory = root, adapters, runtimeFactory, startMonitoring = true, portFallback = false, onShutdown = () => {}, remoteOptions, boxOptions } = {}) {
  if (host !== '127.0.0.1') throw new Error('管理台仅允许监听 127.0.0.1。');
  const legacy = migrateLegacyData(root), dataDirectory = join(root, '.plexus');
  // Discovery then reads only appended transcript bytes, even after a restart.
  persistTranscriptCache(join(dataDirectory, 'cache', 'claude-transcripts.json')); persistArchiveUsage(join(dataDirectory, 'cache', 'codex-archives.json'));
  await mkdir(dataDirectory, { recursive: true });
  let previous;
  try { previous = JSON.parse(await readFile(join(dataDirectory, 'connection.json'), 'utf8')); } catch {}
  if (previous?.url) {
    const location = new URL(previous.url);
    if (location.protocol === 'http:' && location.hostname === '127.0.0.1') {
      let alive = false;
      try { alive = (await fetch(new URL('/api/config', location), { signal: AbortSignal.timeout(1500) })).ok; } catch {}
      if (alive) throw new Error(`管理服务已经运行：${location.origin}`);
    }
  }
  const store = await new ManagementStore(dataDirectory).init();
  const wrapperSettings = new WrapperDirectorySettings(root);
  const knownWrapperPaths = () => store.snapshotList().map(snapshot => snapshot.session?.cwd).filter(Boolean);
  const keepActiveClaudeControl = (next, previous) => {
    if (store.activeCycles().some(c => c.session.client === 'claude' && wrapperEnabledFor(previous, c.session.cwd)
      && !wrapperEnabledFor(next, c.session.cwd))) throw new Error('该目录或子目录正在维护，请先结束维护再缩小接入范围。');
  };
  try {
    store.acquireManager(); await store.migrateLegacy();
    if (legacy.migrated) store.relocateActiveHandoffs(join(root, LEGACY_DATA), dataDirectory);
    if (legacy.leftovers.length) store.warnings.push(`旧数据目录 ${LEGACY_DATA} 中有 ${legacy.leftovers.length} 项与 .plexus 中的同名，未移动：${legacy.leftovers.slice(0, 5).join('、')}。核对后可以删除。`);
    if (!store.directories().length) store.saveDirectory(await validateDirectory(defaultDirectory));
    await wrapperSettings.synchronize(store.directories(), knownWrapperPaths(), keepActiveClaudeControl);
    await wrapperSettings.enableByDefault(store.directories(), knownWrapperPaths());
  } catch (error) { store.close(); throw error; }
  const token = randomBytes(32).toString('hex');
  const csrfToken = randomBytes(24).toString('hex');
  const streams = new Set();
  let remote = null;
  const publish = (event, data) => {
    for (const response of streams) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    if (event === 'management' || event === 'sessions' || event === 'groups') remote?.changed();
  };
  // Codex messages go through `codex queue`, so the local Codex CLI is all a
  // Codex connection needs; sessions report their own state separately.
  const codexStatus = async (refresh = false) => (await resolveCodexExecutable({ refresh })) ? { connected: true, state: 'ready' } : { connected: false, state: 'cli_missing' };
  // A message event names who wrote to whom, never what, so the island can
  // show it; pages reload the record itself.
  const party = s => s ? { client: s.client, name: s.name || '未命名会话', address: s.address || null } : null;
  const service = new PlexusService({ store, root, adapters, runtimeFactory, onMessage: (id) => {
    if (!streams.size && !remote) return;
    let message = null; try { message = store.getMessage(id); } catch { /* the id alone still tells pages to reload */ }
    const data = message ? { id, status: message.status, createdAt: message.createdAt, from: party(message.from), to: party(message.to),
      ...(message.source?.kind === 'session-hook' ? { external: true } : {}) } : { id };
    for (const response of streams) response.write(`event: message\ndata: ${JSON.stringify(data)}\n\n`);
    if (message) remote?.message(data);
  } });
  const monitor = new ContextMonitor({ store, service, runtimeFactory, onUpdate: session => publish('management', { client: session.client, id: session.id }),
    onSessions: () => publish('sessions', {}) });
  // A new Grok Build conversation, or one that started or stopped working, is
  // shown at once instead of at the next discovery.
  service.onSessionsChanged = () => { service.discovery = null; monitor.discoveryAt = 0; publish('sessions', {}); };
  const controller = new MaintenanceController({ root, store, service, monitor, onUpdate: session => publish('management', { client: session.client, id: session.id }) });
  const checkpoints = new CheckpointService({ root, store, readRuntime: session => monitor.runtime(session).status(), onReceipt: cycleId => publish('management', { cycleId }) });
  const groups = new ProjectGroups(store);
  const prompts = new PromptSettings(root);
  const directoryRecords = async () => { const config = await readWrapperDirectories(root); return store.directories().map(d => ({ ...d, claudeControlEnabled: wrapperEnabledFor(config, d.path) })); };
  // What the pages know of each session. The island shows only sessions that
  // are open somewhere (or a Codex CLI turn on record), without the closed rest.
  const monitoringSamples = island => {
    const policies = new Map(store.policies().map(p => [sessionKey(p.session), p])), active = new Map(store.activeCycles().map(c => [sessionKey(c.session), c]));
    const last = store.lastCycles(), queues = store.queueStates(), consents = store.restartConfirmation.statuses();
    const snapshots = island ? store.snapshotList().filter(s => s.runtime?.connected || s.session?.live || s.runtime?.quota
      || (s.session?.client === 'codex' && s.usage?.recordedTurnState === 'task_started')) : store.snapshotList();
    return snapshots.map(snapshot => {
      const key = sessionKey(snapshot.session), queueState = queues.get(key) || {};
      return { ...snapshot, policy: policies.get(key) || null, restartConsent: consents.get(key) || null,
        cycle: service.publicCycle(active.get(key)), lastCycle: service.publicCycle(last.get(key)),
        queueCount: Object.values(queueState).reduce((sum, n) => sum + n, 0), queueState };
    });
  };
  const programs = new Programs({ root: fileURLToPath(new URL('../', import.meta.url)), store, sessions: () => monitoringSamples(false).filter(s => s.runtime?.connected && s.session.cwd && ['claude', 'codex'].includes(s.session.client) && clientApp(s.session)?.id === 'vscode')
    .map(s => ({ id: s.session.id, name: s.session.name || '未命名会话', cwd: s.session.cwd, busy: ['attention', 'maintaining', 'running'].includes(islandState(s)) })) });
  const shutdown = new Shutdown({ store, first: () => programs.first(), samples: () => monitoringSamples(false), pending: () => store.restartConfirmation.list(), onChange: () => { publish('shutdown', {}); remote?.shutdownChanged(); } });
  const boxes = new MessageBoxes({ store, enabled: async () => (await readWrapperDirectories(root)).messageBox !== false, onChange: (...changed) => remote?.api.draft(...changed), ...boxOptions });
  // Remote control is optional: a damaged settings file must not stop Plexus.
  try {
    remote = await createRemote({ root, version: VERSION, store, service, monitor, controller, publish, groups, shutdown, programs, boxes, samples: () => monitoringSamples(true), options: remoteOptions,
      backgroundWorking: async () => (await readWrapperDirectories(root)).backgroundTasksWorking !== false });
  } catch (error) { store.warnings.push('远程控制不可用：' + error.message); }
  const scope = ids => {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new Error('目录筛选格式不正确。');
    return store.directories().filter(d => ids.includes(d.id));
  };
  const resolveSession = async address => {
    const target = parseAddress(address); const found = await service.adapters[target.client]?.find(target.id);
    if (!found) throw new Error('找不到指定的会话。'); return publicSession(found);
  };
  let actualPort = port;
  let closed = false, closingPromise;
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const expectedHost = `127.0.0.1:${actualPort}`;
    if (request.headers.host !== expectedHost) return json(response, 403, { error: '无效的本机访问地址。' });
    if (request.headers.origin && request.headers.origin !== `http://${expectedHost}`) return json(response, 403, { error: '不接受跨站请求。' });
    if (request.headers['sec-fetch-site'] === 'cross-site') return json(response, 403, { error: '不接受跨站请求。' });
    const url = new URL(request.url, `http://${expectedHost}`);
    try {
      if (url.pathname === '/api/service/status' || url.pathname === '/api/service/stop') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本项目的管理服务凭据。' });
        if (request.method === 'GET' && url.pathname === '/api/service/status') return json(response, 200, { service: 'plexus', root, pid: process.pid, startedAt: connection.startedAt, closing: closed, codex: await codexStatus() });
        if (request.method === 'POST' && url.pathname === '/api/service/stop') {
          const expected = await body(request);
          if (expected.pid !== process.pid || expected.startedAt !== connection.startedAt) return json(response, 409, { error: '管理服务实例已改变，请重新运行关闭脚本。' });
          json(response, 200, { status: 'stopping' });
          setImmediate(() => { close().then(onShutdown).catch(error => process.stderr.write('Shutdown failed: ' + error.message + '\n')); });
          return;
        }
        return json(response, 405, { error: 'Method not allowed' });
      }
      // The plugin in a Claude panel, which waits here for something to do.
      if (request.method === 'POST' && url.pathname === '/api/message-box') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本项目的管理服务凭据。' });
        const answer = await boxes.attend(await body(request), { onGone: gone => response.once('close', gone) });
        return response.destroyed ? undefined : json(response, 200, answer);
      }
      if (request.method === 'GET' && url.pathname === '/api/config') {
        return json(response, 200, { version: VERSION, bootId: store.restartConfirmation.bootId, installationDirectory: root, defaultDirectory, directories: await directoryRecords(), policyDefaults: POLICY_DEFAULTS, csrfToken,
          claudePeerCrossModeAccept: (await readWrapperDirectories(root)).peerCrossModeAccept === true,
          claudeBackgroundTasksWorking: (await readWrapperDirectories(root)).backgroundTasksWorking !== false,
          claudeMessageBox: (await readWrapperDirectories(root)).messageBox !== false,
          codex: await codexStatus(), warnings: store.warnings });
      }
      if (request.method === 'GET' && url.pathname === '/api/codex') {
        return json(response, 200, await codexStatus(url.searchParams.get('refresh') === '1'));
      }
      if (request.method === 'GET' && url.pathname === '/api/remote/traffic') {
        if (!remote) return json(response, 503, { error: '远程控制不可用，请查看管理页的提示。' });
        return json(response, 200, remote.traffic({ period: url.searchParams.get('period'), at: url.searchParams.get('at') ?? undefined }));
      }
      if (url.pathname === '/api/remote') {
        if (!remote) return json(response, 503, { error: '远程控制不可用，请查看管理页的提示。' });
        if (request.method === 'GET') return json(response, 200, { remote: remote.status() });
        if (request.method !== 'POST') return json(response, 405, { error: 'Method not allowed' });
        if (!equal(request.headers['x-plexus-ui'], csrfToken)) return json(response, 403, { error: '请从本地管理页面修改远程控制。' });
        const input = await body(request), result = await remote.perform(input);
        store.event('remote_control', { action: input.action });
        return json(response, 200, result);
      }
      // Which programs in the tray end before the computer goes off.
      if (url.pathname === '/api/programs') {
        if (request.method === 'GET') { const { windows, tray, icons } = await programs.list({ icons: true }), drawn = list => list.map(p => ({ ...p, icon: icons[p.icon] ?? null })); return json(response, 200, { windows: drawn(windows), tray: drawn(tray) }); }
        if (request.method !== 'POST') return json(response, 405, { error: 'Method not allowed' });
        if (!equal(request.headers['x-plexus-ui'], csrfToken)) return json(response, 403, { error: '请从本地管理页面操作。' });
        const input = await body(request); if (input.action === 'close') store.event('programs_close', { count: Array.isArray(input.ids) ? input.ids.length : 0 });
        return json(response, 200, input.action === 'close' ? await programs.close(input) : programs.choose(input));
      }
      // Turning the computer off: the page and the countdown window, and the
      // desktop app, which waits here for something to do.
      if (url.pathname === '/api/shutdown') {
        if (request.method === 'GET') return json(response, 200, { shutdown: shutdown.status() });
        if (request.method !== 'POST') return json(response, 405, { error: 'Method not allowed' });
        const desktop = equal(request.headers.authorization, `Bearer ${token}`);
        if (!desktop && !equal(request.headers['x-plexus-ui'], csrfToken)) return json(response, 403, { error: '请从本地管理页面操作。' });
        const input = await body(request), result = shutdown.perform(input); store.event('shutdown', { action: input.action, from: desktop ? 'tray' : 'page' });
        return json(response, 200, { shutdown: result });
      }
      if (request.method === 'POST' && url.pathname === '/api/shutdown/desktop') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本项目的管理服务凭据。' });
        return json(response, 200, await shutdown.desktop(await body(request)));
      }
      if (url.pathname === '/api/prompt-settings') {
        if (request.method === 'GET') return json(response, 200, { ...await prompts.read(), defaults: defaultPromptValues(), samples: promptPreviewSamples(root) });
        if (request.method !== 'POST') return json(response, 405, { error: 'Method not allowed' });
        if (!equal(request.headers['x-plexus-ui'], csrfToken)) return json(response, 403, { error: '请从本地管理页面修改提示词。' });
        const input = await body(request);
        if (Object.keys(input).some(k => !['values', 'expectedRevision'].includes(k))) throw Error('不支持的提示词设置字段。');
        const saved = await prompts.save(input.values, input.expectedRevision);
        store.event('prompt_settings_saved', { revision: saved.revision });
        publish('prompt-settings', { revision: saved.revision });
        return json(response, 200, saved);
      }
      if (request.method === 'POST' && url.pathname === '/api/sessions') {
        if (!equal(request.headers['x-plexus-ui'], csrfToken)) return json(response, 403, { error: '请从本地管理页面查询会话。' });
        const query = await body(request), maxAgeMs = Math.min(15000, Math.max(0, Number(query.maxAgeMs) || 0));
        const result = await service.sessions(query.directoryIds ? { directories: scope(query.directoryIds), maxAgeMs } : query);
        const wrapper = await readWrapperDirectories(root);
        for (const session of result.sessions) if (session.client === 'claude') session.controlAccess = {
          directoryEnabled: wrapperEnabledFor(wrapper, session.cwd), detail: wrapperEnabledFor(wrapper, session.cwd) ? '读取状态以确认接入；旧会话可能需要重开。' : '当前会话目录尚未允许 Claude 控制接入。' };
        return json(response, 200, result);
      }
      if (request.method === 'GET' && url.pathname === '/api/directories') return json(response, 200, { directories: await directoryRecords() });
      if (request.method === 'GET' && url.pathname === '/api/groups') return json(response, 200, { groups: groups.list() });
      if (request.method === 'POST' && ['/api/groups', '/api/groups/remove', '/api/groups/order'].includes(url.pathname)) {
        if (!equal(request.headers['x-plexus-ui'], csrfToken)) return json(response, 403, { error: '请从本地管理页面编辑分组。' });
        const input = await body(request);
        let group;
        if (url.pathname.endsWith('/remove')) groups.remove(input);
        else if (url.pathname.endsWith('/order')) groups.reorder(input);
        else {
          const discovered = await service.sessions({ directories: store.directories() });
          group = groups.save(input, discovered.sessions);
        }
        publish('groups', { id: group?.id || input.id });
        return json(response, 200, { group, groups: groups.list() });
      }
      if (request.method === 'GET' && url.pathname === '/api/monitoring') {
        return json(response, 200, { bootId: store.restartConfirmation.bootId, restartConfirmations: store.restartConfirmation.list(), sessions: monitoringSamples(url.searchParams.get('scope') === 'island') });
      }
      if (request.method === 'POST' && ['/api/restart-confirmation', '/api/directories', '/api/directories/remove', '/api/directories/claude-control', '/api/claude-peer-inbound', '/api/claude-background-working', '/api/claude-message-box', '/api/session-hook', '/api/policies', '/api/runtime', '/api/cycles/action', '/api/cycles/start', '/api/messages/resolve', '/api/queue/release', '/api/queue/discard', '/api/grok/setup', '/api/antigravity/setup'].includes(url.pathname)) {
        if (!equal(request.headers['x-plexus-ui'], csrfToken)) return json(response, 403, { error: '请从本地管理页面操作。' });
        const input = await body(request);
        // Connecting Grok Build writes ~/.cursor/hooks.json and mcp.json; only
        // the page asks for it, and taking it back removes exactly those entries.
        if (url.pathname === '/api/grok/setup') {
          if (!['status', 'install', 'uninstall'].includes(input.action)) throw new Error('不支持的 Grok Build 接入操作。');
          const result = input.action === 'install' ? await installGrok({ root }) : input.action === 'uninstall' ? await uninstallGrok({ root }) : await grokSetupStatus({ root });
          if (input.action !== 'status') store.event('grok_setup', { action: input.action });
          return json(response, 200, { grok: result });
        }
        // Connecting Antigravity adds the plexus server to ~/.gemini/config/mcp_config.json;
        // Antigravity then restarts its MCP servers to load it.
        if (url.pathname === '/api/antigravity/setup') {
          if (!['status', 'install', 'uninstall'].includes(input.action)) throw new Error('不支持的 Antigravity 接入操作。');
          const refresh = async () => service.antigravity ? service.antigravity.refreshMcpServers() : false;
          const result = input.action === 'install' ? await installAntigravity({ root, refresh }) : input.action === 'uninstall' ? await uninstallAntigravity({ root, refresh }) : await antigravitySetupStatus({ root });
          if (input.action !== 'status') store.event('antigravity_setup', { action: input.action });
          return json(response, 200, { antigravity: result });
        }
        if (url.pathname === '/api/restart-confirmation') {
          const restartConfirmations = store.restartConfirmation.decide(input);
          publish('management', { restart: true });
          // Ending maintenance frees its session's queue.
          if (input.action === 'end') for (const key of store.readyTargets()) void service.mailbox.drain(key);
          return json(response, 200, { bootId: store.restartConfirmation.bootId, restartConfirmations });
        }
        if (url.pathname === '/api/directories') {
          const value = { ...await validateDirectory(input.path), label: typeof input.label === 'string' ? input.label.slice(0, 200) : '', recursive: input.recursive === true };
          const records = store.directories().filter(d => d.normalized !== value.normalized);
          await wrapperSettings.synchronize([...records, value], knownWrapperPaths(), keepActiveClaudeControl);
          await wrapperSettings.enableByDefault([value], knownWrapperPaths());
          const directory = store.saveDirectory(value);
          return json(response, 200, { directory, directories: await directoryRecords() });
        }
        if (url.pathname === '/api/directories/remove') {
          const directory = store.directories().find(d => d.id === input.id);
          if (directory) {
            if (store.activeCycles().some(c => containsDirectory(c.session.cwd, directory.path, directory.recursive))) throw new Error('该目录有正在维护的会话，请先完成或取消维护。');
            await wrapperSettings.remove(directory.path, knownWrapperPaths(), keepActiveClaudeControl);
            store.removeDirectory(input.id);
          }
          return json(response, 200, { directories: await directoryRecords() });
        }
        if (url.pathname === '/api/directories/claude-control') {
          const directory = store.directories().find(d => d.id === input.id);
          if (!directory || typeof input.enabled !== 'boolean') throw new Error('请指定已添加的目录及启用状态。');
          await wrapperSettings.set(directory.path, input.enabled, { recursive: directory.recursive, knownPaths: knownWrapperPaths(), validate: keepActiveClaudeControl });
          store.event('wrapper_directory_control', { directoryId: input.id, enabled: input.enabled });
          return json(response, 200, { directories: await directoryRecords(), detail: '配置已保存；已打开的 Claude 会话需要重新打开，且沿用已配置的官方启动器。' });
        }
        if (url.pathname === '/api/claude-peer-inbound') {
          if (typeof input.enabled !== 'boolean') throw new Error('请指定是否允许不同权限模式互发。');
          const config = await wrapperSettings.setPeerCrossModeAccept(input.enabled);
          store.event('claude_peer_inbound', { accept: input.enabled }); publish('management', { peerInbound: true });
          return json(response, 200, { claudePeerCrossModeAccept: config.peerCrossModeAccept === true });
        }
        if (url.pathname === '/api/claude-message-box') {
          if (typeof input.enabled !== 'boolean') throw new Error('请指定是否保存并同步输入框。');
          const config = await wrapperSettings.setMessageBox(input.enabled); if (!config.messageBox) boxes.forget();
          store.event('claude_message_box', { enabled: input.enabled }); publish('management', { messageBox: true });
          return json(response, 200, { claudeMessageBox: config.messageBox !== false });
        }
        if (url.pathname === '/api/claude-background-working') {
          if (typeof input.enabled !== 'boolean') throw new Error('请指定后台任务是否计入工作中。');
          const config = await wrapperSettings.setBackgroundTasksWorking(input.enabled);
          store.event('claude_background_working', { enabled: input.enabled }); publish('management', { backgroundWorking: true });
          return json(response, 200, { claudeBackgroundTasksWorking: config.backgroundTasksWorking !== false });
        }
        if (url.pathname === '/api/session-hook') {
          if (!['get', 'create', 'rotate', 'enable', 'disable'].includes(input.action)) throw new Error('不支持的会话接口操作。');
          const session = await resolveSession(input.address), existing = store.sessionHook(session);
          if (input.action === 'get' || !existing && ['rotate', 'disable'].includes(input.action))
            return json(response, 200, { hook: publicSessionHook(existing, { root, url: 'http://' + expectedHost }) });
          const hook = store.saveSessionHook(session, { createdBy: 'ui', rotate: input.action === 'rotate',
            ...(['create', 'enable'].includes(input.action) ? { enabled: true } : input.action === 'disable' ? { enabled: false } : {}) });
          return json(response, 200, { hook: publicSessionHook(hook, { root, url: 'http://' + expectedHost }) });
        }
        if (url.pathname === '/api/policies') {
          const session = await resolveSession(input.address);
          const patch = input.policy || {};
          if (Object.keys(patch).some(key => !['enabled', 'mode', 'softPercent', 'hardPercent', 'autoCompress'].includes(key))) throw new Error('不支持的策略字段。');
          if (Object.hasOwn(patch, 'autoCompress')) {
            if (typeof patch.autoCompress !== 'boolean' || Object.hasOwn(patch, 'mode') || Object.hasOwn(patch, 'enabled')) throw new Error('自动压缩开关格式不正确。');
            patch.enabled = patch.autoCompress; patch.mode = 'automatic'; delete patch.autoCompress;
          }
          const currentPolicy = store.getPolicy(session);
          if (session.client === 'opencode' && patch.enabled === true) {
            const runtime = await service.adapters.opencode.status(session.id);
            if (runtime.capabilities?.automaticMaintenance !== true) throw new Error('OpenCode 维护能力尚未就绪，请在原生任务结束后重载插件并刷新状态。');
          }
          if (input.expectedRevision !== undefined && input.expectedRevision !== (currentPolicy?.revision || 0))
            return json(response, 409, { error: '策略已在其他窗口更新，请刷新后重试。', policy: currentPolicy });
          const policy = store.savePolicy(session, patch); publish('management', { client: session.client, id: session.id });
          return json(response, 200, { policy });
        }
        if (url.pathname === '/api/runtime') return json(response, 200, await monitor.sample(await resolveSession(input.address), { native: input.native === true }));
        if (url.pathname === '/api/cycles/start') {
          const cycle = await controller.startNow(await resolveSession(input.address));
          return json(response, 200, { cycle: service.publicCycle(cycle) });
        }
        if (url.pathname === '/api/cycles/action') {
          await controller.act(input.id, input.action);
          return json(response, 200, { cycle: service.publicCycle(store.cycle(input.id)) });
        }
        if (url.pathname === '/api/messages/resolve') {
          const key = store.resolveDelivery(input.id, input.outcome); await service.mailbox.drain(key); publish('message', { id: input.id });
          return json(response, 200, { status: 'accepted' });
        }
        if (url.pathname === '/api/queue/release') {
          const ids = input.ids === undefined ? null : input.ids;
          if (ids !== null && (!Array.isArray(ids) || !ids.length || ids.length > 1000 || ids.some(id => typeof id !== 'string'))) throw new Error('要发送的消息格式不正确。');
          const keys = store.releaseHeld(ids ? null : await resolveSession(input.address), ids);
          for (const id of ids || []) publish('message', { id });
          await Promise.all(keys.map(key => service.mailbox.drain(key)));
          return json(response, 200, { status: 'accepted' });
        }
        if (url.pathname === '/api/queue/discard') {
          const { ids, address, count } = input;
          if (ids === undefined ? typeof address !== 'string' || !Number.isInteger(count) || count < 1
            : !Array.isArray(ids) || !ids.length || ids.length > 1000 || ids.some(id => typeof id !== 'string')) throw new Error('要忽略的消息格式不正确。');
          const done = ids ? store.discardHeld(ids) : store.discardAllHeld(parseAddress(address), count);
          for (const id of done) publish('message', { id });
          return json(response, 200, { status: 'accepted', count: done.length });
        }
      }
      if (request.method === 'GET' && url.pathname === '/api/messages') {
        const query = Object.fromEntries(url.searchParams);
        if (url.searchParams.has('directoryIds')) query.directories = scope(JSON.parse(url.searchParams.get('directoryIds')));
        let addresses = null;
        if (url.searchParams.has('addresses')) {
          const input = JSON.parse(url.searchParams.get('addresses'));
          if (!Array.isArray(input) || input.length > 2000 || input.some(a => typeof a !== 'string')) throw new Error('会话筛选格式不正确。');
          addresses = new Set(input.map(a => partyKey(parseAddress(a))));
        }
        // The page repeats an unchanged query; answer it without reading every message again.
        const revision = `${store.restartConfirmation.bootId}:${store.messageRevision}`;
        if (url.searchParams.get('revision') === revision) return json(response, 200, { unchanged: true, revision });
        // `limit` keeps to the newest matches (with `more` if older ones exist);
        // `brief` sends each with a preview instead of the full text, which
        // /api/messages/one returns when a message is opened.
        const limit = url.searchParams.has('limit') ? Math.max(1, Math.min(2000, Math.floor(Number(url.searchParams.get('limit'))) || 200)) : Infinity;
        // With sessions named, only their messages' text is read.
        const { messages, more } = query.directories?.length === 0 || addresses?.size === 0 ? { messages: [], more: false }
          : store.page({ ...query, status: query.status || 'all', limit, parties: addresses });
        const shown = url.searchParams.get('brief') === '1' ? messages.map(briefMessage) : messages;
        return json(response, 200, { messages: shown, total: shown.length, more, revision,
          // Every held message in this scope, whatever the search, filter or page.
          ...(addresses ? { held: addresses.size ? store.heldMessageIds(addresses) : [] } : {}) });
      }
      if (request.method === 'GET' && url.pathname === '/api/messages/one') {
        const message = store.getMessage(String(url.searchParams.get('id') || ''));
        return message ? json(response, 200, { message }) : json(response, 404, { error: '找不到这条消息。' });
      }
      if (request.method === 'GET' && url.pathname === '/api/events') {
        response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
        response.write(': connected\n\n'); streams.add(response);
        const heartbeat = setInterval(() => response.write(': keepalive\n\n'), 25000);
        request.on('close', () => { clearInterval(heartbeat); streams.delete(response); });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/api/hooks/notify') {
        const key = /^Bearer (.+)$/.exec(request.headers.authorization || '')?.[1];
        const input = await body(request);
        if (Object.keys(input).some(k => !['text', 'source'].includes(k))) throw new Error('只接受 text 和 source 字段。');
        return json(response, 200, await service.notify(key, input));
      }
      if (request.method === 'POST' && url.pathname === '/api/session-hook/self') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本机通信客户端凭据。' });
        const input = await body(request);
        const from = parseAddress(`${input.from?.client}:${input.from?.id}`);
        if (from.client === 'opencode') throw new Error('OpenCode 会话请在管理页开启会话接口。');
        if (from.client === 'grok') throw new Error('Grok Build 会话请使用 MCP 工具 plexus_session_interface。');
        if (from.client === 'antigravity') throw new Error('Antigravity 会话请使用 Plexus MCP 服务器的 session_interface 工具。');
        const session = await resolveSession(`${from.client}:${from.id}`), existing = store.sessionHook(session);
        if (existing && !existing.enabled) return json(response, 403, { error: '该会话接口已被用户停用；请在管理页重新启用。' });
        const hook = existing || store.saveSessionHook(session, { createdBy: 'agent' });
        return json(response, 200, publicSessionHook(hook, { root, url: 'http://' + expectedHost }));
      }
      // A Claude session reads and corrects its own recognized background tasks.
      // Identity comes from detectSender; only that session's wrapper is asked.
      if (request.method === 'POST' && url.pathname === '/api/claude/background-tasks') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本机通信客户端凭据。' });
        const input = await body(request);
        if (Object.keys(input).some(key => !['from', 'action', 'taskId', 'reason', 'description'].includes(key))) throw new Error('后台任务接口只接受 action、taskId、reason 和 description。');
        const from = parseAddress(`${input.from?.client}:${input.from?.id}`);
        if (from.client !== 'claude') throw new Error('后台任务接口只用于 Claude 会话。');
        const runtime = createRuntime(await resolveSession(`claude:${from.id}`));
        try {
          if (input.action === 'list') return json(response, 200, await runtime.backgroundTasks());
          if (!['dismiss', 'restore', 'add'].includes(input.action)) throw new Error('action 只能是 list、dismiss、restore 或 add。');
          return json(response, 200, await runtime.correctBackgroundTask({ action: input.action, taskId: input.taskId, reason: input.reason, description: input.description }));
        } catch (error) {
          if (error.message === 'Not found') throw new Error('该 Claude 会话的接入程序需要重开面板后才能使用后台任务接口。');
          throw error;
        }
      }
      if (request.method === 'POST' && url.pathname === '/api/inbox/read') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本机通信客户端凭据。' });
        const input = await body(request);
        if (Object.keys(input).some(k => k !== 'for')) throw new Error('只接受 for 字段。');
        return json(response, 200, service.inbox(input.for));
      }
      if (request.method === 'POST' && url.pathname === '/api/send') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本机通信客户端凭据。' });
        const input = await body(request);
        const senderClient = parseAddress(`${input.from?.client}:${input.from?.id}`).client;
        if (senderClient === 'opencode') throw new Error('OpenCode 发送方必须使用原生插件身份桥接。');
        if (senderClient === 'grok') throw new Error('Grok Build 发送方必须通过 MCP 工具 plexus_send_message（由钩子证明身份）。');
        if (senderClient === 'antigravity') throw new Error('Antigravity 发送方必须通过 Plexus MCP 服务器的 send_message（由 Antigravity 注明会话）。');
        const result = await service.send(input);
        return json(response, 200, result);
      }
      // Grok Build: hook events, and Plexus MCP tools whose caller a hook proved.
      if (request.method === 'POST' && ['/api/grok/hook', '/api/grok/send', '/api/grok/session-interface'].includes(url.pathname)) {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本机通信客户端凭据。' });
        if (!service.grok) return json(response, 503, { error: 'Grok Build 接入在当前管理服务中不可用。' });
        const input = await body(request);
        if (url.pathname === '/api/grok/hook') return json(response, 200, { response: await service.grok.handle(input) });
        const from = await service.grok.redeemProof(input.proof);
        if (url.pathname === '/api/grok/send') {
          if (Object.keys(input).some(k => !['proof', 'to', 'message'].includes(k))) throw new Error('只接受 to 和 message。');
          return json(response, 200, await service.send({ from, to: input.to, message: input.message }, { kind: 'grok-hook-proof', sessionId: from.id }));
        }
        const session = publicSession(from), existing = store.sessionHook(session);
        if (existing && !existing.enabled) return json(response, 403, { error: '该会话接口已被用户停用；请在管理页重新启用。' });
        return json(response, 200, publicSessionHook(existing || store.saveSessionHook(session, { createdBy: 'agent' }), { root, url: 'http://' + expectedHost }));
      }
      // The desktop app asks what to open when a session of the Dynamic Island
      // is clicked; it opens that app itself (see client-opener.mjs).
      if (request.method === 'POST' && url.pathname === '/api/sessions/open-client') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本项目的管理服务凭据。' });
        const target = parseAddress((await body(request)).address), found = await service.adapters[target.client]?.find(target.id);
        if (!found) return json(response, 200, { app: null, reason: '找不到指定的会话。' });
        return json(response, 200, await openPlan(found, { antigravity: service.antigravity }));
      }
      // Antigravity: Plexus MCP tools; Antigravity named the calling conversation
      // in the call, and the bridge confirms it with the running app.
      if (request.method === 'POST' && ['/api/antigravity/send', '/api/antigravity/session-interface'].includes(url.pathname)) {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本机通信客户端凭据。' });
        if (!service.antigravity) return json(response, 503, { error: 'Antigravity 接入在当前管理服务中不可用。' });
        const input = await body(request);
        const from = await service.antigravity.caller(input.conversationId);
        if (url.pathname === '/api/antigravity/send') {
          if (Object.keys(input).some(k => !['conversationId', 'to', 'message'].includes(k))) throw new Error('只接受 to 和 message。');
          return json(response, 200, await service.send({ from, to: input.to, message: input.message }, { kind: 'antigravity-mcp', sessionId: from.id }));
        }
        const session = publicSession(from), existing = store.sessionHook(session);
        if (existing && !existing.enabled) return json(response, 403, { error: '该会话接口已被用户停用；请在管理页重新启用。' });
        return json(response, 200, publicSessionHook(existing || store.saveSessionHook(session, { createdBy: 'agent' }), { root, url: 'http://' + expectedHost }));
      }
      if (request.method === 'POST' && url.pathname === '/api/opencode/send') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本机通信客户端凭据。' });
        const adapter = service.adapters.opencode;
        if (!adapter?.verifySender) throw new Error('OpenCode identity bridge unavailable.');
        const input = await adapter.verifySender(await body(request));
        if (input.action) throw new Error('原生凭据不属于发送操作。');
        return json(response, 200, await service.send(input, { kind: 'opencode-tool-context', instanceId: input.instanceId,
          sessionId: input.from.id, nativeMessageId: input.nativeMessageId, cwd: input.cwd }));
      }
      if (request.method === 'POST' && url.pathname === '/api/checkpoint') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本机通信客户端凭据。' });
        return json(response, 200, await checkpoints.accept(await body(request)));
      }
      if (request.method === 'POST' && url.pathname === '/api/opencode/checkpoint') {
        if (!equal(request.headers.authorization, `Bearer ${token}`)) return json(response, 401, { error: '需要本项目的管理服务凭据。' });
        const input = await service.adapters.opencode.verifySender(await body(request));
        if (input.action !== 'checkpoint') throw new Error('原生凭据不属于维护回执。');
        return json(response, 200, await checkpoints.accept({ ...input.args, from: input.from }, {
          kind: 'opencode-tool-context', instanceId: input.instanceId, nativeMessageId: input.nativeMessageId, nativeUserMessageId: input.nativeUserMessageId,
        }));
      }
      const assets = { '/remote-pane.mjs': ['remote-pane.mjs', 'text/javascript'], '/traffic-pane.mjs': ['traffic-pane.mjs', 'text/javascript'], '/power-pane.mjs': ['power-pane.mjs', 'text/javascript'], '/programs-pane.mjs': ['programs-pane.mjs', 'text/javascript'], '/shutdown.html': ['shutdown.html', 'text/html'], '/shutdown.mjs': ['shutdown.mjs', 'text/javascript'], '/shutdown.css': ['shutdown.css', 'text/css'], '/shutdown-view.mjs': ['shutdown-view.mjs', 'text/javascript'], '/qr.mjs': ['qr.mjs', 'text/javascript'], '/restart-confirmation.mjs': ['restart-confirmation.mjs', 'text/javascript'], '/': ['index.html', 'text/html'], '/index.html': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/ui-state.mjs': ['ui-state.mjs', 'text/javascript'], '/context-ring.mjs': ['context-ring.mjs', 'text/javascript'], '/island.html': ['island.html', 'text/html'], '/island.css': ['island.css', 'text/css'], '/island.mjs': ['island.mjs', 'text/javascript'], '/island-state.mjs': ['island-state.mjs', 'text/javascript'], '/island-layout.mjs': ['island-layout.mjs', 'text/javascript'], '/island-appearance.mjs': ['island-appearance.mjs', 'text/javascript'], '/spring.mjs': ['spring.mjs', 'text/javascript'], '/liquid-glass.mjs': ['liquid-glass.mjs', 'text/javascript'], '/slider-motion.mjs': ['slider-motion.mjs', 'text/javascript'], '/glass-segmented.mjs': ['glass-segmented.mjs', 'text/javascript'], '/reorder.mjs': ['reorder.mjs', 'text/javascript'], '/island-settings-pane.mjs': ['island-settings-pane.mjs', 'text/javascript'], '/updates-pane.mjs': ['updates-pane.mjs', 'text/javascript'], '/connection-guidance.mjs': ['connection-guidance.mjs', 'text/javascript'], '/maintenance-view.mjs': ['maintenance-view.mjs', 'text/javascript'], '/prompt-editor.mjs': ['prompt-editor.mjs', 'text/javascript'], '/peer-settings.mjs': ['peer-settings.mjs', 'text/javascript'], '/background-work.mjs': ['background-work.mjs', 'text/javascript'], '/message-box-settings.mjs': ['message-box-settings.mjs', 'text/javascript'], '/session-hook.mjs': ['session-hook.mjs', 'text/javascript'], '/prompt-templates.mjs': ['prompt-templates.mjs', 'text/javascript'], '/styles.css': ['styles.css', 'text/css'] };
      if (request.method === 'GET' && assets[url.pathname]) {
        const [filename, type] = assets[url.pathname];
        response.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
        response.end(await readFile(join(root, 'public', filename))); return;
      }
      json(response, 404, { error: '接口不存在。' });
    } catch (error) { json(response, error.statusCode || 400, { error: error.message, ...(error.code ? { code: error.code } : {}), ...(error.notSubmitted === true ? { notSubmitted: true } : {}) }); }
  });
  try {
    if (port === 0) await listenLoopback(server);
    else {
      try { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); }); }
      catch (error) {
        // Only the default fixed port falls back; an explicit port must fail loudly.
        if (!portFallback || !['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
        await listenLoopback(server);
        store.warnings.push(`固定端口 ${port} 已被其他程序占用，本次改用端口 ${server.address().port}。外部程序请用命令行 notify，或读取 .plexus/connection.json 中的地址。`);
      }
    }
  }
  catch (error) { await controller.close(); await service.mailbox.close(); await service.codexQuota?.close(); store.close(); throw error; }
  actualPort = server.address().port;
  const connection = { url: `http://${host}:${actualPort}`, token, pid: process.pid, startedAt: new Date().toISOString() };
  const connectionFile = join(dataDirectory, 'connection.json');
  await writeFile(connectionFile, JSON.stringify(connection, null, 2) + '\n', { mode: 0o600 });
  if (startMonitoring) { remote?.start(); shutdown.start(); }
  if (startMonitoring) { controller.start(); controller.tickPromise = controller.tick().catch(error => store.event('manager_error', { error: error.message })); }
  async function close() {
    if (closed) return closingPromise; closed = true;
    closingPromise = (async () => {
    shutdown.close(); boxes.close(); remote?.close();
    await controller.close(); await service.mailbox.close(); await service.codexQuota?.close(); await prompts.close();
    for (const response of streams) response.end();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    try { const saved = JSON.parse(await readFile(connectionFile, 'utf8')); if (saved.pid === process.pid) await unlink(connectionFile); } catch { /* Already removed. */ }
    store.close();
    })();
    return closingPromise;
  }
  return { server, url: connection.url, close, service, store, monitor, controller, checkpoints, remote, shutdown, boxes };
}
function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
function json(response, status, value) {
  if (response.headersSent) { response.end(); return; }
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}
async function body(request) {
  if (!String(request.headers['content-type'] || '').startsWith('application/json')) { const error = new Error('请使用 JSON 请求。'); error.statusCode = 415; throw error; }
  let length = 0; const chunks = [];
  for await (const chunk of request) { length += chunk.length; if (length > 1024 * 1024) throw new Error('请求内容过大。'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
