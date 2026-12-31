// Turns Claude's messages into what the VS Code panel (new look, 2.1.355)
// shows for them, so the phone only draws. Kept on the computer: a new tool or
// wording needs no new app.
const string = value => typeof value === 'string' ? value : '';
const count = n => n.toLocaleString('en-US');
const plural = (n, word) => `${count(n)} ${word}${n === 1 ? '' : 's'}`;
const linesOf = text => { const t = text.replace(/\n+$/, ''); return t ? t.split('\n') : []; };
const fileName = path => string(path).split(/[\\/]/).filter(Boolean).at(-1) ?? '';
const folder = path => string(path).split(/[\\/]/).filter(Boolean).slice(0, -1).slice(-2).join('/');
const words = name => name.replace(/[_-]+/g, ' ').replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase().trim();
const cut = (text, n) => text.length > n ? text.slice(0, n) + '…' : text;
export const tokens = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n);

export function blockText(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map(b => b?.type === 'text' ? b.text : '').filter(Boolean).join('\n') : '';
}
// Shortened text is a list of strings and numbers; a number stands for that
// many hidden lines. The phone fetches the rest when asked.
const clipLine = line => line.length > 600 ? line.slice(0, 600) + '…' : line;
export function head(text, n) { const all = linesOf(text); return all.length <= n + 1 ? [all.map(clipLine).join('\n')] : [all.slice(0, n).map(clipLine).join('\n'), all.length - n]; }
function tail(text, n) { const all = linesOf(text); return all.length <= n + 1 ? [all.map(clipLine).join('\n')] : [all.length - n, all.slice(-n).map(clipLine).join('\n')]; }
function ends(text, first, last) { const all = linesOf(text); return all.length <= first + last + 1 ? [all.map(clipLine).join('\n')] : [all.slice(0, first).map(clipLine).join('\n'), all.length - first - last, all.slice(-last).map(clipLine).join('\n')]; }

const range = i => i.offset ? i.limit ? ` (lines ${i.offset}-${i.offset + i.limit - 1})` : ` (from line ${i.offset})` : '';
const TOOLS = {
  Bash: i => ({ name: 'Bash', subject: string(i.description), sign: '$', input: string(i.command) }),
  PowerShell: i => ({ name: 'PowerShell', subject: string(i.description), sign: '>', input: string(i.command) }),
  Read: i => ({ name: 'Read', subject: fileName(i.file_path) + range(i) }),
  Edit: i => ({ name: 'Edit', subject: fileName(i.file_path), extra: folder(i.file_path) }),
  MultiEdit: i => ({ name: 'Edit', subject: fileName(i.file_path), extra: folder(i.file_path) }),
  Write: i => ({ name: 'Write', subject: fileName(i.file_path), extra: folder(i.file_path) }),
  NotebookEdit: i => ({ name: `${i.edit_mode === 'insert' ? 'Insert' : i.edit_mode === 'delete' ? 'Delete' : 'Edit'} notebook cell`, subject: fileName(i.notebook_path) + (i.cell_id ? i.edit_mode === 'insert' ? ` after ${i.cell_id}` : `:${i.cell_id}` : ''), input: string(i.new_source) }),
  Glob: i => ({ name: 'Glob', subject: `"${string(i.pattern)}"${i.path ? ` (in ${fileName(i.path)})` : ''}`, mono: true }),
  Grep: i => { const where = [i.path && `in ${fileName(i.path)}`, i.glob && `glob: ${i.glob}`, i.type && `type: ${i.type}`].filter(Boolean).join(', '); return { name: 'Grep', subject: `"${string(i.pattern)}"${where ? ` (${where})` : ''}`, mono: true }; },
  Agent: i => ({ name: i.subagent_type && !['general-purpose', 'claude', 'fork'].includes(i.subagent_type) ? `${i.subagent_type} agent` : 'Agent', subject: string(i.description), prompt: string(i.prompt) }),
  TodoWrite: () => ({ name: 'Update todos' }),
  WebFetch: i => ({ name: 'Web Fetch', subject: string(i.url) }),
  WebSearch: i => ({ name: 'Web search', subject: string(i.query) }),
  Skill: i => ({ name: 'Skill', subject: string(i.skill) }),
  AskUserQuestion: i => ({ name: i.questions?.length > 1 ? `${i.questions.length} questions` : 'Question' }),
  EnterPlanMode: () => ({ name: 'Plan mode' }), ExitPlanMode: () => ({ name: 'Claude’s plan' }),
  Artifact: i => ({ name: `Artifact · ${string(i.action) || 'publish'}`, subject: fileName(i.file_path) || string(i.url) }),
  TaskCreate: i => ({ name: 'Create task', subject: string(i.subject) }), TaskUpdate: i => ({ name: 'Update task', subject: string(i.taskId) }), TaskList: () => ({ name: 'List tasks' }), TaskGet: i => ({ name: 'Read task', subject: string(i.taskId) }),
  TaskStop: i => ({ name: 'Stop task', subject: string(i.task_id ?? i.taskId) }), CronCreate: () => ({ name: 'Schedule' }), CronDelete: () => ({ name: 'Cancel schedule' }), CronList: () => ({ name: 'List schedules' }), ScheduleWakeup: () => ({ name: 'Schedule wakeup' }),
};
TOOLS.Task = TOOLS.Agent;
const HIDDEN = new Set(['ToolSearch', 'EndConversation']);
function mcpSubject(input) {
  for (const key of ['query', 'message', 'channel', 'repo', 'url', 'path', 'title', 'search', 'text', 'number', 'key', 'id', 'file', 'name']) {
    const value = input[key]; if (typeof value !== 'string' && typeof value !== 'number' || value === '') continue;
    if (key === 'url') { try { return new URL(value).hostname; } catch { return cut(String(value), 40); } }
    return cut(key === 'channel' ? `#${String(value).replace(/^#/, '')}` : String(value).replace(/\s+/g, ' '), 40);
  }
  return '';
}
export function presentTool(name, input) {
  input ??= {};
  if (Object.hasOwn(TOOLS, name)) return { subject: '', ...TOOLS[name](input) };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name), json = Object.keys(input).length ? JSON.stringify(input, null, 2) : '';
  if (mcp) return { name: `${mcp[1].replace(/^plugin_/, '').replace(/_/g, ' ')} MCP ·`, subject: words(mcp[2]), extra: mcpSubject(input), request: json };
  const split = words(name); return { name: /^[A-Z][A-Za-z\d]*$/.test(name) ? split[0].toUpperCase() + split.slice(1) : `[${name}]`, subject: '', fields: json };
}

