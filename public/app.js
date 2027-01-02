import { setupPromptEditor } from './prompt-editor.mjs';
import { mountIslandSettings } from './island-settings-pane.mjs';
import { mountUpdates } from './updates-pane.mjs';
import { setupRestartConfirmation } from './restart-confirmation.mjs';
import { setupPeerSettings } from './peer-settings.mjs';
import { mountRemote } from './remote-pane.mjs';
import { countsAsWorking, setupBackgroundSettings } from './background-work.mjs';
import { setupMessageBoxSettings } from './message-box-settings.mjs';
import { clientApp } from './island-state.mjs';
import { setupSessionHook } from './session-hook.mjs';
import { setupMotion, revealPanel, syncTabIndicator } from './ui-state.mjs';
import { createContextRing, updateContextRing, fillContextRing, countTo, retarget } from './context-ring.mjs';
import { attachSliderMotion } from './slider-motion.mjs';
import { attachGlassSegmented } from './glass-segmented.mjs';
import { enableReorder } from './reorder.mjs';
let { maintenanceView, maintenanceChoices, maintenanceDiagnostic, quotaView, peerDeliveryView, accountQuotaExhausted } = await import('./maintenance-view.mjs');
import { usageView, addressOf, clientName, deliveryLabels, deliveryNote, deliveryChoices, autoCompressEnabled, projectMembers, workspaceAddresses, messageMatches, validThresholds, PolicySaver, directoryConnection, connectionGuidance, sessionConnected, openCodeContextState, reconcileChildren, recordedCodexWorking, claudeAttachHint } from './ui-state.mjs';
const $ = id => document.getElementById(id);
setupMotion();
// Messages are listed a page at a time, newest first.
const MESSAGE_PAGE = 200;
const state = { config: null, codex: null, online: true, mode: 'directories', directories: [], groups: [], sessions: [],
  picks: { directories: null, custom: null }, selectedAddress: null, expanded: new Set(), known: new Set(), connectedOnly: false,
  tab: 'overview', messages: [], selectedMessage: null, messageRequest: 0, messageLimit: MESSAGE_PAGE, messagesMore: false, heldIds: [], messageBodies: new Map(), messageSearch: '', scope: '', discoveryBusy: false, closed: false,
  editors: new Map(), cards: new Map(), connectionHelp: null, groupDraft: null, directoryDraft: null, events: null, discoveryReady: false, discoveryError: null };
const activities = { idle: '空闲', running: '工作中', quota_limited: '等待额度', recovery_pending: '接续暂缓', peer_pending: '等待消息接收', waiting_permission: '等待权限', waiting_input: '等待答复', initializing: '初始化中', unloaded: '未加载', offline: '离线', unknown: '待确认' };
const phases = { waiting_client: '等待客户端重连', interrupting: '正在暂停任务', writing_handoff: '保存交付文档', awaiting_handoff_end: '等待交付轮次结束', compacting: '正在整理', restoring: '加载上文', awaiting_restore_end: '等待恢复轮次结束', needs_attention: '需要处理', user_intervened: '用户已介入', completed: '维护已完成', cancelled: '维护已取消' };
const name = s => s.name || '未命名会话';
const label = s => `${s.client}://${name(s)}:${s.id}`;
const projects = () => state.mode === 'custom' ? state.groups : state.directories;
const currentProject = () => projects().find(p => p.id === state.picks[state.mode]);
const projectName = p => state.mode === 'custom' ? p.name : p.label && p.label !== p.path ? p.label : p.path.replaceAll('\\','/').split('/').filter(Boolean).at(-1) || p.path;
const members = () => projectMembers(currentProject(), state.sessions, state.mode);
const currentSession = () => members().find(s => addressOf(s) === state.selectedAddress);
const activity = s => s.missing ? 'offline' : s.monitoring?.runtime?.connected && s.monitoring.runtime.quotaRestart?.pending ? 'recovery_pending'
  : s.client === 'codex' && s.monitoring?.runtime?.activity === 'idle' && accountQuotaExhausted(s.monitoring.runtime) ? 'quota_limited'
  : s.monitoring?.runtime?.activity === 'unknown' && s.monitoring.runtime.pendingPeerMessages > 0 && !s.monitoring.runtime.busy ? 'peer_pending'
  // Sessions Plexus cannot control (Claude CLI, desktop Code tab) still report busy/idle natively.
  : s.live && s.nativeActivity && !s.monitoring?.runtime?.connected ? s.nativeActivity
  : countsAsWorking(s, state.config?.claudeBackgroundTasksWorking !== false) ? 'running'
  : recordedCodexWorking(s) ? 'running'
  : s.monitoring?.runtime?.activity || (s.live ? 'initializing' : 'unknown');
const connected = s => !s.missing && sessionConnected(s, { directory: state.directories.find(d => d.id === s.directoryIds?.[0]), codex: state.codex, online: state.online });
async function refreshMaintenanceView(revision = String(Date.now())) {
  const next = await import('./maintenance-view.mjs?revision=' + encodeURIComponent(revision));
  ({ maintenanceView, maintenanceChoices, maintenanceDiagnostic, quotaView, peerDeliveryView, accountQuotaExhausted } = next);
  // Replace display rules in the open page without losing prompt drafts,
  // pending form edits, navigation or restart-consent selections.
  for (const card of state.cards.values()) card.signature = null;
}
// Icons live in one sprite at the top of the page.
function icon(name){const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');svg.setAttribute('class','icon icon-'+name);svg.setAttribute('aria-hidden','true');use.setAttribute('href','#i-'+name);svg.append(use);return svg;}
function iconButton(name,text,className,action){const node=button(text,className,action);node.prepend(icon(name));return node;}
function el(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
// The threshold slider paints its fill up to the knob from --fraction.
function paintRange(range){const min=Number(range.min),max=Number(range.max),v=Number(range.value);range.style.setProperty('--fraction',String(Math.max(0,Math.min(1,(v-min)/(max-min)))||0));}
function setText(node, value) { const next=String(value??'');if(node.textContent!==next)node.textContent=next; }
function projectIcon(custom, expanded) {
  const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 20 20');svg.setAttribute('class','folder-icon project-icon');svg.setAttribute('aria-hidden','true');
  svg.setAttribute('fill','none');svg.setAttribute('stroke','currentColor');svg.setAttribute('stroke-width','1.4');svg.setAttribute('stroke-linecap','round');svg.setAttribute('stroke-linejoin','round');
  const paths=custom?['M7 2.5h6a1.5 1.5 0 0 1 1.5 1.5v2','M4 5.5h9.5A1.5 1.5 0 0 1 15 7v7.5a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 4 5.5Z','M15 8h1a1.5 1.5 0 0 1 1.5 1.5V16a1.5 1.5 0 0 1-1.5 1.5H7']
    :expanded?['M2.5 8V5a1.5 1.5 0 0 1 1.5-1.5h3l2 2h6A1.5 1.5 0 0 1 16.5 7v1','M3.5 8.5h13a1 1 0 0 1 1 1.3l-1.4 5.5a1.5 1.5 0 0 1-1.5 1.2H4.4a1.5 1.5 0 0 1-1.5-1.2L1.5 9.8a1 1 0 0 1 1-1.3Z']
    :['M2.5 6V5a1.5 1.5 0 0 1 1.5-1.5h3l2 2h7A1.5 1.5 0 0 1 17.5 7v8a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 15V6Z','M2.5 7.5h15'];
  for(const d of paths){const path=document.createElementNS(ns,'path');path.setAttribute('d',d);svg.append(path);}return svg;
}
function button(text, className, action) { const node = el('button', className, text); node.type = 'button';if(text)node.dataset.renderKey='action:'+text;
  node.onclick = event => {
    const target = event.currentTarget; if (target.dataset.uiBusy) return;
    const result = action(event);
    if (result?.then) { target.dataset.uiBusy = 'true'; return result.finally(() => { delete target.dataset.uiBusy; }); }
    return result;
  }; return node;
}
function setError(id, text = '') { $(id).textContent = text; $(id).hidden = !text; }
let toastTimer;
function toast(text) { clearTimeout(toastTimer);if(!text){$('toast').hidden=true;return;}$('toast').textContent = text; $('toast').hidden = false; toastTimer = setTimeout(() => $('toast').hidden = true, 4200); }
function timestamp(value, full = false) {
  if (!value || !Number.isFinite(Date.parse(value))) return '等待数据';
  return new Intl.DateTimeFormat('zh-CN', full ? { month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false } : {hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(value));
}
async function request(path, options = {}) {
  const response = await fetch(path, { cache: 'no-store', ...options }); const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || '请求失败'), { status: response.status, policy: data.policy, notSubmitted: data.notSubmitted===true }); return data;
}
async function post(path, body, retried = false) {
  try { return await request(path, {method:'POST',headers:{'Content-Type':'application/json','X-Plexus-UI':state.config.csrfToken},body:JSON.stringify(body)}); }
  catch (error) { if (error.status === 403 && !retried) { state.config = await request('/api/config'); return post(path,body,true); } throw error; }
}
async function copy(value) { try { await navigator.clipboard.writeText(value); toast('已复制'); } catch { toast('复制失败，请选中文本手动复制。'); } }
function remember() { try { localStorage.setItem('plexus-workspace-v2',JSON.stringify({mode:state.mode,picks:state.picks,address:state.selectedAddress,expanded:[...state.expanded],known:[...state.known]})); } catch {} }
function ensureSelection() {
  if (!currentProject()) { state.picks[state.mode] = projects()[0]?.id || null; state.selectedAddress = null; }
  if (state.selectedAddress && !currentSession()) state.selectedAddress = null;
}
let navigationReturnFocus = null;
function setMobileNavigation(open, { content = false, animate = true } = {}) {
  const sidebar=$('sidebar'),main=document.querySelector('.main-pane'),mobile=matchMedia('(max-width:760px)').matches,wasOpen=sidebar.classList.contains('mobile-open');
  open=mobile&&open;document.body.classList.toggle('navigation-motion',animate);
  if(open&&!wasOpen)navigationReturnFocus=document.activeElement;
  sidebar.classList.toggle('mobile-open',open);sidebar.inert=mobile&&!open;main.inert=open;$('sidebar-scrim').hidden=!open;
  if(open){sidebar.setAttribute('role','dialog');sidebar.setAttribute('aria-modal','true');}
  else{sidebar.removeAttribute('role');sidebar.removeAttribute('aria-modal');}
  updateNavigationButton();
  if(open&&!wasOpen)requestAnimationFrame(()=>{if(sidebar.classList.contains('mobile-open'))$('sidebar-close').focus({preventScroll:true});});
  else if(wasOpen&&!open&&mobile){
    const target=content?$('workspace-title'):navigationReturnFocus?.isConnected?navigationReturnFocus:$('sidebar-toggle');
    if(content)target.tabIndex=-1;target.focus({preventScroll:true});
  }
}
function closeMobileNavigation(options) { setMobileNavigation(false,options); }
function updateNavigationButton() { $('sidebar-toggle').setAttribute('aria-expanded', String(matchMedia('(max-width:760px)').matches ? $('sidebar').classList.contains('mobile-open') : !document.body.classList.contains('sidebar-hidden'))); }
function selectProject(project, address = null) {
  const changed=state.picks[state.mode]!==project.id||state.selectedAddress!==address;
  state.picks[state.mode] = project.id; state.selectedAddress = address; state.selectedMessage = null;
  if(address)setTab('overview');
  state.expanded.add(state.mode+':'+project.id); remember(); renderNavigation(); renderWorkspace(); updateScope(); closeMobileNavigation({content:true});
  syncTabIndicator({animate:false});if(changed)revealPanel($(state.tab==='overview'?'inspector':'messages-panel'));
}
function setMode(mode) { const changed=state.mode!==mode;state.mode = mode; state.selectedAddress = null; ensureSelection(); remember(); renderNavigation(); renderWorkspace(); updateScope();if(changed)revealPanel($(state.tab==='overview'?'inspector':'messages-panel')); }
function setTab(tab) {
  const changed=state.tab!==tab;
  state.tab = tab;
  for (const key of ['overview','messages']) { $('tab-'+key).setAttribute('aria-selected',String(key===tab)); $('tab-'+key).tabIndex = key===tab ? 0 : -1; $(key+'-panel').hidden = key!==tab; }
  if (tab === 'messages') { renderMessages(); void loadMessages(); }
  syncTabIndicator();if(changed)revealPanel($(tab==='overview'?'inspector':'messages-panel'));
}
// The desktop island opens a session with #session=<address>; a group that
// already holds it keeps the custom view, otherwise its directory is shown.
function focusAddressFromHash(){const match=/^#session=(.+)$/.exec(location.hash);if(!match||!state.config)return;const address=decodeURIComponent(match[1]);history.replaceState(null,'',location.pathname+location.search);
  const session=state.sessions.find(s=>addressOf(s)===address);if(!session){toast('找不到这个会话，它可能已经关闭');return;}
  const group=state.mode==='custom'&&state.groups.find(g=>(g.members||[]).some(m=>addressOf(m)===address));if(group){selectProject(group,address);return;}
  if(state.mode!=='directories')setMode('directories');const project=state.directories.find(d=>session.directoryIds?.includes(d.id));if(project)selectProject(project,address);}
window.addEventListener('hashchange',focusAddressFromHash);
function matchesSearch(s, query) { return !query || [name(s),s.id,s.cwd,clientName(s.client)].some(v => String(v||'').toLocaleLowerCase().includes(query)); }
// Beside each session's name: a small ring of how full its context is (the
// last reading before it closed, dimmed, if there is no current one), with
// the session's state as the dot in the middle.
const shownState=s=>connected(s)?activity(s):'disconnected';
// Waits for the user: a question or a permission in the session, or a maintenance that stopped on a problem.
const needsUser=s=>!s.missing&&(['waiting_permission','waiting_input'].includes(shownState(s))||s.cycle?.state==='needs_attention');
// The desktop app can bring the session up where it is answered, as the island does.
const opensIn=s=>window.plexusOpenClient&&!s.missing?clientApp(s):null;
async function openInClient(session){if(await window.plexusOpenClient(addressOf(session))===false)toast('没能打开，请在原来的窗口里处理。');}
// Whatever the tree shows, those who wait for the user stand above it, from every project.
function renderAttention(){
  const target=$('attention'),waiting=state.sessions.filter(needsUser),panel=el('div');target.hidden=!waiting.length;
  if(waiting.length){
    const title=el('h2','attention-title','等你处理');title.append(el('span','count',String(waiting.length)));panel.append(title);
    for(const session of waiting){
      const project=state.directories.find(d=>session.directoryIds?.includes(d.id)),row=button('','session-link attention-row',()=>{if(state.mode!=='directories')setMode('directories');if(project)selectProject(project,addressOf(session));});
      row.dataset.renderKey='attention:'+addressOf(session);row.title=name(session)+'\n'+session.cwd;
      row.append(sessionMark(session),el('span','session-title',name(session)),el('span','session-client',session.cycle?.state==='needs_attention'?'整理中断':activities[activity(session)]));panel.append(row);
    }
  }
  reconcileChildren(target,panel.childNodes);
}
function sessionMark(session){
  const state=shownState(session),view=usageView(session.monitoring),mark=el('span','session-mark '+state);
  const policy=session.policy,fallback={softPercent:50,hardPercent:80,...state.config?.policyDefaults?.[session.client]};
  const ring=createContextRing(document,'上下文占用',{core:true});
  updateContextRing(ring,view.percent,{soft:policy?.softPercent??fallback.softPercent,hard:policy?.hardPercent??fallback.hardPercent});
  if(view.stale)ring.classList.add('stale');
  ring.setAttribute('aria-label',(view.percent===null?'上下文占用未知':'上下文占用 '+view.percent.toFixed(0)+'%'+(view.stale?'（断开前）':''))+' · '+(activities[state]||'未连接'));
  mark.append(ring);return mark;
}
function renderNavigation() {
  if (state.reordering) return; // a lifted row is being dragged; redraw when it lands
  renderAttention();
  const target = $('directory-tree'), scroll = target.scrollTop, tree = el('div'), query = $('session-search').value.trim().toLocaleLowerCase();
  $('mode-directories').setAttribute('aria-pressed',String(state.mode==='directories')); $('mode-custom').setAttribute('aria-pressed',String(state.mode==='custom'));
  $('navigation-label').textContent = state.mode==='custom' ? '分组' : '项目目录';
  $('add-project').setAttribute('aria-label',state.mode==='custom'?'新建分组':'添加目录'); $('add-project').title=state.mode==='custom'?'新建分组':'添加目录';
  $('connected-only').setAttribute('aria-pressed',String(state.connectedOnly));
  let rendered = 0;
  for (const project of projects()) {
    const key=state.mode+':'+project.id, title=projectName(project), all=projectMembers(project,state.sessions,state.mode);
    const projectMatch = query && (title+' '+(project.path||'')).toLocaleLowerCase().includes(query);
    const shown=all.filter(s=>(!state.connectedOnly||connected(s))&&(projectMatch||matchesSearch(s,query)));
    if (query && !projectMatch && !shown.length) continue;
    rendered++;
    const section=el('section','project-node'), head=el('div','project-heading'), active=project.id===state.picks[state.mode];section.dataset.renderKey=key;
    head.classList.toggle('active',active&&!state.selectedAddress);
    const expanded=Boolean(query)||state.expanded.has(key);
    const toggle=button('','project-toggle',()=>{ if(state.expanded.has(key))state.expanded.delete(key);else state.expanded.add(key);remember();renderNavigation(); });
    toggle.append(icon('right'));toggle.setAttribute('aria-expanded',String(expanded));toggle.setAttribute('aria-label','展开项目 '+title);
    const projectButton=button('','project-select',()=>selectProject(project)); projectButton.setAttribute('aria-label','查看项目 '+title);projectButton.title=project.path||title;
    projectButton.append(projectIcon(state.mode==='custom',expanded),el('span','project-name',title),el('span','count',String(shown.length)));
    const edit=button('','icon-button',()=>state.mode==='custom'?openGroup(project):openDirectory(project));edit.append(icon('more'));edit.setAttribute('aria-label','项目设置 '+title);edit.title='项目设置';
    head.append(toggle,projectButton,edit);section.append(head);
    const list=el('div','project-sessions');list.hidden=!expanded;list.inert=!expanded;list.setAttribute('aria-hidden',String(!expanded));
    for(const session of shown) {
      const row=button('','session-link',()=>selectProject(project,addressOf(session)));row.dataset.address=addressOf(session);
      row.setAttribute('aria-current',String(active&&state.selectedAddress===addressOf(session)));row.setAttribute('aria-label',name(session)+' · '+clientName(session.client));
      row.title=name(session)+'\n'+session.cwd+'\n'+(activities[activity(session)]||'待确认');
      row.append(sessionMark(session),el('span','session-title',name(session)),el('span','session-client',clientName(session.client)));
      if(state.mode!=='custom'){list.append(row);continue;}
      // In a custom group a member can be removed here, and moved by a long press.
      row.title+='\n长按拖动可调整顺序';
      const item=el('div','session-item');item.dataset.address=addressOf(session);
      const remove=button('','remove-member',()=>removeMember(project,session));remove.setAttribute('aria-label','把 '+name(session)+' 移出 '+title);remove.title='移出分组';
      item.append(row,remove);list.append(item);
    }
    if(!shown.length){
      const text=project.error?'目录暂不可访问':state.discoveryError?'会话发现失败，请刷新':!state.discoveryReady?'正在发现会话…':all.length?'已发现 '+all.length+' 个会话，当前筛选无匹配':state.mode==='custom'?'尚未选择成员':'尚未发现原生会话';
      list.append(el('p','nav-empty',text));
      if(all.length&&(query||state.connectedOnly))list.append(button('显示全部会话','text-button reset-filter',()=>{$('session-search').value='';state.connectedOnly=false;try{localStorage.setItem('plexus-connected-only-v1','false');}catch{}renderNavigation();renderProjectOverview();updateScope();}));
      else if(state.discoveryError||project.error)list.append(button('重新发现','text-button reset-filter',()=>void loadSessions(true)));
      else if(state.discoveryReady&&state.mode==='directories')list.append(button('OpenCode 接入说明','text-button reset-filter',()=>showConnectionHelp('opencode',project.id)));
    }
    section.append(list);tree.append(section);
  }
  if(!rendered)tree.append(el('div','nav-empty',query?'没有匹配的项目或会话':state.mode==='custom'?'点击上方的加号，为几个会话创建协作分组。':'点击上方的加号，添加一个项目目录。'));
  reconcileChildren(target,tree.childNodes);target.scrollTop=scroll;
}
function visible() { return workspaceAddresses({project:currentProject(),sessions:state.sessions,mode:state.mode,selectedAddress:state.selectedAddress,onlyConnected:state.connectedOnly,directories:state.directories,codex:state.codex,online:state.online}); }
function updateScope() {
  const addresses=[...visible()].sort(), signature=JSON.stringify(addresses);
  $('message-scope').textContent=addresses.length?(state.selectedAddress?'当前会话':'当前项目 · '+addresses.length+' 个成员')+'的发送与接收记录':'当前范围没有可显示的会话';
  if(signature!==state.scope){state.scope=signature;state.selectedMessage=null;state.messages=[];state.heldIds=[];state.messageQuery=null;renderMessages();void loadMessages();}
}
function renderWorkspace() {
  ensureSelection(); const project=currentProject(),session=currentSession();
  const contextKey=JSON.stringify([state.mode,project?.id,project&&projectName(project),project?.path,session&&addressOf(session),session?.name,session?.cwd,session?.missing,session?.directoryIds]);
  if(state.workspaceKey===contextKey){if(session)refreshCards();else renderProjectOverview();return;}
  state.workspaceKey=contextKey;state.cards.clear(); $('inspector').replaceChildren();$('workspace-actions').replaceChildren();
  $('project-crumb').textContent=project?projectName(project):'协作空间';$('session-crumb').textContent=session?name(session):'';
  $('workspace-kicker').textContent=session?clientName(session.client):state.mode==='custom'?'分组':'目录项目';$('workspace-badge').hidden=!session;
  $('workspace-title').textContent=session?name(session):project?projectName(project):state.mode==='custom'?'创建你的协作分组':'让会话井然有序';
  $('workspace-title').title=$('workspace-title').textContent;
  $('workspace-subtitle').textContent=session?session.cwd:project?state.mode==='custom'?'跨目录组合会话，专注当前协作。':project.path:'先添加目录，再挑选需要一起工作的会话。';
  $('workspace-subtitle').title=$('workspace-subtitle').textContent;
  $('tab-overview').textContent=session?'会话设置':'项目概览';
  if(!project){
    const empty=el('div','empty welcome');const symbol=el('span','empty-symbol');symbol.append(icon(state.mode==='custom'?'group':'folder'));empty.append(symbol,el('h3','',state.mode==='custom'?'为一个目标，组织几个会话':'从一个项目开始'),el('p','',state.mode==='custom'?'从已发现的会话中自由选择成员，给这次协作一个名字。':'添加工作目录，查看原生会话的连接、上下文和通信。'),button(state.mode==='custom'?'新建分组':'添加目录','button primary',()=>state.mode==='custom'?openGroup():openDirectory()));
    if(state.mode==='custom')empty.append(button('添加会话来源目录','button',()=>openDirectory()));
    $('inspector').append(empty);return;
  }
  if(session){
    $('workspace-actions').append(iconButton('copy','复制地址','button quiet',()=>copy(label(session))),iconButton('plug','会话接口','button quiet',()=>sessionHook.open(session)),iconButton('group','新建分组','button quiet',()=>openGroup(null,session)));
    if(session.missing)$('inspector').append(el('p','offline-note','此成员暂未在目录列表中发现。分组与通信历史仍保留，重新接入后恢复设置。'));
    $('inspector').append(buildCard(session));refreshCards();
  }else{
    $('workspace-actions').append(iconButton('gear',state.mode==='custom'?'编辑分组':'项目设置','button quiet',()=>state.mode==='custom'?openGroup(project):openDirectory(project)));
    if(state.mode==='directories'){
      $('workspace-actions').append(iconButton('group','新建分组','button quiet',()=>openGroup(null,null,projectMembers(project,state.sessions))));
    }
    renderProjectOverview();
  }
}
function renderProjectOverview() {
  const project=currentProject();if(!project||state.selectedAddress)return;
  const list=members(), shown=list.filter(s=>!state.connectedOnly||connected(s)), target=$('inspector'),panel=el('div');
  const heading=el('div','section-heading'),facts=el('p','overview-facts');
  for(const [caption,value,kind]of [['个会话',list.length,''],['已连接',list.filter(connected).length,'connected'],['工作中',list.filter(s=>shownState(s)==='running').length,'running'],['等你处理',list.filter(needsUser).length,'waiting_input']]){if(!value&&kind!=='connected')continue;const fact=el('span','fact');if(kind)fact.append(el('span','dot '+kind));fact.append(el('strong','',String(value)),el('span','',caption));facts.append(fact);}
  heading.append(facts);panel.append(heading);
  const cards=el('div','member-grid');
  for(const session of shown){
    const card=button('','member-card',()=>selectProject(project,addressOf(session))),top=el('span','member-card-title');card.dataset.address=addressOf(session);
    top.append(sessionMark(session),el('strong','',name(session)),el('span','session-client',clientName(session.client)));
    const a=shownState(session),view=usageView(session.monitoring),known=view.percent!==null,figure=el('span','member-usage'+(view.stale?' stale':''));
    figure.append(el('span','',known?view.percent.toFixed(0)+'%':'—'));figure.title=known?view.percent.toFixed(1)+'% 上下文'+(view.stale?'（断开前）':''):openCodeContextState(session)?.label||'上下文待确认';
    card.title=session.cwd;card.append(top,el('span','member-state '+a,session.missing?'暂未发现':a==='disconnected'?'未连接':activities[a]||'待确认'),figure,icon('right'));cards.append(card);
  }
  if(!shown.length)cards.append(el('p','section-note',state.connectedOnly?'没有已连接的成员。可以关闭左侧“已连接”筛选。':'这里还没有成员。编辑分组来选择会话，或添加包含会话的目录。'));
  panel.append(cards);
  if(state.mode==='custom')panel.append(el('p','policy-hint','成员可来自不同目录；同一会话的设置在所有分组中保持一致。'));
  if(project.error)panel.append(el('p','notice error',project.error));
  reconcileChildren(target,panel.childNodes);
}
function defaults(s){return{softPercent:50,hardPercent:80,...state.config.policyDefaults[s.client]};}
function effective(s){return{autoCompress:autoCompressEnabled(s.policy),softPercent:s.policy?.softPercent??defaults(s).softPercent,hardPercent:s.policy?.hardPercent??defaults(s).hardPercent};}
function editor(session){
  const key=addressOf(session);if(state.editors.has(key))return state.editors.get(key);
  const value={draft:effective(session),status:'saved',editing:false,dirty:false,error:null};
  value.saver=new PolicySaver(async(policy,revision)=>(await post('/api/policies',{address:key,policy,expectedRevision:revision})).policy,(status,item)=>{
    if(!value.dirty){value.status=status;value.error=item.error?.message||null;}
    if(item.error?.status===409)value.saver.revision=item.error.policy?.revision||0;
    const current=state.sessions.find(s=>addressOf(s)===key);if(current&&(item.policy||item.error?.policy))current.policy=item.policy||item.error.policy;
    refreshCards();
  });value.saver.revision=session.policy?.revision||0;state.editors.set(key,value);return value;
}
function commit(session){const value=editor(session);value.editing=false;if(!validThresholds(Number(value.draft.softPercent),Number(value.draft.hardPercent))){value.status='error';value.error='“空闲时整理”要小于“优先整理”，都在 0 到 100 之间。';refreshCards();return;}value.draft.softPercent=Number(value.draft.softPercent);value.draft.hardPercent=Number(value.draft.hardPercent);value.dirty=false;void value.saver.save(value.draft);refreshCards();}
function buildCard(session){
  const key=addressOf(session),value=editor(session),card=el('section','session-card');card.dataset.address=key;
  const summary=el('div','session-summary');
  const usage=el('div','usage-summary'),amount=el('strong','usage-number','—'),info=el('div','usage-info'),tokens=el('span'),model=el('span');info.append(tokens,model);const ring=createContextRing(),figures=el('div','usage-figures');figures.append(amount,el('span','','上下文'));usage.append(ring,figures);
  const meter=el('meter','usage-meter');meter.min=0;meter.max=100;meter.setAttribute('aria-label','上下文占用');
  const freshness=el('div','freshness'),identity=el('details','identity session-disclosure');identity.append(el('summary','','会话详情'),el('code','',session.id));summary.append(usage);
  const controls=el('div','compression-controls'),row=el('div','setting-row'),setting=el('div');setting.append(el('strong','','自动管理'),el('p','','保存进度、整理上下文并接续任务'));
  const toggle=button('','switch',()=>{value.draft.autoCompress=!value.draft.autoCompress;commit(session);});toggle.setAttribute('role','switch');toggle.setAttribute('aria-label','启用自动管理');toggle.setAttribute('aria-checked',String(value.draft.autoCompress));row.append(setting,toggle);controls.append(row);
  const thresholdSettings=el('details','threshold-settings'),thresholdHeading=el('summary'),thresholdSummary=el('span','threshold-summary');
  thresholdHeading.append(el('strong','','整理阈值'),thresholdSummary);thresholdSettings.append(thresholdHeading);controls.append(thresholdSettings);
  const fields={};
  for(const[field,caption,description]of[['softPercent','空闲时整理','达到后，等当前工作结束再整理'],['hardPercent','优先整理','达到后，暂停工作并先保存进度']]){
    const block=el('div','threshold'),top=el('div','threshold-top'),title=el('span','',caption);title.append(el('small','',description));
    const number=el('label','threshold-value'),input=el('input');input.type='number';input.min='.01';input.max='99.99';input.step='.01';input.value=value.draft[field];input.setAttribute('aria-label',caption+'数值');
    const range=el('input','threshold-range');range.type='range';range.min='.01';range.max='99.99';range.step='.01';range.value=value.draft[field];paintRange(range);attachSliderMotion(range);range.setAttribute('aria-label',caption+'滑动条');
    const edit=next=>{value.draft[field]=next;value.editing=true;value.dirty=true;value.status='editing';value.error=null;};
    input.addEventListener('focus',()=>value.editing=true);input.addEventListener('input',()=>{edit(input.value===''?NaN:Number(input.value));if(Number.isFinite(value.draft[field])){range.value=value.draft[field];paintRange(range);}saveStatus.textContent='编辑中';});
    const finish=()=>{if(value.dirty)commit(session);else value.editing=false;};input.addEventListener('blur',finish);input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();finish();input.blur();}});
    range.addEventListener('input',()=>{const other=Number(value.draft[field==='softPercent'?'hardPercent':'softPercent']);let n=Number(range.value);if(Number.isFinite(other))n=field==='softPercent'?Math.min(n,other-.01):Math.max(n,other+.01);n=Math.max(.01,Math.min(99.99,Math.round(n*100)/100));edit(n);input.value=n;range.value=n;paintRange(range);saveStatus.textContent='松手后保存';});range.addEventListener('change',()=>commit(session));
    number.append(input,el('span','','%'));top.append(title,number);block.append(top,range);thresholdSettings.append(block);fields[field]={input,range};
  }
  const saveStatus=el('span','save-status'),validation=el('p','policy-error'),retry=button('重新保存','text-button',()=>commit(session));saveStatus.setAttribute('role','status');validation.setAttribute('role','alert');retry.hidden=true;validation.hidden=true;
  thresholdSettings.append(el('p','policy-hint','修改后自动保存。调低阈值可能立即开始整理。'));
  thresholdHeading.append(saveStatus);controls.append(validation,retry,el('p','policy-hint','额度不足时自动检测，确认可继续后恢复原任务。关闭自动管理即可停止自动继续。'));
  let contextTitle,contextHint;
  if(session.client==='opencode'){contextTitle=el('h3');contextHint=el('p','policy-hint');contextHint.setAttribute('role','status');controls.append(contextTitle,contextHint);}
  // Grok Build and Antigravity manage their own context; Plexus only shows how full it is.
  const ownContext={grok:'Grok Build 用自带的自动总结管理上下文，Plexus 只显示用量，不接管维护。发给它的消息在它一轮结束时，或你下次给它发消息时送达。',antigravity:'Antigravity 自己管理上下文，Plexus 只显示用量，不接管维护。发给它的消息会立即送达：空闲时唤醒它，工作中则在当前步骤完成后读取。'}[session.client];
  if(ownContext){const note=el('div','setting-row'),copy=el('div');copy.append(el('strong','','上下文维护'),el('p','',ownContext));note.append(copy);controls.replaceChildren(note);}
  if(session.missing)for(const control of controls.querySelectorAll('input,button'))control.disabled=true;
  const extra=el('div','session-extra'),actions=el('div','session-actions'),cycle=el('div','cycle-controls');extra.setAttribute('aria-label','当前会话状态');
  // Maintenance on request, whatever the thresholds; Grok Build keeps its own.
  const start=button('立即整理上下文','button primary',async e=>{const target=e.currentTarget,s=members().find(m=>addressOf(m)===key)||session;
    if(s.monitoring?.runtime?.activity==='running'&&!await confirmRemoval('现在整理上下文？','这个会话正在工作。会先暂停当前任务、让它保存进度，整理完再接着做。','暂停并整理'))return;
    target.disabled=true;target.dataset.busy='1';try{await post('/api/cycles/start',{address:key});await loadMonitoring();toast('已开始整理上下文');}catch(error){toast(error.message);}finally{delete target.dataset.busy;refreshCards();}});
  start.hidden=!['claude','codex','opencode'].includes(session.client);
  const app=opensIn(session),open=app?button('在 '+app.name+' 中打开','button quiet',()=>openInClient(session)):null;
  actions.append(start);if(open)actions.append(open);
  actions.append(button('查看连接','button quiet',()=>showConnectionHelp(session.client,state.directories.find(d=>d.id===session.directoryIds?.[0])?.id)),button('更新状态','button quiet',async e=>{const target=e.currentTarget;target.disabled=true;try{await refreshMaintenanceView();await post('/api/runtime',{address:key,native:true});await loadMonitoring();}catch(error){toast(error.message);}finally{target.disabled=false;}}));
  if(session.missing)actions.lastChild.disabled=true;
  extra.append(cycle,actions);const hero=el('div','session-hero'),foot=el('div','session-foot');foot.append(info,freshness,identity);hero.append(summary,extra,foot);card.append(hero,controls);state.cards.set(key,{badge:$('workspace-badge'),amount,tokens,model,meter,ring,freshness,toggle,fields,saveStatus,validation,retry,cycle,thresholdSettings,thresholdSummary,contextTitle,contextHint,start,open,signature:null});return card;
}
function refreshCards(){
  for(const [key,card]of state.cards){const session=members().find(s=>addressOf(s)===key);if(!session)continue;const value=editor(session),view=usageView(session.monitoring),u=view.usage,r=session.monitoring?.runtime,a=activity(session),p=view.percent;
    setText(card.badge,activities[a]||'待确认');card.badge.className='activity-badge '+a;if(p===null){cancelAnimationFrame(card.amount.countFrame);card.amount.countFrame=0;setText(card.amount,'—');}else if(!retarget(card.amount,p))setText(card.amount,p.toFixed(1)+'%');card.amount.className='usage-number '+(view.stale?'stale':p>=value.draft.hardPercent?'high':p>=value.draft.softPercent?'warm':'');
    const contextState=openCodeContextState(session);if(contextState){setText(card.contextTitle,contextState.label);setText(card.contextHint,contextState.detail);}
    if(session.client==='opencode'){
      card.toggle.disabled=Boolean(session.missing)||r?.capabilities?.automaticMaintenance!==true&&!value.draft.autoCompress;
      card.toggle.title=card.toggle.disabled?'等待已接入维护能力的原生插件':'';
    }
    setText(card.tokens,Number.isFinite(u?.usedTokens)?u.usedTokens.toLocaleString()+' / '+(u.contextWindowTokens>0?u.contextWindowTokens.toLocaleString():'容量未知')+' tokens':contextState?.label||'等待有效上下文统计');setText(card.model,r?.model||u?.model||'模型待确认');
    updateContextRing(card.ring,p,{soft:Number(value.draft.softPercent),hard:Number(value.draft.hardPercent)});card.ring.classList.toggle('stale',view.stale);
    // The first reading fills the ring from empty and counts the figure up.
    if(p!==null&&!card.filled){card.filled=true;requestAnimationFrame(()=>{fillContextRing(card.ring,{delay:60});countTo(card.amount,p,{delay:60,duration:560,format:n=>n.toFixed(1)+'%'});});}card.meter.hidden=p===null;card.meter.value=p===null?0:Math.min(100,p);card.meter.low=value.draft.softPercent;card.meter.high=value.draft.hardPercent;card.meter.optimum=0;
    setText(card.freshness,(view.stale?'断开前的统计 · ':r?.connected?(u?'最近统计 · ':'状态检查 · '):'离线快照 · ')+timestamp(u?.measuredAt||u?.queriedAt||u?.observedAt||session.monitoring?.observedAt)+(u?.historyChangedAfterMeasurement?' · 上下文已有后续变化':''));card.toggle.setAttribute('aria-checked',String(value.draft.autoCompress));
    for(const[field,control]of Object.entries(card.fields))if(!value.editing&&document.activeElement!==control.input&&document.activeElement!==control.range){control.input.value=Number.isFinite(Number(value.draft[field]))?value.draft[field]:'';control.range.value=value.draft[field];paintRange(control.range);}
    setText(card.saveStatus,({saved:'已保存',saving:'保存中…',editing:'编辑中',error:'保存失败'})[value.status]||'');card.saveStatus.className='save-status '+value.status;card.validation.hidden=!value.error;setText(card.validation,value.error||'');card.retry.hidden=value.status!=='error';
    setText(card.thresholdSummary,'空闲 '+value.draft.softPercent+'% · 优先 '+value.draft.hardPercent+'%');
    if(!card.start.dataset.busy){card.start.disabled=Boolean(session.missing||session.cycle||!r?.connected||['waiting_permission','waiting_input'].includes(r?.activity));card.start.title=session.cycle?'正在维护':!r?.connected?'会话未连接':'';}
    // One main action: answering comes first, and nothing can be compacted before that.
    const waits=['waiting_permission','waiting_input'].includes(a);card.start.hidden=waits||!['claude','codex','opencode'].includes(session.client);
    if(card.open)card.open.className='button '+(waits||card.start.hidden?'primary':'quiet');
    if(value.error&&!validThresholds(Number(value.draft.softPercent),Number(value.draft.hardPercent)))card.thresholdSettings.open=true;
    const q=session.monitoring?.quotaRecovery,c=session.cycle,signature=JSON.stringify([c,session.lastCycle,session.queueCount,session.queueState,session.monitoring?.restartConsent,q,r?.quota,r?.accountQuota,r?.quotaRestart,r?.peerDelivery,r?.pendingPeerMessages,r?.requiresReopen,r?.activity,r?.connected,r?.model,r?.effort,r?.permissionMode,r?.selectionPending,r?.selectionRead,r?.capabilities?.automaticMaintenance,r?.busy,session.policy,session.live,session.entrypoint,session.controlAccess?.directoryEnabled]);if(signature===card.signature)continue;card.signature=signature;const panel=el('div');
    const quota=quotaView(session),peer=peerDeliveryView(session);
    if(r?.requiresReopen&&!quota)panel.append(el('p','cycle-title','接入需要更新'),el('p','cycle-reason',r.detail));
    if(quota) {
      panel.append(el('p','cycle-title',quota.title),el('p','cycle-reason',quota.description));
      if(quota.action)panel.append(el('p','quota-next-action',quota.action));
      if(quota.consentLabel)panel.append(el('p','last-cycle',quota.consentLabel));
      panel.append(el('p','last-cycle quota-current-status',quota.quotaStatus+(quota.quotaQueriedAt?' · '+(quota.quotaFresh?'查询于 ':'上次查询 ')+timestamp(quota.quotaQueriedAt,true):'')));
      if(quota.resetAt)panel.append(el('p','last-cycle','上次报告的额度重置时间 · '+timestamp(quota.resetAt,true)));
      if(quota.nextCheckAt)panel.append(el('p','last-cycle','下次检测 · '+timestamp(quota.nextCheckAt)));
    }
    if(peer&&!quota&&!c){panel.append(el('p','cycle-title',peer.title),el('p','cycle-reason',peer.description),el('p','quota-next-action',peer.action));}
    if(!quota&&!peer&&!c&&!r?.requiresReopen){
      const blocked=autoCompressEnabled(session.policy)&&(r?.capabilities?.automaticMaintenance===false||session.monitoring?.decision?.action==='disabled');
      const attach=claudeAttachHint(session);
      if(attach){panel.append(el('p','cycle-title attach-'+attach.kind,attach.title),el('p','cycle-reason',attach.reason));if(session.queueCount)panel.append(el('p','last-cycle',session.queueCount+' 条消息等待发送。'));}
      else{
      const title=!r?.connected?'等待原会话连接':blocked?'自动管理暂未就绪':activities[a]||'正在核对会话状态';
      const reason=!r?.connected?'打开原会话后可重新读取状态。':a==='waiting_permission'||a==='waiting_input'?(opensIn(session)?'它在等你确认或回答，处理后会继续。':'请在原会话中处理确认，完成后会继续。'):blocked?contextState?.detail||session.monitoring?.decision?.reason||'当前原生状态尚不支持自动管理，请先核对原会话。':a==='unknown'?'正在核对原生状态，确认就绪后再继续自动管理。':autoCompressEnabled(session.policy)?'自动管理已开启，会按当前设置整理上下文并检测额度恢复。':'自动管理未开启，可在下方设置中开启。';
      panel.append(el('p','cycle-title',title),el('p','cycle-reason',reason));
      if(session.queueCount)panel.append(el('p','last-cycle',session.queueCount+' 条消息等待发送。'));
      }
    }
    if(c){const view=maintenanceView(c,r),progress=el('ol','maintenance-progress');progress.setAttribute('aria-label','维护进度');
      view.stages.forEach((title,index)=>{const step=el('li',index<view.index?'complete':index===view.index?'current':'',title);if(index===view.index)step.setAttribute('aria-current','step');progress.append(step);});
      panel.append(el('p','cycle-title',view.title),el('p','cycle-reason',view.description));
      if(view.actionHint)panel.append(el('p','last-cycle',view.actionHint));
      if(session.queueCount)panel.append(el('p','last-cycle',session.queueCount+' 条消息将在维护完成后发送。'));
      const run=(action,title)=>{const control=button(title,action===view.primary?.action?'button primary':'text-button',async e=>{const target=e.currentTarget;
        if(action.startsWith('cancel-')&&!await confirmRemoval('结束这次维护？',action==='cancel-release'?'停止后续整理，并发送等待中的消息。':'停止后续整理。现在等待中的消息先不发送，留在通信记录里由你发送或忽略；之后的新消息照常发送。','结束维护'))return;
        target.disabled=true;try{await post('/api/cycles/action',{id:c.id,action});await loadMonitoring();await loadMessages();toast(action==='restart-current'?'已开始保存最新进度，之后继续整理上下文':'会话状态已检查');}catch(error){toast(error.message);}finally{target.disabled=false;}});control.dataset.renderKey='maintenance:'+c.id+':'+action;if(action===view.primary?.action)control.disabled=view.primary.disabled===true;return control;};
      if(view.primary)panel.append(run(view.primary.action,view.primary.label));
      panel.append(progress);
      const options=el('details','maintenance-options session-disclosure');options.dataset.renderKey='options:'+c.id;options.append(el('summary','','更多操作'));
      options.append(...maintenanceChoices(c,view).map(choice=>run(choice.action,choice.label)));panel.append(options);
      const details=el('details','maintenance-details session-disclosure'),diagnostic=maintenanceDiagnostic(session,c,r);details.dataset.renderKey='diagnostic:'+c.id;details.append(el('summary','','诊断详情'));
      if(c.reason)details.append(el('p','cycle-reason',c.reason));if(c.lastReceiptIssue)details.append(el('p','cycle-reason','最近一次确认：'+c.lastReceiptIssue.reason));
      details.append(button('复制诊断信息','text-button',()=>copy(JSON.stringify(diagnostic,null,2))),el('pre','diagnostic-data',JSON.stringify(diagnostic,null,2)));panel.append(details);
    }else if(session.lastCycle)panel.append(el('p','last-cycle','上次上下文维护 · '+(phases[session.lastCycle.state]||session.lastCycle.state)));
    if(session.queueState?.held){const note=el('p','last-cycle held-note',session.queueState.held+' 条消息被保留，没有发送。可在通信记录里逐条发送或忽略，新消息不受影响。');note.dataset.renderKey='held-note:'+session.queueState.held;panel.append(note,button('全部发送','text-button',async()=>{if(!await confirmRemoval('发送全部保留的消息？',session.queueState.held+' 条消息会按原来的顺序发给这个会话。','全部发送'))return;try{await post('/api/queue/release',{address:key});await loadMonitoring();await loadMessages();}catch(error){toast(error.message);}}),
      button('全部忽略','text-button',async()=>{const count=session.queueState?.held;if(!count||!await confirmIgnore(count))return;try{await post('/api/queue/discard',{address:key,count});toast(count+' 条消息已忽略');}catch(error){toast(error.message);}await loadMonitoring();await loadMessages();}));}
    const headline=panel.querySelector('.cycle-title');if(headline)headline.setAttribute('role','status');
    reconcileChildren(card.cycle,panel.childNodes);
  }
}
function adoptProjects(){for(const mode of ['directories','custom'])for(const p of mode==='custom'?state.groups:state.directories){const key=mode+':'+p.id;if(!state.known.has(key)){state.known.add(key);state.expanded.add(key);}}ensureSelection();}
async function loadGroups(){try{const result=await request('/api/groups');if(JSON.stringify(result.groups)!==JSON.stringify(state.groups))applyGroups(result.groups);}catch(error){toast(error.message);}}
async function loadSessions(force=false){
  if(state.discoveryBusy||state.closed||document.hidden&&force!==true)return;state.discoveryBusy=true;
  try{
    const [dirs,groups]=await Promise.all([request('/api/directories'),request('/api/groups')]);
    // Periodic and announced refreshes reuse the service's recent scan; an explicit refresh scans again.
    const result=await post('/api/sessions',{directoryIds:dirs.directories.map(d=>d.id),...(force===true?{}:{maxAgeMs:15000})});if(state.closed)return;
    const signature=JSON.stringify([dirs.directories,groups.groups,result.sessions.map(s=>[s.client,s.id,s.name,s.cwd,s.directoryIds])]);
    for(const session of result.sessions){const old=state.sessions.find(s=>addressOf(s)===addressOf(session));if(old){session.monitoring=old.monitoring||session.monitoring;if((old.policy?.revision||0)>(session.policy?.revision||0))session.policy=old.policy;}}
    state.directories=dirs.directories;state.groups=groups.groups;state.sessions=result.sessions;state.discoveryReady=true;state.discoveryError=null;
    for(const d of state.directories)d.error=result.directories?.find(r=>r.id===d.id)?.error;
    adoptProjects();if(signature!==state.signature){state.signature=signature;renderNavigation();renderWorkspace();updateScope();}else renderNavigation();
    await loadMonitoring();setError('global-error',[...(state.config?.warnings||[]),...(result.warnings||[])].join(' · '));
  }catch(error){state.discoveryError=error.message;setError('global-error','发现会话失败：'+error.message);renderNavigation();}finally{state.discoveryBusy=false;}
}
let monitoringBusy=false;
const restartConfirmation = setupRestartConfirmation({ post, toast, confirm: confirmRemoval });
const peerSettings = setupPeerSettings({ request, post, toast, getConfig: () => state.config, getSessions: () => state.sessions });
const backgroundSettings = setupBackgroundSettings({ request, post, toast, getConfig: () => state.config });
const messageBoxSettings = setupMessageBoxSettings({ request, post, toast, getConfig: () => state.config });
const sessionHook = setupSessionHook({ post, toast, copy, getConfig: () => state.config });
async function loadMonitoring(){if(state.closed||monitoringBusy||document.hidden)return;monitoringBusy=true;const restartRevision=restartConfirmation.revision();try{const result=await request('/api/monitoring',{signal:AbortSignal.timeout(8000)});if(state.closed)return;setServiceOnline(true);for(const sample of result.sessions){const s=state.sessions.find(s=>addressOf(s)===addressOf(sample.session));if(!s)continue;if((sample.policy?.revision||0)<(s.policy?.revision||0))sample.policy=s.policy;Object.assign(s,{monitoring:sample,policy:sample.policy,cycle:sample.cycle,lastCycle:sample.lastCycle,queueCount:sample.queueCount,queueState:sample.queueState});const value=state.editors.get(addressOf(s));if(value&&!value.editing&&!value.saver.running&&value.status!=='error'){value.draft=effective(s);value.saver.revision=s.policy?.revision||0;}}
    if(result.bootId && result.bootId!==state.config.bootId){const config=await request('/api/config');await refreshMaintenanceView(config.bootId);state.config=config;}
    restartConfirmation.update(result,restartRevision);
    refreshCards();peerSettings.refresh();const navSig=JSON.stringify(state.sessions.map(s=>[addressOf(s),activity(s),connected(s)]));if(navSig!==state.navSig){state.navSig=navSig;renderNavigation();updateScope();}if(!state.selectedAddress)renderProjectOverview();if(state.connectionHelp)renderConnectionHelp();
  }catch{void checkServiceHealth();}finally{monitoringBusy=false;}}