// Rows of [kind, line number, text], from Claude's own patch or, before the
// edit ran, from the requested change.
export function diffOf(name, input, result) {
  const patch = Array.isArray(result?.structuredPatch) ? result.structuredPatch : [], rows = [];
  if (patch.length) {
    patch.forEach((h, at) => { let before = h.oldStart, after = h.newStart;
      if (at) { const last = patch[at - 1], gap = h.oldStart - last.oldStart - last.oldLines; rows.push(['…', null, gap > 0 ? plural(gap, 'unchanged line') : '']); }
      for (const line of h.lines ?? []) { const kind = line[0] === '+' ? '+' : line[0] === '-' ? '-' : ' '; if (line[0] === '\\') continue; rows.push([kind, kind === '-' ? before++ : (kind === ' ' && before++, after++), line.slice(1)]); } });
    return rows;
  }
  if (name === 'Write') return linesOf(string(input.content)).map((text, i) => ['+', i + 1, text]);
  for (const e of name === 'Edit' ? [input] : name === 'MultiEdit' && Array.isArray(input.edits) ? input.edits : []) {
    linesOf(string(e?.old_string)).forEach((text, i) => rows.push(['-', i + 1, text])); linesOf(string(e?.new_string)).forEach((text, i) => rows.push(['+', i + 1, text]));
  }
  return rows;
}
const DIFF_ROWS = 60;
const diffPart = rows => ({ diff: rows.slice(0, DIFF_ROWS).map(([k, n, t]) => [k, n, clipLine(t)]), ...(rows.length > DIFF_ROWS ? { diffMore: rows.length - DIFF_ROWS } : {}) });
const tally = rows => [rows.filter(r => r[0] === '+').length, rows.filter(r => r[0] === '-').length];