// Today shows the time, other days the date.
function shortTime(value){const at=new Date(value);if(!Number.isFinite(at.getTime()))return '';return new Intl.DateTimeFormat('zh-CN',at.toDateString()===new Date().toDateString()?{hour:'2-digit',minute:'2-digit',hour12:false}:{month:'numeric',day:'numeric'}).format(at);}
function statusBadge(status){return el('span','delivery-badge '+status,deliveryLabels[status]||'待确认');}
function route(message){const row=el('div','message-route');for(const [s,direction]of [[message.from,'从'],[message.to,'到']]){if(direction==='到')row.append(icon('arrow'));const part=el('span','route-part');part.append(el('span','sr-only',direction),el('strong','',name(s)));part.title=label(s);row.append(part);}return row;}
// The list holds previews; an opened message's full record is fetched once.
function fullText(message){
  if(typeof message.text==='string')return message.text;
  const saved=state.messageBodies.get(message.id);if(saved?.message)return saved.message.text??'';
  if(!saved){const entry={status:message.status};state.messageBodies.set(message.id,entry);
    request('/api/messages/one?id='+encodeURIComponent(message.id)).then(result=>{entry.message=result.message;if(state.selectedMessage===message.id)renderMessages();}).catch(()=>{state.messageBodies.delete(message.id);});}
  return null;
}
function renderDetail(message){const target=$('message-detail'),panel=el('div'),scroll=target.dataset.messageId===message?.id?target.scrollTop:0;target.dataset.messageId=message?.id||'';$('messages-panel').classList.toggle('detail-open',Boolean(message));if(!message){const empty=el('div','detail-empty');const symbol=el('span','detail-symbol');symbol.append(icon('message'));empty.append(symbol,el('h3','','选择一条通信'),el('p','','在这里阅读完整消息。'));panel.append(empty);reconcileChildren(target,panel.childNodes);return;}
  panel.append(iconButton('left','返回通信列表','text-button detail-back',()=>{state.selectedMessage=null;renderMessages();revealPanel(document.querySelector('.message-feed'));}));const heading=el('div','detail-heading');heading.append(route(message),statusBadge(message.status));const meta=el('dl','detail-meta');
  for(const[title,value]of[['发送方',label(message.from)],['接收方',label(message.to)],['发送时间',timestamp(message.createdAt,true)],['消息 ID',message.id]]){const row=el('div');row.append(el('dt','',title),el('dd','',value));meta.append(row);}const text=fullText(message),body=el('pre','message-body',text??'正在载入完整内容…');body.dataset.renderKey=message.id;const copyButton=iconButton('copy','复制正文','button quiet',()=>copy(fullText(message)??''));copyButton.disabled=text===null;panel.append(heading,meta,body,copyButton);
  if(message.error)panel.append(el('p','notice error',message.error));if(message.detail)panel.append(el('p','detail-note',message.detail));panel.append(el('p','detail-note',deliveryNote(message.status)));
  if(message.status==='unknown')for(const{action:outcome,label:title}of deliveryChoices('unknown'))panel.append(button(title,'button',async()=>{try{await post('/api/messages/resolve',{id:message.id,outcome});await loadMessages();}catch(error){toast(error.message);}}));
  // A held message waits for the user's own decision, one message at a time.
  if(message.status==='held'){const actions=el('div','detail-actions');actions.append(button('发送这条','button primary',async e=>{const target=e.currentTarget;target.disabled=true;try{await post('/api/queue/release',{address:message.to.address,ids:[message.id]});await loadMessages();await loadMonitoring();toast('已放回队列，按顺序发送');}catch(error){toast(error.message);}finally{target.disabled=false;}}),
    button('忽略这条','text-button',async()=>{if(!await confirmIgnore(1))return;try{await post('/api/queue/discard',{ids:[message.id]});await loadMessages();await loadMonitoring();}catch(error){toast(error.message);}}));panel.append(actions);}
  reconcileChildren(target,panel.childNodes);target.scrollTop=scroll;
}
function confirmIgnore(count){return confirmRemoval(count===1?'忽略这条消息？':'忽略 '+count+' 条保留的消息？','不会再发给接收会话，也不能改回发送。消息仍留在通信记录里，标为“已忽略，未发送”。',count===1?'忽略':'全部忽略');}
// Held messages of the project or session on screen, decided all at once.
function renderHeldBar(){const count=state.heldIds.length;$('held-bar').hidden=!count;if(count)setText($('held-bar-text'),(state.selectedAddress?'当前会话':'当前项目')+'有 '+count+' 条消息被保留，没有发送。');}
async function decideHeld(action){
  const ids=[...state.heldIds],release=action==='release';if(!ids.length)return;
  if(!await (release?confirmRemoval('发送全部保留的消息？',ids.length+' 条消息会按原来的顺序发给各自的接收会话。','全部发送'):confirmIgnore(ids.length)))return;
  try{for(let i=0;i<ids.length;i+=1000)await post('/api/queue/'+action,{ids:ids.slice(i,i+1000)});toast(release?'已放回队列，按顺序发送':ids.length+' 条消息已忽略');}catch(error){toast(error.message);}
  await loadMessages();await loadMonitoring();
}
for(const action of ['release','discard'])$('held-'+action).addEventListener('click',async event=>{const target=event.currentTarget;target.disabled=true;try{await decideHeld(action);}finally{target.disabled=false;}});
function renderMessages(){renderHeldBar();const addresses=visible(),query=$('message-search').value.trim().toLocaleLowerCase(),filter=$('message-status').value;
  const searched=query===state.messageSearch;
  const messages=state.messages.filter(m=>messageMatches(m,addresses)&&(filter==='all'||m.status===filter)&&(searched||!query||[m.text??m.preview??'',label(m.from),label(m.to)].some(t=>t.toLocaleLowerCase().includes(query))));
  const list=el('ul');$('message-count').textContent=messages.length+(state.messagesMore?'+':'');$('message-empty').hidden=messages.length>0;const emptySymbol=el('span','empty-symbol');emptySymbol.append(icon('message'));const narrowed=Boolean(query)||filter!=='all';document.querySelector('.message-layout').classList.toggle('empty-list',!messages.length);$('message-empty').replaceChildren(emptySymbol,el('h3','',narrowed?'没有匹配的通信':'暂无通信记录'),el('p','',!addresses.size?'在左侧选择项目或会话。':narrowed?'换个关键词，或看全部状态。':'会话之间互发消息后，会显示在这里。'));
  if(narrowed&&!messages.length)$('message-empty').append(button('清除筛选','button',()=>{$('message-search').value='';$('message-status').value='all';state.messageLimit=MESSAGE_PAGE;renderMessages();void loadMessages();}));
  for(const message of messages){const li=el('li'),row=button('','message-row',()=>{const changed=state.selectedMessage!==message.id;state.selectedMessage=message.id;renderMessages();if(changed)revealPanel($('message-detail'));});li.dataset.renderKey=message.id;row.setAttribute('aria-pressed',String(state.selectedMessage===message.id));row.setAttribute('aria-label',name(message.from)+' → '+name(message.to));const top=el('div','message-row-top');top.append(route(message),el('time','',shortTime(message.createdAt)));row.append(top,el('p','message-preview',message.text??message.preview??''));if(message.status!=='submitted')row.append(statusBadge(message.status));li.append(row);list.append(li);}
  // Older messages come on request, a page at a time.
  if(state.messagesMore&&messages.length){const li=el('li','message-more');li.dataset.renderKey='more';li.append(button('显示更早的通信','text-button',()=>{state.messageLimit+=MESSAGE_PAGE;state.messageQuery=null;void loadMessages();}));list.append(li);}
  reconcileChildren($('message-list'),list.childNodes);
  // Side by side, the newest one is open already; on a narrow page opening hides the list, so that waits for a click.
  if(!messages.some(m=>m.id===state.selectedMessage))state.selectedMessage=state.tab==='messages'&&matchMedia('(min-width:761px)').matches?messages[0]?.id??null:null;
  for(const row of $('message-list').querySelectorAll('.message-row'))row.setAttribute('aria-pressed',String(row.parentElement.dataset.renderKey===state.selectedMessage));
  renderDetail(messages.find(m=>m.id===state.selectedMessage));
}
async function loadMessages(){const id=++state.messageRequest,addresses=[...visible()];if(!addresses.length){state.messages=[];state.heldIds=[];state.messagesMore=false;state.messageQuery=null;renderMessages();return;}
  // Repeat the last revision for the same query; the service then answers "unchanged" without the list.
  const search=$('message-search').value.trim().toLocaleLowerCase(),status=$('message-status').value;
  const query=JSON.stringify([addresses,search,status,state.messageLimit]),params={addresses:JSON.stringify(addresses),limit:String(state.messageLimit),brief:'1',...(search?{q:search}:{}),...(status!=='all'?{status}:{})};if(query===state.messageQuery&&state.messageRevision)params.revision=state.messageRevision;
  try{const result=await request('/api/messages?'+new URLSearchParams(params));if(id!==state.messageRequest||state.closed)return;state.messageRevision=result.revision;if(!result.unchanged){state.messageQuery=query;state.messages=result.messages;state.heldIds=result.held||[];state.messagesMore=result.more===true;state.messageSearch=search;
    // A message whose record changed is fetched again when it is opened.
    for(const m of result.messages)if(state.messageBodies.get(m.id)?.status!==m.status)state.messageBodies.delete(m.id);renderMessages();}setError('message-error');}catch(error){if(id===state.messageRequest)setError('message-error',error.message);}}
function showConnectionHelp(client,directoryId){state.connectionHelp={client,directoryId};renderConnectionHelp();$('connection-dialog').showModal();}
function renderConnectionHelp(){const c=state.connectionHelp;if(!c)return;const directory=state.directories.find(d=>d.id===c.directoryId),status=directoryConnection({client:c.client,directory,sessions:state.sessions,codex:state.codex,online:state.online}),guide=connectionGuidance({client:c.client,directory,status,installationDirectory:state.config.installationDirectory});
  $('connection-help-title').textContent=guide.title;$('connection-help-scope').textContent=guide.scope;$('connection-help-summary').textContent=guide.summary;$('connection-help-steps').replaceChildren();
  for(const step of guide.steps){const li=el('li'),content=el('div','connection-step');content.append(el('h3','',step.title),el('p','',step.text));li.append(content);$('connection-help-steps').append(li);}$('connection-help-note').textContent=guide.note||'';
  $('connection-help-steps').hidden=!guide.steps.length;$('connection-help-note').hidden=!guide.note;
  $('connection-primary').textContent=guide.primary.label;$('connection-primary').dataset.action=guide.primary.action;
  $('connection-recheck').hidden=guide.primary.action==='recheck';
  $('connection-diagnostic').onclick=()=>copy(JSON.stringify({client:c.client,serviceOnline:state.online,status:status.reason,connected:status.connected,total:status.total,version:state.config.version},null,2));
}
function renderCodex(status){state.codex=status;const display=directoryConnection({client:'codex',codex:status,online:state.online});$('codex-connection').textContent='Codex '+display.label;$('codex-connection').className='bridge-status '+display.tone;renderNavigation();updateScope();if(state.connectionHelp)renderConnectionHelp();}
async function loadCodex(force=false){try{const codex=await request('/api/codex'+(force?'?refresh=1':''),{signal:AbortSignal.timeout(12000)});if(state.closed)return;setServiceOnline(true);renderCodex(codex);}catch{void checkServiceHealth();}}
let eventStreamOnline=false,healthBusy=false,serviceSuccessRevision=0;
function setServiceOnline(online){
  if(state.closed)return;
  if(online)serviceSuccessRevision++;
  const changed=state.online!==online;state.online=online;
  $('connection-dot').className='dot '+(online?'connected':'disconnected');
  $('connection-label').textContent=online?(eventStreamOnline?'本地服务在线':'服务在线 · 实时通知重连中'):'本地服务暂不可达';
  if(changed)renderCodex(state.codex);
}
async function checkServiceHealth(){
  if(healthBusy||state.closed)return;healthBusy=true;const revision=serviceSuccessRevision;
  try{const codex=await request('/api/codex',{signal:AbortSignal.timeout(5000)});if(state.closed)return;setServiceOnline(true);renderCodex(codex);}
  catch{if(revision===serviceSuccessRevision)setServiceOnline(false);}
  finally{healthBusy=false;}
}
function openDirectory(directory){state.directoryDraft=directory?{...directory}:null;$('directory-title').textContent=directory?'项目设置':'添加目录';$('directory').value=directory?.path||'';$('directory').readOnly=Boolean(directory);$('directory-label').value=directory?.label===directory?.path?'':directory?.label||'';$('recursive').setAttribute('aria-checked',String(directory?.recursive===true));$('directory-control').setAttribute('aria-checked',String(directory?directory.claudeControlEnabled===true:true));$('directory-control-row').hidden=false;$('remove-directory').hidden=!directory;setError('directory-error');$('directory-dialog').showModal();}
function openGroup(group,session,initial=[]){state.groupDraft={id:group?.id,revision:group?.revision||0,members:new Map((group?.members||initial).map(s=>[addressOf(s),s]))};if(session)state.groupDraft.members.set(addressOf(session),session);$('group-title').textContent=group?'编辑分组':'新建分组';$('group-name').value=group?.name||'';$('member-search').value='';$('delete-group').hidden=!group;setError('group-error');renderMemberPicker();$('group-dialog').showModal();}
function renderMemberPicker(){const draft=state.groupDraft;if(!draft)return;const available=new Map(state.sessions.map(s=>[addressOf(s),s]));for(const[address,s]of draft.members)if(!available.has(address))available.set(address,s);const query=$('member-search').value.trim().toLocaleLowerCase(),focused=document.activeElement?.closest('.member-choice')?.dataset.address,scroll=$('member-list').scrollTop;$('member-list').replaceChildren();let count=0;
  for(const[address,s]of available){if(!matchesSearch(s,query))continue;count++;const picked=draft.members.has(address),choice=button('','member-choice',()=>{if(draft.members.has(address))draft.members.delete(address);else draft.members.set(address,s);renderMemberPicker();});choice.setAttribute('aria-pressed',String(picked));choice.setAttribute('aria-label','选择 '+name(s)+' · '+clientName(s.client));choice.dataset.address=address;const info=el('span','member-choice-info'),title=el('span');title.append(el('strong','',name(s)),el('span','session-client',clientName(s.client)));info.append(title,el('small','',s.cwd||s.id));const mark=el('span','selection-mark');mark.append(icon(picked?'check':'plus'));choice.append(info,mark);$('member-list').append(choice);}
  if(!count)$('member-list').append(el('p','nav-empty',state.sessions.length?'没有匹配的会话':'请先在目录模式添加会话来源目录。'));$('member-count').textContent='已选 '+draft.members.size;
  $('member-list').scrollTop=scroll;if(focused)[...$('member-list').children].find(node=>node.dataset.address===focused)?.focus({preventScroll:true});
}
function confirmRemoval(title,description,actionLabel='确认移除'){return new Promise(resolve=>{const dialog=$('confirm-dialog');$('confirm-title').textContent=title;$('confirm-description').textContent=description;$('confirm-form').querySelector('[type=submit]').textContent=actionLabel;dialog.returnValue='';const close=()=>{dialog.removeEventListener('close',close);resolve(dialog.returnValue==='confirmed');};dialog.addEventListener('close',close);dialog.showModal();});}
$('confirm-form').addEventListener('submit',e=>{e.preventDefault();$('confirm-dialog').close('confirmed');});
for(const node of document.querySelectorAll('[data-close]'))node.addEventListener('click',()=>$(node.dataset.close).close());
for(const id of ['recursive','directory-control'])$(id).addEventListener('click',()=>$(id).setAttribute('aria-checked',String($(id).getAttribute('aria-checked')!=='true')));
$('directory-form').addEventListener('submit',async e=>{e.preventDefault();const save=$('save-directory');save.disabled=true;setError('directory-error');try{const result=await post('/api/directories',{path:$('directory').value.trim(),label:$('directory-label').value.trim(),recursive:$('recursive').getAttribute('aria-checked')==='true'});state.directories=result.directories;
  const saved=result.directories.find(d=>d.id===result.directory.id);if(saved&&($('directory-control').getAttribute('aria-checked')==='true')!==saved.claudeControlEnabled)await post('/api/directories/claude-control',{id:result.directory.id,enabled:$('directory-control').getAttribute('aria-checked')==='true'});
  $('directory-dialog').close();if(state.mode==='directories')state.picks.directories=result.directory.id;await loadSessions(true);toast('项目已保存');}catch(error){setError('directory-error',error.message);}finally{save.disabled=false;}});