// Why a call did not go through, in the panel's words.
function outcome(text) {
  if (/^The user doesn't want to proceed with this tool use/.test(text)) {
    if (/this call was stopped while running/.test(text)) return { state: 'stopped', status: 'Stopped' };
    const reason = /reason for the rejection:\s*([\s\S]+)$/.exec(text)?.[1]?.trim(); return { state: 'stopped', status: 'Declined', text: reason ? `Reason: ${reason}` : '' };
  }
  if (/^Permission for this tool use was denied|^User chose to stay in plan mode/.test(text)) return { state: 'stopped', status: 'Declined', text: '' };
  if (/^\[Request interrupted by user/.test(text)) return { state: 'stopped', status: 'Interrupted', text: '' };
  if (/hook error|blocked by .*hook|^Permission to use .* (has been )?denied/i.test(text.slice(0, 300))) return { state: 'blocked', status: 'Blocked' };
  const exit = /^Exit code (\d+)/.exec(text); if (exit) return { state: 'error', status: { 124: 'Timed out · exit 124', 137: 'Killed · exit 137', 139: 'Crashed · exit 139', 143: 'Terminated · exit 143' }[exit[1]] ?? `Exit code ${exit[1]}` };
  return { state: 'error', status: 'Failed' };
}
const cleanError = text => cut(text.replace(/<\/?tool_use_error>/g, '').replace(/ ?STOP what you are doing[\s\S]*$/, '').trim(), 2000);

// What became of a command or an agent that runs on by itself: 'running', what
// Claude was told about its end, or 'unknown'.
const ENDED = { completed: 'finished', failed: 'failed', killed: 'stopped', stopped: 'stopped' }, endings = new WeakMap();
export function taskEnding(m) {
  if (m.type !== 'user') return null;
  if (!endings.has(m)) {
    const raw = blockText(m.message.content), id = /^\s*(?:\[SYSTEM NOTIFICATION[\s\S]*?)?<task-notification>[\s\S]*?<task-id>([\w-]+)<\/task-id>/.exec(raw)?.[1], status = ENDED[/<status>(\w+)<\/status>/.exec(raw)?.[1]];
    endings.set(m, id && status ? [id, status] : null);
  }
  return endings.get(m);
}
const IN_BACKGROUND = { running: 'background', finished: 'done', failed: 'error', stopped: 'stopped' };
const LEFT_RUNNING = /^Command (?:running in background with ID: |was (?:manually backgrounded by user with ID: |moved to the background \(ID: )|did not complete within its )/;
// Claude runs some calls of one message one after the other: changes to files
// always, and commands behind other commands or an open question.
const ALONE = ['Edit', 'Write', 'NotebookEdit'], SHELL = ['Bash', 'PowerShell'];
const waitsFor = (name, earlier) => ALONE.includes(name) || ALONE.includes(earlier) || SHELL.includes(name) && (SHELL.includes(earlier) || earlier === 'AskUserQuestion');

// `asked`: calls with an open request; `started`: commands known to run;
// `checking`: calls that are being checked before they may run.
function toolItem(block, answer, { busy, waitingFor, asked, checking, queued, task }) {
  const { name, id } = block, input = block.input ?? {}, view = presentTool(name, input), result = answer?.result, shell = name === 'Bash' || name === 'PowerShell';
  const item = { k: id, t: 'tool', name: view.name, subject: view.subject, state: 'done', ...(view.mono ? { mono: true } : {}), ...(view.extra ? { extra: view.extra } : {}) };
  if (!answer) item.state = waitingFor === id ? 'waiting' : !busy ? 'neutral' : queued?.has(id) || asked?.has(id) || checking?.has(id) ? 'queued' : 'running';
  const leftRunning = taskId => IN_BACKGROUND[task?.(taskId)] ?? 'neutral';
  let failed = null;
  if (answer?.error) { failed = outcome(answer.text); item.state = failed.state; item.status = failed.status; }
  const errorText = failed ? failed.text ?? cleanError(answer.text) : '';
  if (shell) {
    item.sign = view.sign; item.in = head(view.input, 3);
    if (!view.subject) { item.subject = cut(linesOf(view.input)[0] ?? '', 60); item.plain = true; }
    if (failed) { if (errorText) item.out = ends(errorText, 8, 6); return item; }
    if (!answer) return item;
    if (result?.backgroundTaskId || LEFT_RUNNING.test(answer.text)) { item.state = leftRunning(result?.backgroundTaskId ?? /\bID: ([\w-]{1,40})/.exec(answer.text)?.[1]); item.out = [/^Command running in/.test(answer.text) ? 'Started in the background' : 'Moved to the background']; item.fold = true; return item; }
    const text = result && typeof result.stdout === 'string' ? [result.stdout, result.stderr].filter(Boolean).join('\n') : answer.text, shown = /^\((Bash|PowerShell) completed with no output\)$/.test(text.trim()) ? '' : text, n = linesOf(shown).length;
    item.out = n ? tail(shown, 5) : ['No output']; if (!item.plain) { item.fold = true; if (n) item.status = /<persisted-output>/.test(shown) ? 'Long output' : plural(n, 'line'); }
    return item;
  }
  if (['Edit', 'MultiEdit', 'Write'].includes(name)) {
    const rows = diffOf(name, input, failed ? null : result), [plus, minus] = tally(rows); Object.assign(item, diffPart(rows));
    if (failed) { if (failed.state === 'error') item.status = `${view.name} failed`; if (errorText) item.out = head(errorText, 8); item.dull = true; }
    else if (name === 'Write' && result?.type !== 'update') item.status = rows.length ? plural(rows.length, 'line') : 'Empty file';
    else { item.added = plus; item.removed = minus; }
    return item;
  }
  if (name === 'AskUserQuestion') { item.questions = askedQuestions(input, result); if (answer) item.status = failed ? failed.status : 'Answered'; return item; }
  if (name === 'ExitPlanMode') { item.markdown = string(input.plan) || string(result?.plan); if (answer) item.status = failed ? 'Stayed in plan mode' : 'Approved'; if (/^Reason: /.test(errorText)) item.out = [errorText.slice(8)]; item.fold = true; return item; }
  if (name === 'TodoWrite') { item.todos = (Array.isArray(input.todos) ? input.todos : []).slice(0, 100).map(t => ({ text: cut(string(t.content), 400), state: string(t.status) })); if (!failed) item.status = item.todos.length ? `${item.todos.filter(t => t.state === 'completed').length} of ${item.todos.length} done` : 'Empty list'; return item; }
  if (failed) { if (errorText) item.out = head(errorText, 8); if (view.fields) item.in = head(view.fields, 15); return item; }
  if (view.prompt) { item.prompt = head(view.prompt, 12); item.fold = true; if (result?.isAsync || result?.status === 'async_launched') item.state = leftRunning(result.agentId); else if (answer) { item.out = head(answer.text, 12); item.status = 'Finished'; } return item; }
  if (view.fields) { item.in = head(view.fields, 15); item.fold = Boolean(answer); }
  if (view.input) { item.in = head(view.input, 12); item.fold = true; }
  if (view.request) { item.request = head(view.request, 15); item.fold = true; }
  if (!answer) return item;
  const listed = Array.isArray(result?.filenames) ? result.filenames.join('\n') : '';
  if (name === 'Read') { const f = result?.file ?? result ?? {}; if (f.numLines === 0) item.status = 'Empty file'; else if (f.totalLines > f.numLines && !input.offset) item.status = f.numLines === 1 ? `line ${f.startLine}` : `lines ${f.startLine}-${f.startLine + f.numLines - 1}`; return item; }
  if (name === 'Glob') { const n = result?.numFiles ?? linesOf(answer.text).length; item.status = result?.truncated ? `First ${n} files` : n ? plural(n, 'file') : 'No files found'; if (n) { item.out = head(listed || answer.text, 20); item.fold = true; } return item; }
  if (name === 'Grep') {
    const none = result ? !(result.numFiles || result.numLines || result.numMatches) : /^No (matches|files) found/.test(answer.text);
    item.status = none ? 'No matches found' : result?.mode === 'count' ? plural(result.numMatches ?? 0, 'matches').replace('matchess', 'matches') : result?.mode === 'content' ? plural(result.numLines ?? linesOf(answer.text).length, 'line') : plural(result?.numFiles ?? linesOf(answer.text).length, 'file');
    if (!none) { item.out = head(result?.mode === 'content' ? answer.text : listed || answer.text, 20); item.fold = true; } return item;
  }
  if (name === 'WebFetch') { item.status = 'Fetched'; return item; }
  if (name === 'WebSearch') { const links = [...answer.text.matchAll(/"title":"((?:[^"\\]|\\.)*)","url":"([^"]+)"/g)]; if (links.length) { item.status = plural(links.length, 'result'); item.out = head(links.map(l => `${l[1]}  ${l[2].split('/')[2]}`).join('\n'), 4); item.fold = true; } return item; }
  if (name === 'EnterPlanMode') { item.status = 'Entered'; return item; }
  if (name === 'Skill') return item;
  if (answer.text.trim()) { item.out = head(answer.text, 15); item.fold = true; } else item.status = 'No output';
  return item;
}
export function askedQuestions(input, result) {
  const answers = result?.answers ?? input.answers ?? {};
  return (Array.isArray(input.questions) ? input.questions : []).slice(0, 8).map(q => ({ question: string(q.question), header: string(q.header), multi: q.multiSelect === true,
    options: (Array.isArray(q.options) ? q.options : []).slice(0, 12).map(o => ({ label: string(o.label), description: string(o.description), ...(o.preview ? { preview: cut(string(o.preview), 4000) } : {}) })), ...(answers[q.question] ? { answer: String(answers[q.question]) } : {}) }));
}

function userItem(m) {
  const content = m.message.content, blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  const raw = blocks.filter(b => b?.type === 'text').map(b => b.text).join('\n'), images = blocks.filter(b => b?.type === 'image').length, files = blocks.filter(b => b?.type === 'document').map(b => b.name || 'File'), k = m.uuid;
  if (/^\s*\[Request interrupted by user/.test(raw)) return { k, t: 'note', kind: 'interrupted', text: 'Interrupted' };
  if (m.meta || m.synthetic && m.origin !== 'peer') return null;
  if (m.mode === 'task-notification' || m.origin === 'task-notification' || /^\s*<task-notification>/.test(raw)) {
    const summary = /<summary>([\s\S]*?)<\/summary>/.exec(raw)?.[1]?.trim() ?? '', status = /<status>(\w+)<\/status>/.exec(raw)?.[1], what = /(?:Background command|Agent|Monitor) "([\s\S]*?)"/.exec(summary), kind = /^Agent/.test(summary) ? 'Agent' : 'Command';
    const end = status === 'failed' ? /exit code (\d+)/.exec(summary)?.[1] ? `Exit code ${/exit code (\d+)/.exec(summary)[1]}` : 'failed' : ['killed', 'stopped'].includes(status) ? 'stopped' : 'finished';
    return { k, t: 'note', kind: status === 'failed' ? 'error' : 'task', text: what ? `${kind} “${what[1]}” ${end}` : summary || 'Background task finished' };
  }
  const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(raw);
  if (command) return { k, t: 'user', command: command[1].trim(), text: /<command-args>([\s\S]*?)<\/command-args>/.exec(raw)?.[1]?.trim() ?? '', at: m.at };
  const output = /^\s*<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>/.exec(raw);
  if (output || /^\s*<local-command-caveat>/.test(raw)) { const text = output?.[2].replace(/\u001b\[[0-9;]*m/g, '').trim(); return text ? { k, t: 'note', kind: 'output', text: cut(text, 6000) } : null; }
  const chips = [...raw.matchAll(/<ide_opened_file>[\s\S]*?opened the file (\S.*?) in the IDE[\s\S]*?<\/ide_opened_file>/g)].map(x => fileName(x[1])).concat([...raw.matchAll(/<ide_selection>[\s\S]*?lines (\d+) to (\d+) from (\S.*?):/g)].map(x => `${fileName(x[3])} ${x[1]}-${x[2]}`), files);
  const text = raw.replace(/<(ide_opened_file|ide_selection|ide_diagnostics|system-reminder)>[\s\S]*?<\/\1>\s*/g, '').trim();
  if (!text && !images && !files.length) return null;
  return { k, t: 'user', text, at: m.at, ...(images ? { images } : {}), ...(chips.length ? { chips } : {}), ...(m.origin === 'peer' ? { peer: true } : {}) };
}

export function presentMessages(messages, state = { busy: false, waitingFor: null }) {
  const answers = new Map();
  for (const m of messages) if (m.type === 'user' && Array.isArray(m.message.content)) { const results = m.message.content.filter(b => b?.type === 'tool_result');
    for (const b of results) answers.set(b.tool_use_id, { error: b.is_error, text: blockText(b.content), result: results.length === 1 ? m.result ?? null : null }); }
  // A text is known by its message and its place in it, however it was read: live
  // or from the transcript. The first message may have lost its beginning.
  const texts = new Map(), places = new Map(), first = messages.find(m => m.type === 'assistant' && !m.parent), whole = first !== messages[0];
  for (const m of messages) if (m.type === 'assistant' && !m.parent && m.message.id && (whole || m.message.id !== first.message.id)) for (const block of Array.isArray(m.message.content) ? m.message.content : []) { const at = places.get(m.message.id) ?? 0; places.set(m.message.id, at + 1); if (block.type === 'text') texts.set(block, `${m.message.id}:${at}`); }
  const items = [], hiddenAgent = id => { const a = answers.get(id); return a ? a.result?.isAsync || a.result?.status === 'async_launched' : false; };
  let reads = null;
  const push = item => { reads = null; items.push(item); };
  const ended = new Map(messages.map(taskEnding).filter(Boolean)), queued = new Set(), open = [];
  if (state.busy) for (const m of messages) if (m.type === 'assistant' && Array.isArray(m.message.content)) for (const block of m.message.content) if (block.type === 'tool_use' && !answers.has(block.id)) {
    const call = { id: block.id, name: block.name, of: `${m.message.id}:${m.parent ?? ''}` };
    if (!state.started?.has(call.id) && open.some(o => o.of === call.of && waitsFor(call.name, o.name))) queued.add(call.id);
    open.push(call);
  }
  const live = state.task; state = { ...state, queued, task: id => ended.get(id) ?? live?.(id) };
  messages.forEach((m, index) => {
    if (m.type === 'system') {
      if (m.subtype === 'compact_boundary') { const meta = m.data?.compact_metadata ?? {}, before = meta.preTokens ?? meta.pre_tokens;
        push({ k: m.uuid, t: 'compact', text: ['Compacted', meta.trigger, before ? `from ${tokens(before)} tokens` : ''].filter(Boolean).join(' · '), summary: '' }); }
      else if (['local_command', 'informational', 'api_error', 'model_fallback'].includes(m.subtype) && m.data?.level !== 'info') { const text = string(m.data?.content || m.data?.error).replace(/<[^>]+>/g, '').trim(); if (text) push({ k: m.uuid, t: 'note', kind: m.subtype === 'api_error' ? 'error' : m.data?.level === 'warning' ? 'warning' : 'output', text: cut(text, 6000) }); }
      return;
    }
    if (m.type === 'user') {
      if (m.parent || Array.isArray(m.message.content) && m.message.content.some(b => b?.type === 'tool_result')) return;
      if (m.summary) { const last = items.at(-1); if (last?.t === 'compact') last.summary = cut(blockText(m.message.content).replace(/^This session is being continued[\s\S]*?\n+/, '').replace(/\n+If you need specific details from before compaction[\s\S]*$/, ''), 60000); return; }
      const item = userItem(m); if (item) push(item); return;
    }
    if (m.parent && hiddenAgent(m.parent)) return;
    const blocks = Array.isArray(m.message.content) ? m.message.content : [];
    blocks.forEach((block, i) => {
      const k = (m.key ?? m.uuid) + (blocks.length > 1 ? `:${i}` : '');
      if (block.type === 'text' && block.text.trim() && !m.parent) return push(m.apiError ? { k, t: 'note', kind: 'error', text: block.text } : { k: m.key ?? texts.get(block) ?? k, t: 'text', text: block.text, at: m.at });
      if (block.type === 'thinking' && !m.parent) {
        // Short thoughts without text are left out, as in the panel, unless nothing follows them.
        const last = !state.busy && !messages.slice(index + 1).some(x => x.type === 'assistant' && !x.parent);
        if (block.shown || m.thinkingMs >= 10000 || last) push({ k, t: 'thinking', text: m.thinkingMs === undefined ? 'Thought' : `Thought for ${Math.max(1, Math.round(m.thinkingMs / 1000))}s` });
        return;
      }
      if (block.type !== 'tool_use' || HIDDEN.has(block.name)) return;
      const item = { ...toolItem(block, answers.get(block.id), state), ...(m.parent ? { agent: true } : {}) };
      // Reads in a row share one line, unless one goes wrong. One that is under
      // way is there already, so no line comes only to go again.
      const read = block.name === 'Read' && ['done', 'running'].includes(item.state);
      if (read && reads) { reads.subject += `, ${item.subject}`; if (item.state === 'running') reads.state = 'running'; delete reads.status; return; }
      push(item); if (read) reads = item;
    });
  });
  return items;
}
// The block being written. A thought is shown in the working line instead.
export const presentPartial = p => p.type === 'text' && p.text.trim() ? { k: `${p.id}:${p.index}`, t: 'text', text: p.text, live: true } : null;
// A tool call whose input takes long to write. Half an input is not valid, so
// as in the panel only the file and the number of lines so far are shown. The
// row has the key of the call it becomes.
const WRITING = { Write: 'Writing the file…', Edit: 'Writing the change…', Bash: 'Writing the command…', PowerShell: 'Writing the command…' };
export const WRITING_AFTER_MS = 2000;
export const isWriting = p => p.type === 'tool_use' && Object.hasOwn(WRITING, p.name);
export function presentWriting(p, { plan = false } = {}) {
  const files = p.name === 'Write' || p.name === 'Edit', lines = p.name === 'Edit' ? 0 : (p.text.match(/\\[\s\S]/g) ?? []).filter(escape => escape === '\\n').length;
  let path = ''; try { path = files && !plan ? JSON.parse(/^\s*\{\s*"file_path"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(p.text)?.[1] ?? '""') : ''; } catch { /* not a whole string yet */ }
  const word = WRITING[p.name], far = lines ? `${plural(lines, 'line')} so far` : '', named = Boolean(path);
  return { k: p.toolId, t: 'tool', name: p.name, state: 'writing', subject: named ? fileName(path) : far && p.name === 'Write' ? '' : word, ...(named ? { extra: folder(path) } : {}), ...(far || named ? { note: far || word } : {}) };
}

export function fullText(messages, key) {
  for (const m of messages) for (const b of Array.isArray(m.message?.content) ? m.message.content : []) if (b?.type === 'tool_use' && b.id === key) {
    const found = messages.flatMap(x => x.type === 'user' && Array.isArray(x.message.content) ? x.message.content.map(c => [c, x]) : []).find(([c]) => c?.type === 'tool_result' && c.tool_use_id === key);
    const view = presentTool(b.name, b.input), rows = diffOf(b.name, b.input ?? {}, found?.[1].result);
    return { in: view.input ?? view.fields ?? view.request ?? view.prompt ?? '', out: found ? blockText(found[0].content) : '', ...(rows.length ? { diff: rows } : {}) };
  }
  throw new Error('这段内容已经不在当前范围内，请重新打开会话。');
}

// The card for an open request: the same title, details and choices as in the panel.
const PLACES = { localSettings: 'this project (just you)', userSettings: 'all projects', projectSettings: 'this project (shared)', session: 'this session' };
function always(p) {
  const rules = p.suggestions.filter(s => s?.type === 'addRules').flatMap(s => s.rules ?? []), directories = p.suggestions.filter(s => s?.type === 'addDirectories').flatMap(s => s.directories ?? []), mode = p.suggestions.find(s => s?.type === 'setMode')?.mode;
  if (p.noAlways || !p.suggestions.length || !rules.length && mode && !['default', 'acceptEdits', 'plan', 'auto'].includes(mode)) return null;
  if (!rules.length && !directories.length) return { text: mode === 'acceptEdits' ? 'Yes, allow all edits and deletes this session' : mode === 'default' ? 'Yes, return to normal mode' : 'Yes, and don’t ask again' };
  const ruleText = r => { const c = string(r.ruleContent); if (!c) return r.toolName === 'WebSearch' ? 'all web searches' : presentTool(r.toolName, {}).name.replace(/ ·$/, ''); if (r.toolName === 'Read') return `reading from ${fileName(c.replace(/\/\*\*$/, '')) || c}`; return c.endsWith(':*') ? cut(c, 64) : c.length > 20 ? c.slice(0, 17) + '…' : c; };
  const named = rules.map(ruleText), dirs = directories.map(d => fileName(d) || d);
  const text = named.length ? `Yes, allow ${named.length === 1 ? named[0] : named.length === 2 ? `${named[0]} and ${named[1]}` : `${named[0]} and ${named.length - 1} more`}${dirs.length ? ` and access to ${dirs[0]}` : ''}` : `Yes, allow access to ${dirs.join(', ')}`;
  const offered = p.suggestions.filter(s => s?.type !== 'setMode').map(s => s.destination), destination = ['userSettings', 'projectSettings', 'localSettings', 'session'].find(d => offered.includes(d)) ?? 'session';
  // The exact rules, because the shortened text can hide what is being granted.
  return { text, destination, places: Object.entries(PLACES), rules: rules.map(r => `${r.toolName}${r.ruleContent ? `(${r.ruleContent})` : ''}`).concat(directories), ...(!named.length && mode === 'acceptEdits' ? { suffix: 'and all edits and deletes this session' } : {}) };
}
const TITLES = {
  Bash: i => i.dangerouslyDisableSandbox ? 'Run outside sandbox?' : 'Allow this bash command?', PowerShell: i => i.dangerouslyDisableSandbox ? 'Run outside sandbox?' : 'Allow this PowerShell command?',
  Edit: i => `Make this edit to ${fileName(i.file_path)}?`, MultiEdit: i => `Make this edit to ${fileName(i.file_path)}?`, NotebookEdit: i => `Make this edit to ${fileName(i.notebook_path)}?`, Write: i => `Allow write to ${fileName(i.file_path)}?`,
  Read: i => `Allow reading from ${fileName(i.file_path)}?`, Glob: i => i.path ? `Allow glob search in ${fileName(i.path)}?` : 'Allow this glob command?', Grep: i => i.path ? `Allow grep in ${fileName(i.path)}?` : 'Allow this grep command?',
  WebFetch: () => 'Allow fetching this URL?', WebSearch: () => 'Allow this web search?', Skill: i => `Use skill /${string(i.skill)}?`, Agent: () => 'Start this agent?', Task: () => 'Start this agent?', Monitor: () => 'Run and monitor this command?',
  CronCreate: () => 'Schedule this prompt?', TaskStop: () => 'Stop this task?', EnterPlanMode: () => 'Enter plan mode?', ExitPlanMode: i => i.plan ? 'Accept this plan?' : 'Exit plan mode?',
};
export function presentPermission(p, { autoMode = false } = {}) {
  const i = p.input ?? {}, view = presentTool(p.tool, i), mcp = /^mcp__(.+?)__(.+)$/.exec(p.tool), base = { id: p.id, toolUseId: p.toolUseId, ...(p.agentId ? { agent: true } : {}), ...(p.reason ? { reason: cut(string(p.reason), 2000) } : {}) };
  if (p.tool === 'AskUserQuestion') return { ...base, kind: 'questions', title: 'Question', questions: askedQuestions(i) };
  const title = TITLES[p.tool]?.(i) ?? (mcp ? `Allow ${mcp[1]} to use ${words(mcp[2])}?` : `Allow ${view.name.replace(/[[\]]/g, '')}?`);
  if (p.tool === 'ExitPlanMode') return { ...base, kind: 'plan', title, markdown: cut(string(i.plan), 200000), choices: [[autoMode ? 'auto' : 'acceptEdits', autoMode ? 'Yes, and use auto mode' : 'Yes, and auto-accept edits'], ['default', 'Yes, and manually approve edits']], no: 'No, keep planning' };
  const card = { ...base, kind: 'tool', title, no: 'No', always: always(p) };
  // Everything that is being approved is shown in full, never shortened.
  if (view.sign) { card.sign = view.sign; card.command = view.input; const text = string(i.description) || string(p.description); if (text) card.description = text; }
  else if (['Edit', 'MultiEdit', 'Write'].includes(p.tool)) { card.path = string(i.file_path); card.diff = diffOf(p.tool, i, null); card.description = i.replace_all ? 'Replaces every match in the file.' : p.tool === 'Write' ? 'Creates the file or overwrites it.' : ''; }
  else if (p.tool === 'WebFetch') card.command = string(i.url); else if (p.tool === 'WebSearch') card.command = string(i.query);
  else if (Object.keys(i).length) card.command = Object.values(i).every(v => typeof v !== 'object') ? Object.entries(i).map(([k, v]) => `${k}: ${v}`).join('\n') : JSON.stringify(i, null, 2);
  if (p.tool === 'Skill') card.description = 'Claude may use instructions, code, or files from this skill.';
  if (p.blockedPath) card.blockedPath = p.blockedPath;
  return card;
}

const LIMITS = { five_hour: '5-hour limit', seven_day: 'weekly limit', seven_day_opus: 'weekly Opus limit', seven_day_sonnet: 'weekly Sonnet limit' };
export function presentLimit(info) {
  if (!info || info.status === 'allowed') return null;
  const name = LIMITS[info.rateLimitType] ?? 'usage limit', resetsAt = Number.isFinite(info.resetsAt) ? info.resetsAt * (info.resetsAt < 1e12 ? 1000 : 1) : null;
  if (info.status === 'rejected') return { level: 'error', text: `You’ve hit your ${name}`, resetsAt };
  const used = info.utilization > 1 ? info.utilization : info.utilization * 100;
  return { level: 'warning', text: Number.isFinite(used) ? `You’ve used ${Math.floor(used)}% of your ${name}` : `Approaching ${name}`, resetsAt };
}
export function presentRetry(r, at) {
  if (!r) return null;
  const cause = r.error === 'overloaded' ? 'Server overloaded' : r.error_status >= 500 ? 'Server error' : r.no_response || r.error === 'unknown' && r.error_status == null && r.attempt >= Math.min(3, r.max_retries) ? 'No answer from the server' : null;
  return { cause, attempt: r.attempt, max: r.max_retries, until: at + (r.retry_delay_ms ?? 0) };
}