$('remove-directory').addEventListener('click',async()=>{const d=state.directoryDraft;if(!d||!await confirmRemoval('移除这个目录？','会话、通信历史和分组成员会保留。'))return;try{await post('/api/directories/remove',{id:d.id});$('directory-dialog').close();await loadSessions(true);}catch(error){setError('directory-error',error.message);}});
$('group-form').addEventListener('submit',async e=>{e.preventDefault();const draft=state.groupDraft;if(!draft)return;$('save-group').disabled=true;setError('group-error');try{const result=await post('/api/groups',{id:draft.id,name:$('group-name').value.trim(),members:[...draft.members.keys()],expectedRevision:draft.revision});state.groups=result.groups;$('group-dialog').close();state.mode='custom';state.picks.custom=result.group.id;state.selectedAddress=null;adoptProjects();remember();renderNavigation();renderWorkspace();updateScope();toast('分组已保存');}catch(error){setError('group-error',error.message);}finally{$('save-group').disabled=false;}});
$('delete-group').addEventListener('click',async()=>{const draft=state.groupDraft;if(!draft?.id||!await confirmRemoval('删除这个分组？','仅移除分组，会话、设置和通信历史会保留。'))return;try{const result=await post('/api/groups/remove',{id:draft.id,expectedRevision:draft.revision});state.groups=result.groups;$('group-dialog').close();ensureSelection();remember();renderNavigation();renderWorkspace();updateScope();}catch(error){setError('group-error',error.message);}});
$('member-search').addEventListener('input',renderMemberPicker);
attachGlassSegmented(document.querySelector('.mode-switch'));// ——— Custom groups: remove a member, long-press to reorder ———
function applyGroups(groups){state.groups=groups;adoptProjects();renderNavigation();if(state.mode==='custom'){renderWorkspace();updateScope();}}
async function removeMember(group,session){
  const address=addressOf(session),members=(group.members||[]).map(addressOf).filter(a=>a!==address);
  try{const result=await post('/api/groups',{id:group.id,name:group.name,members,expectedRevision:group.revision});applyGroups(result.groups);toast('已把“'+name(session)+'”移出“'+group.name+'”');}
  catch(error){toast(error.message);void loadGroups();}
}
// Only the full, unfiltered list can be reordered; a filtered one has gaps.
enableReorder($('directory-tree'),{
  pick(target){
    if(state.mode!=='custom'||$('session-search').value.trim()||state.connectedOnly||target.closest('.remove-member,.project-toggle'))return null;
    const member=target.closest('.session-item');
    if(member){const list=[...member.parentElement.querySelectorAll(':scope > .session-item')];return list.length>1?{item:member,list,kind:'member'}:null;}
    const heading=target.closest('.project-heading');
    if(heading){const list=[...$('directory-tree').querySelectorAll(':scope > .project-node')];return list.length>1?{item:heading.closest('.project-node'),list,kind:'group'}:null;}
    return null;
  },
  keyOf:(node,kind)=>kind==='member'?node.dataset.address:node.dataset.renderKey.slice('custom:'.length),
  async onDrop(keys,kind,item){
    try{
      if(kind==='group'){applyGroups((await post('/api/groups/order',{ids:keys})).groups);return;}
      const group=state.groups.find(g=>'custom:'+g.id===item.closest('.project-node')?.dataset.renderKey);if(!group)return;
      const rest=(group.members||[]).map(addressOf).filter(a=>!keys.includes(a));
      applyGroups((await post('/api/groups',{id:group.id,name:group.name,members:[...keys,...rest],expectedRevision:group.revision})).groups);
    }catch(error){toast(error.message);void loadGroups();}
  },
  onStart:()=>{state.reordering=true;},
  onEnd:()=>{state.reordering=false;renderNavigation();},
});
$('mode-directories').addEventListener('click',()=>setMode('directories'));$('mode-custom').addEventListener('click',()=>setMode('custom'));
$('add-project').addEventListener('click',()=>state.mode==='custom'?openGroup():openDirectory());$('project-crumb').addEventListener('click',()=>{const p=currentProject();if(p)selectProject(p);});
for(const tab of ['overview','messages'])$('tab-'+tab).addEventListener('click',()=>setTab(tab));
document.querySelector('.workspace-tabs').addEventListener('keydown',e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key)){e.preventDefault();const tab=e.key==='Home'?'overview':e.key==='End'?'messages':state.tab==='overview'?'messages':'overview';setTab(tab);$('tab-'+tab).focus();}});
$('session-search').addEventListener('input',renderNavigation);$('refresh-all').addEventListener('click',async e=>{const target=e.currentTarget;target.disabled=true;try{await refreshMaintenanceView();await loadCodex(true);await loadSessions(true);}catch(error){toast(error.message);}finally{target.disabled=false;}});
$('collapse-all').addEventListener('click',()=>{for(const p of projects())state.expanded.delete(state.mode+':'+p.id);$('session-search').value='';remember();renderNavigation();});
$('connected-only').addEventListener('click',()=>{state.connectedOnly=!state.connectedOnly;try{localStorage.setItem('plexus-connected-only-v1',String(state.connectedOnly));}catch{}renderNavigation();if(!state.selectedAddress)renderProjectOverview();updateScope();});
let messageSearchTimer=null;
$('message-search').addEventListener('input',()=>{renderMessages();clearTimeout(messageSearchTimer);messageSearchTimer=setTimeout(()=>{state.messageLimit=MESSAGE_PAGE;void loadMessages();},250);});
$('message-status').addEventListener('change',()=>{state.messageLimit=MESSAGE_PAGE;renderMessages();void loadMessages();});
$('codex-connection').addEventListener('click',()=>showConnectionHelp('codex'));$('connection-dialog').addEventListener('close',()=>state.connectionHelp=null);
$('connection-recheck').addEventListener('click',async e=>{const target=e.currentTarget;target.disabled=true;try{await loadCodex(true);await loadSessions(true);renderConnectionHelp();}finally{target.disabled=false;}});
$('connection-primary').addEventListener('click',async e=>{const target=e.currentTarget,action=target.dataset.action;
  if(action==='done'){$('connection-dialog').close();return;}
  if(action==='settings'){const directory=state.directories.find(d=>d.id===state.connectionHelp?.directoryId);$('connection-dialog').close();openDirectory(directory);return;}
  target.disabled=true;try{await loadCodex(true);await loadSessions(true);renderConnectionHelp();}finally{target.disabled=false;}
});
$('sidebar-toggle').addEventListener('click',()=>{if(matchMedia('(max-width:760px)').matches)setMobileNavigation(!$('sidebar').classList.contains('mobile-open'));else document.body.classList.toggle('sidebar-hidden');updateNavigationButton();});
$('sidebar-close').addEventListener('click',()=>closeMobileNavigation());$('sidebar-scrim').addEventListener('click',()=>closeMobileNavigation());
window.addEventListener('resize',()=>setMobileNavigation(matchMedia('(max-width:760px)').matches&&$('sidebar').classList.contains('mobile-open'),{animate:false}));
document.addEventListener('keydown',e=>{
  if(document.querySelector('dialog[open]')||!$('sidebar').classList.contains('mobile-open'))return;
  if(e.key==='Escape'){e.preventDefault();closeMobileNavigation();return;}
  if(e.key==='Tab'){
    const items=[...$('sidebar').querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),[tabindex]')].filter(n=>n.tabIndex>=0&&n.getClientRects().length&&!n.closest('[hidden]'));
    const first=items[0],last=items.at(-1),outside=!$('sidebar').contains(document.activeElement);
    if(!items.length){e.preventDefault();return;}
    if(e.shiftKey&&(outside||document.activeElement===first)){e.preventDefault();last.focus();}
    else if(!e.shiftKey&&(outside||document.activeElement===last)){e.preventDefault();first.focus();}
  }
});
let discoverTimer,monitorTimer,messageTimer,eventMonitorTimer,eventMessageTimer,eventSessionsTimer;
function connectEvents(){state.events=new EventSource('/api/events');state.events.addEventListener('shutdown',()=>{if(settingsPane==='power')void powerPane?.load();});state.events.addEventListener('remote',()=>{if(settingsPane==='remote')void remotePane?.refresh();});state.events.addEventListener('open',()=>{eventStreamOnline=true;setServiceOnline(true);void loadCodex();void loadMonitoring();void loadGroups();});state.events.addEventListener('error',()=>{eventStreamOnline=false;setServiceOnline(state.online);void checkServiceHealth();});state.events.addEventListener('groups',()=>void loadGroups());state.events.addEventListener('management',()=>{if(!eventMonitorTimer)eventMonitorTimer=setTimeout(()=>{eventMonitorTimer=null;void loadMonitoring();},200);});state.events.addEventListener('message',()=>{clearTimeout(eventMessageTimer);eventMessageTimer=setTimeout(loadMessages,200);});state.events.addEventListener('sessions',()=>{clearTimeout(eventSessionsTimer);eventSessionsTimer=setTimeout(()=>void loadSessions(),300);});}
window.addEventListener('pagehide',()=>{state.closed=true;state.events?.close();for(const t of [discoverTimer,monitorTimer,messageTimer,eventMonitorTimer,eventMessageTimer,eventSessionsTimer])clearTimeout(t);});
// Nothing is read while the page is not on screen; it catches up when it is back.
document.addEventListener('visibilitychange',()=>{if(document.hidden||!state.config)return;void loadMonitoring();void loadSessions();if(state.tab==='messages')void loadMessages();});
// The desktop app lets a page that was left in the tray go, unless something here is not saved yet.
window.plexusUnsaved=()=>Boolean(document.querySelector('dialog[open]'))||promptEditor.unsaved()||[...state.editors.values()].some(e=>e.dirty||e.saver.running||e.status==='error');
try{
  // Page preferences saved before the rename to Plexus move to the new keys once.
  try{for(const name of ['workspace-v2','connected-only-v1','pending-session-operation-v1']){const old=localStorage.getItem('cooperation-'+name);if(old!==null&&localStorage.getItem('plexus-'+name)===null)localStorage.setItem('plexus-'+name,old);localStorage.removeItem('cooperation-'+name);}}catch{}
  try{const saved=JSON.parse(localStorage.getItem('plexus-workspace-v2'));if(saved){state.mode=saved.mode==='custom'?'custom':'directories';state.picks=saved.picks||state.picks;state.selectedAddress=saved.address||null;state.expanded=new Set(saved.expanded||[]);state.known=new Set(saved.known||[]);}state.connectedOnly=localStorage.getItem('plexus-connected-only-v1')==='true';}catch{}
  state.config=await request('/api/config');$('version').textContent='v'+state.config.version;state.directories=state.config.directories||[];state.codex=state.config.codex;await loadSessions(true);renderCodex(state.codex);focusAddressFromHash();connectEvents();setMobileNavigation(false,{animate:false});
  discoverTimer=setInterval(loadSessions,15000);monitorTimer=setInterval(loadMonitoring,5000);messageTimer=setInterval(loadMessages,10000);
}catch(error){setError('global-error','无法连接本地管理服务：'+error.message);$('connection-label').textContent='服务未连接';}

const promptEditor = setupPromptEditor({ request, post, toast });

// ——— Settings: one sheet, a tree of pages on the left, like System Settings ———
// The island page exists only in the desktop app, which provides its bridge.
const PANE_TITLES = { general: '通用', island: '灵动岛', prompts: '提示词', peer: '通信', remote: '远程控制', connection: '连接', updates: '软件更新', programs: '程序', power: '关机' };
const islandBridge = window.plexusIslandSettings || null, updatesBridge = window.plexusUpdates || null;
const startupBridge = window.plexusStartup || null;
let islandPane = null, updatesPane = null, remotePane = null, powerPane = null, programsPane = null, settingsPane = null, lastPane = 'general';
for (const node of document.querySelectorAll('#settings-tree [data-desktop-only]')) node.hidden = !islandBridge;
for (const node of document.querySelectorAll('#settings-tree [data-updates-only]')) node.hidden = !updatesBridge;
function renderAbout() { $('about-root').textContent = state.config?.installationDirectory ? 'Plexus 目录：' + state.config.installationDirectory : ''; }
// The rows below a page in the tree unfold with it and fold away again; each
// branch stays as the user left it, so nothing moves under the pointer.
function unfold(pane, open) {
  const item = document.querySelector(`#settings-tree > li[data-pane="${pane}"]`), row = item?.querySelector('.settings-item[aria-expanded]'); if (!row) return;
  item.classList.toggle('open', open); row.setAttribute('aria-expanded', String(open));
}
// A page comes in with a short fade. One that reads something first may take a
// moment for it, so that it does not change right after it has appeared.
function enterPane(node, ready, fresh) {
  node.classList.add('arriving');
  void Promise.race([ready.catch(() => {}), new Promise(done => setTimeout(done, 180))]).then(() => {
    void node.offsetHeight; node.classList.remove('arriving');
    if (!node.hidden && !fresh) revealPanel(node); // The sheet itself has just opened with its own movement.
  });
}
function showSettings(pane = lastPane, section = null) {
  if ((pane === 'island' && !islandBridge) || (pane === 'updates' && !updatesBridge) || !PANE_TITLES[pane]) pane = 'general';
  const dialog = $('settings-dialog'), fresh = !dialog.open, reading = [];
  if (pane !== settingsPane) {
    settingsPane = lastPane = pane;
    for (const node of document.querySelectorAll('.settings-pane')) node.hidden = node.dataset.pane !== pane;
    for (const node of document.querySelectorAll('#settings-tree .settings-item')) node.setAttribute('aria-current', String(node.dataset.pane === pane));
    unfold(pane, true);
    $('settings-pane-title').textContent = PANE_TITLES[pane];
    if (pane === 'general') { renderAbout(); reading.push(loadStartup()); }
    if (pane === 'island') islandPane ||= mountIslandSettings($('pane-island'), islandBridge);
    if (pane === 'updates') { updatesPane ||= mountUpdates($('pane-updates'), updatesBridge); reading.push(updatesPane.visible(true)); }
    if (pane === 'peer') reading.push(peerSettings.load(), backgroundSettings.load(), messageBoxSettings.load());
    if (pane === 'remote') { remotePane ||= mountRemote($('pane-remote'), { request, post, toast, confirm: confirmRemoval }); reading.push(remotePane.load()); }
    // Loaded when it is opened: a service from before this page knew it must still serve the rest.
    if (pane === 'programs') reading.push(import('./programs-pane.mjs').then(({ mountPrograms }) => { programsPane ||= mountPrograms($('pane-programs'), { request, post, toast, confirm: ask => confirmRemoval(ask.title, ask.message, ask.action) }); return programsPane.load(); }).catch(() => toast('这一页要在重新启动 Plexus 后才能使用。')));
    if (pane === 'power') reading.push(import('./power-pane.mjs').then(({ mountPower }) => { powerPane ||= mountPower($('pane-power'), { request, post, toast }); return powerPane.load(); }).catch(() => toast('这一页要在重新启动 Plexus 后才能使用。')));
    if (pane === 'connection') for (const client of ['grok', 'antigravity']) { clientSetups[client] = null; renderSetup(client); reading.push(loadSetup(client)); }
    if (fresh) dialog.showModal();
    if (pane === 'prompts') reading.push(promptEditor.load()); // Puts the cursor into the text, so the sheet has to be open.
    enterPane($('pane-' + pane), Promise.all([...reading, islandPane?.visible(pane === 'island')]), fresh);
    $('pane-' + pane).closest('.settings-content').scrollTop = 0;
  } else if (!section) $('pane-' + pane).closest('.settings-content').scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' });
  for (const node of document.querySelectorAll('#settings-tree .settings-child[data-section]')) node.setAttribute('aria-current', String(Boolean(section) && node.dataset.section === section));
  if (section) document.getElementById(section)?.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', block: 'start' });
}
function calm() { return matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motionInput === 'keyboard'; }
$('open-settings').addEventListener('click', () => showSettings());
$('settings-tree').addEventListener('click', event => {
  const item = event.target.closest('.settings-item, .settings-child[data-pane]'); if (!item) return;
  // The arrow only folds. The row opens its page, and folds too once that page is there.
  const open = item.getAttribute('aria-expanded'), here = item.dataset.pane === settingsPane && !item.parentElement.querySelector('.settings-child[aria-current=true]');
  if (open !== null && (event.target.closest('.settings-chevron') || here)) unfold(item.dataset.pane, open !== 'true');
  else showSettings(item.dataset.pane, item.dataset.section || null);
});
$('settings-tree').addEventListener('keydown', event => {
  const item = event.target.closest('.settings-item[aria-expanded]');
  if (item && ['ArrowRight', 'ArrowLeft'].includes(event.key)) { event.preventDefault(); unfold(item.dataset.pane, event.key === 'ArrowRight'); }
});
// Starting with Windows (desktop app only); the tray menu has the same switch.
$('startup-section').hidden = !startupBridge;
function renderStartup(value) {
  if (!value) return;
  const node = $('startup-switch'); node.setAttribute('aria-checked', String(value.on === true)); node.disabled = value.supported === false;
  if (value.supported === false) $('startup-detail').textContent = '从源代码运行时不能设置；安装版可以。';
}
async function loadStartup() { renderStartup(await startupBridge?.get().catch(() => null)); }
$('startup-switch').addEventListener('click', async event => {
  const node = event.currentTarget, on = node.getAttribute('aria-checked') !== 'true';
  node.setAttribute('aria-checked', String(on)); // At once; the answer corrects it if Windows did not take it.
  const saved = await startupBridge.set(on).catch(() => null); renderStartup(saved ?? { on: !on });
  if (saved?.on !== on) toast('Windows 没有接受这个更改。');
});
startupBridge?.onChange(renderStartup);
// A prompt category in the tree shows the prompts page; the editor picks the category.
$('prompt-navigation').addEventListener('click', () => { if (settingsPane !== 'prompts') showSettings('prompts'); });
$('settings-dialog').addEventListener('close', () => { settingsPane = null; void islandPane?.visible(false); });
$('opencode-help').addEventListener('click', () => showConnectionHelp('opencode'));
// Grok Build and Antigravity: Plexus adds its entries to their own
// configuration (~/.cursor, ~/.gemini/config) and can take exactly those back out.
var clientSetups = {}; // var: Settings may open on this page before this line runs.
var SETUP_TEXT = {
  grok: { name: 'Grok Build',
    connected: '已接入：钩子和 MCP 服务器在 ~/.cursor 里。发给 Grok Build 会话的消息会在它一轮结束时，或你下次给它发消息时送达。',
    offer: s => (s.partial ? '接入不完整。' : '') + '原来的 Cursor。接入会在 ~/.cursor 的 hooks.json 和 mcp.json 里加入 Plexus 的条目（不动其他配置，可随时撤销）；之后会话会出现在这里，并能和其他会话互发消息。',
    installed: () => '已接入 Grok Build；已打开的 Grok Build 窗口可能需要重新加载一次。' },
  antigravity: { name: 'Antigravity',
    connected: '已接入：plexus 服务器在 Antigravity 的 MCP 配置里。项目里的 Antigravity 会话会出现在这里；发给它们的消息会立即送达，空闲时也会唤醒它。',
    offer: s => (s.foreign ? 'MCP 配置里已有另一个名为 plexus 的服务器，Plexus 不会覆盖它。' : s.available === false ? '没有找到 Antigravity；安装并打开一次后再接入。' : '')
      + '接入会在 ~/.gemini/config/mcp_config.json 里加入 plexus 服务器（不动其他服务器，可随时撤销），Antigravity 会随即重启一次它的 MCP 服务器。',
    installed: s => s.refreshed ? '已接入 Antigravity' : '已接入 Antigravity；下次打开 Antigravity 时生效。' },
};
function renderSetup(client) {
  const s = clientSetups[client], text = SETUP_TEXT[client], status = $(client + '-status'), button = $(client + '-setup');
  button.disabled = false;
  if (!s) { status.textContent = '正在读取 ' + text.name + ' 配置…'; button.disabled = true; return; }
  if (s.error) { status.textContent = s.error; button.textContent = '重试'; button.dataset.action = 'install'; return; }
  if (s.installed) {
    status.textContent = s.upToDate ? text.connected : '已接入，但配置指向另一份 Plexus 或旧路径；点“更新接入”改成当前这份。';
    button.textContent = s.upToDate ? '撤销接入' : '更新接入'; button.dataset.action = s.upToDate ? 'uninstall' : 'install';
  } else {
    status.textContent = text.offer(s);
    button.textContent = s.partial ? '修复接入' : '接入 ' + text.name; button.dataset.action = 'install';
    button.disabled = Boolean(s.foreign);
  }
}
async function loadSetup(client, action = 'status') {
  if (action !== 'status') $(client + '-setup').disabled = true;
  try {
    const result = (await post('/api/' + client + '/setup', { action }))[client]; clientSetups[client] = result;
    if (action === 'install') toast(SETUP_TEXT[client].installed(result)); else if (action === 'uninstall') toast('已撤销 ' + SETUP_TEXT[client].name + ' 接入');
  } catch (error) { clientSetups[client] = { error: error.message }; }
  renderSetup(client);
}
for (const client of Object.keys(SETUP_TEXT)) $(client + '-setup').addEventListener('click', event => void loadSetup(client, event.currentTarget.dataset.action || 'install'));
islandBridge?.onOpen(pane => showSettings(pane));
// A downloaded update shows as a badge on the gear and on Software Update,
// like System Settings; the desktop app says when it has just been updated.
function markUpdate(update) { const ready = update?.phase === 'ready'; $('updates-badge').hidden = !ready; $('open-settings').classList.toggle('has-badge', ready); }
if (updatesBridge) {
  updatesBridge.onState(markUpdate); void updatesBridge.get().then(markUpdate).catch(() => {});
  updatesBridge.onNotice(text => toast(text));
  $('about-update-text').textContent = 'Plexus 会从 GitHub Releases 获取新版本。';
  const link = $('about-update-link'); link.textContent = '软件更新'; link.removeAttribute('target');
  link.addEventListener('click', event => { event.preventDefault(); showSettings('updates'); });
}
