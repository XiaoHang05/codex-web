import {
  formatCompactTokens,
  formatShortBytes,
  renderMarkdownToElement,
} from './markdown.js';
import {
  buildApprovalCard,
  buildQuestionCard,
  buildThoughtSegment,
  buildToolSegment,
  buildTurnBlock,
  renderSessionTree,
} from './render.js';

import {animatedSelect} from '../../animated-select.js';
import {mountDetailsMenu} from '../../menu-motion.js';
import {nearBottom} from '../../scroll-policy.js';
import {mountMobileSidebarShortcut} from '../../mobile-sidebar.js';
import {mountShellSidebar} from '../../shell-sidebar.js';
import {sidebarResize} from '../../sidebar-resize.js';
import {paintLoad} from '../../chat-load.js';
import {projectListControls} from '../../sidebar-projects.js';

const $ = id => document.getElementById(id);
const {apiPrefix, authStatusPath, managementPath, uploadsPicker} = JSON.parse(document.body.dataset.agentConfig);
const endpoint = path => apiPrefix + path;
const shellName = document.body.dataset.agentName;
const bootBanner = $('chat-load');
const sidebar = mountShellSidebar({ready: () => !document.body.hasAttribute('data-booting')});
const projects = projectListControls($('threads'), $('collapse-projects'), {storageKey: 'agy-collapsed-projects'});
let conversationLoad = 0;

const state = {
  csrf: '',
  capabilities: null,
  status: null,
  provider: null,
  sdkSessions: [],
  desktopConversations: [],
  desktopConnected: false,
  projectNotices: {},
  projectNoticeMeta: { revision: 1, defaultEnabled: true, masterEnabled: false, agyEnabled: false },

  filter: 'all',
  expandedProjects: new Map(),
  search: '',
  includeArchived: false,

  // Active view: null (launchpad) | { source: 'sdk' | 'desktop', id: string }
  current: null,
  currentDetail: null,
  draftCwd: '',
  pendingAttachments: [],

  inspectorOpen: false,
  inspectorTab: 'artifacts',
  dirPickerCurrent: '',
  themeMode: localStorage.getItem('hang05-agy-theme') || 'auto',
  stickToBottom: true,
  sse: null,
  sseRetryTimer: null,
};

let toastTimer = null;
function textElement(tag, value, className) {
  const el = document.createElement(tag);
  el.textContent = value;
  if (className) el.className = className;
  return el;
}
function toast(msg) {
  const el = $('notice');
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.style.display = 'none'; }, 2800);
}

/* ================= Theme Controller ================= */
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const effective = state.themeMode === 'auto' ? (darkMedia.matches ? 'dark' : 'light') : state.themeMode;
  document.documentElement.dataset.theme = effective;
  const labels = { dark: '深色', light: '浅色', auto: '自动' };
  $('theme-label').textContent = labels[state.themeMode] || '深色';
}
darkMedia.addEventListener('change', () => {
  if (state.themeMode === 'auto') applyTheme();
});
applyTheme();

/* ================= API Helper ================= */
async function api(urlPath, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (!['GET', 'HEAD'].includes(method) && state.csrf) {
    headers['X-CSRF-Token'] = state.csrf;
  }
  const res = await fetch(urlPath, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401) {
    location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);
    throw new Error('需要重新登录');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `请求失败 (${res.status})`);
    err.code = data.code;
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ================= Scroll Controller ================= */
const viewport = $('messages');
function isNearBottom() {
  return nearBottom(viewport);
}
function scrollToBottom(force = false) {
  if (force || state.stickToBottom) {
    viewport.scrollTop = viewport.scrollHeight;
    state.stickToBottom = true;
    $('btn-jump-bottom').hidden = true;
  }
}
viewport.addEventListener('scroll', () => {
  state.stickToBottom = isNearBottom();
  $('btn-jump-bottom').hidden = state.stickToBottom || !state.current;
}, { passive: true });
$('btn-jump-bottom').addEventListener('click', () => scrollToBottom(true));

/* ================= URL State Sync ================= */
function syncUrlFromState() {
  const url = new URL(location.href);
  url.search = '';
  if (state.current?.source === 'sdk') {
    url.searchParams.set('session', state.current.id);
  } else if (state.current?.source === 'desktop') {
    url.searchParams.set('source', 'desktop');
    url.searchParams.set('conversation', state.current.id);
  }
  history.replaceState(null, '', url.pathname + url.search);
}

function readInitialRouteFromUrl() {
  const sp = new URLSearchParams(location.search);
  const deskConv = sp.get('conversation');
  if (deskConv && (sp.get('source') === 'desktop' || !sp.get('session'))) {
    return { source: 'desktop', id: deskConv };
  }
  const sdkSess = sp.get('session');
  if (sdkSess) {
    return { source: 'sdk', id: sdkSess };
  }
  return null;
}

/* ================= Global Status Readout ================= */
function refreshGlobalIndicators() {
  const sdkReady = state.provider?.configured;
  const cliReady = !!state.capabilities?.cliModels?.length || !!state.status?.cli?.available;
  const deskConn = state.desktopConnected || state.status?.desktop?.connected;
  $('account-label').textContent = `SDK ${sdkReady ? '已配' : '未配'} · CLI ${cliReady ? '可用' : '不可用'} · 桌面 ${deskConn ? '已连' : '未连'}`;

  $('launchpad-provider-callout').hidden = !!sdkReady || $('composer-engine').value === 'cli';
}

function shortFolderLabel(cwd) {
  const clean = String(cwd || '').trim().replace(/[\\/]+$/, '');
  if (!clean) return 'workspace';
  return clean.split(/[\\/]/).at(-1) || clean;
}

function updateComposerCwdDisplay(cwd) {
  const target = cwd || state.draftCwd || '';
  $('project-directory-label').textContent = target ? shortFolderLabel(target) : '选择项目';
  $('project-directory').title = target || '默认工作区';
  $('project-directory').disabled = !!state.current;
}

/* ================= Sidebar Rendering ================= */
function paintSidebar() {
  const selectedKey = state.current ? `${state.current.source}:${state.current.id}` : '';
  renderSessionTree($('threads'), {
    sdkSessions: state.sdkSessions,
    desktopConversations: state.desktopConversations,
    filter: state.filter,
    search: state.search,
    selectedKey,
    expandedProjects: state.expandedProjects,
    projectNotices: state.projectNotices,
    onSelect: item => {
      closeMobileRail();
      openConversation(item.source, item.id);
    },
    onToggleProjectBell: async (key, cwd, enabled) => {
      try {
        const updated = await api(endpoint('/project-notifications'), {
          method: 'PUT',
          body: { revision: state.projectNoticeMeta.revision, action: 'project', key, cwd, enabled },
        });
        applyProjectNotifications(updated);
        paintSidebar();
        toast(enabled ? '已开启该项目通知' : '已静音该项目通知');
      } catch (err) {
        toast(err.message);
        await loadProjectNotifications();
      }
    },
  });
  projects.sync({search: !!state.search.trim()});
  refreshGlobalIndicators();
}

/* ================= Header & Composer State ================= */
const sessionActions = ['rename','btn-star-session','btn-pin-session','btn-archive-session','btn-delete-session'];
function paintSendLabel(label) {
  $('send').title = label;
  $('send').setAttribute('aria-label', label);
}

function paintHudAndDeck() {
  if (!state.current || !state.currentDetail) {
    $('composer-engine').disabled = false;
    $('source').dataset.mode = 'launchpad';
    $('source').textContent = '';
    $('title').textContent = '新会话';
    $('state').textContent = $('composer-model').value || 'gemini-4-hydrogen';
    for (const id of sessionActions) $(id).hidden = true;
    $('welcome').hidden = false;
    $('chronicle-timeline').hidden = true;
    document.querySelector('.composer').hidden = false;
    $('desktop-live-bar').hidden = true;
    $('composer-queue-strip').hidden = true;
    $('interrupt').hidden = true;
    paintSendLabel('发送消息');
    $('artifact-badge').hidden = true;
    updateComposerCwdDisplay(state.draftCwd);
    $('composer-engine').syncAppearance?.();
    return;
  }

  $('welcome').hidden = true;
  $('chronicle-timeline').hidden = false;
  for (const id of sessionActions) $(id).hidden = false;

  if (state.current.source === 'sdk') {
    const s = state.currentDetail.session;
    const isCli = s.engine === 'cli';
    $('composer-engine').value = isCli ? 'cli' : 'sdk';
    $('composer-engine').disabled = true;
    applyEngineUi(s.model);
    $('source').dataset.mode = 'sdk';
    $('source').textContent = s.running ? '运行中' : isCli ? 'CLI 会话' : 'SDK 会话';
    $('title').textContent = s.title || '未命名会话';
    $('state').textContent = `${s.model} · ${isCli ? 'CLI 账号额度' : (s.thinkingLevel || 'high')}`;

    $('btn-star-session').textContent = s.starred ? '已星标' : '星标';
    $('btn-star-session').classList.toggle('is-active', !!s.starred);
    $('btn-pin-session').classList.toggle('is-active', !!s.pinned);
    $('btn-archive-session').classList.toggle('is-active', !!s.archived);

    document.querySelector('.composer').hidden = false;
    $('desktop-live-bar').hidden = true;
    $('interrupt').hidden = !s.running;
    paintSendLabel(s.running ? '加入队列' : '发送消息');

    // Sync composer selects to current session
    if (s.model) ensureModelOption(s.model);
    $('composer-model').value = s.model;
    if (s.thinkingLevel) $('composer-thinking').value = s.thinkingLevel;
    if (s.access) $('composer-access').value = s.access;
    if (s.approval) $('composer-approval').value = s.approval;
    updateComposerCwdDisplay(s.cwd);

    paintQueueStrip(state.currentDetail.queue || []);
    $('artifact-badge').hidden = true;
  } else {
    const conv = state.currentDetail.conversation;
    const running = !!conv.running;
    $('source').dataset.mode = 'desktop';
    $('source').textContent = running ? '运行中' : '桌面会话';
    $('title').textContent = conv.title || '桌面会话';
    $('state').textContent = state.currentDetail.model || '桌面模型';

    $('btn-star-session').textContent = conv.starred ? '已星标' : '星标';
    $('btn-star-session').classList.toggle('is-active', !!conv.starred);
    $('btn-pin-session').classList.toggle('is-active', !!conv.pinned);
    $('btn-archive-session').classList.toggle('is-active', !!conv.archived);

    document.querySelector('.composer').hidden = true;
    $('composer-queue-strip').hidden = true;
    $('desktop-live-bar').hidden = false;
    $('desktop-radar-dot').dataset.running = String(running);
    $('desktop-live-headline').textContent = running
      ? '桌面端正在运行，记录自动刷新'
      : state.currentDetail.connected
        ? '桌面会话空闲'
        : '桌面端未连接，仅显示本地记录';

    updateComposerCwdDisplay(state.currentDetail.cwd);
    const artCount = (state.currentDetail.artifacts || []).length;
    $('artifact-badge').hidden = artCount === 0;
    $('artifact-badge').textContent = String(artCount);
  }

  for (const id of ['composer-engine','composer-model','composer-thinking','composer-access','composer-approval']) $(id).syncAppearance?.();
  paintInspectorPanels();
}

function paintQueueStrip(queue = []) {
  const strip = $('composer-queue-strip');
  strip.replaceChildren();
  if (!queue.length || state.current?.source !== 'sdk') {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  for (const [idx, item] of queue.entries()) {
    const row = document.createElement('div');
    row.className = 'queue-row';
    const text = document.createElement('span');
    text.textContent = `队列 #${idx + 1}：${item.prompt || '[附件]'}`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'btn-secondary-sm is-danger-text';
    rm.textContent = '移除';
    rm.addEventListener('click', async () => {
      try {
        await api(endpoint(`/sessions/${encodeURIComponent(state.current.id)}/queue/${encodeURIComponent(item.id)}`), {
          method: 'DELETE',
        });
      } catch (err) {
        toast(err.message);
      }
    });
    row.append(text, rm);
    strip.append(row);
  }
}

/* ================= Timeline Full & Incremental Rendering ================= */
async function handleResolveApproval(requestId, payload, cardEl) {
  if (!state.current || state.current.source !== 'sdk') return;
  try {
    await api(endpoint(`/sessions/${encodeURIComponent(state.current.id)}/approvals/${encodeURIComponent(requestId)}`), {
      method: 'POST',
      body: payload,
    });
    cardEl?.remove();
    toast(payload.allow ? '已授权执行' : '已拒绝该工具调用');
  } catch (err) {
    toast(err.message);
  }
}

async function handleResolveQuestion(requestId, payload, cardEl) {
  if (!state.current || state.current.source !== 'sdk') return;
  try {
    await api(endpoint(`/sessions/${encodeURIComponent(state.current.id)}/questions/${encodeURIComponent(requestId)}`), {
      method: 'POST',
      body: payload,
    });
    cardEl?.remove();
    toast('已提交决策回答');
  } catch (err) {
    toast(err.message);
  }
}

function paintFullTimeline() {
  const container = $('chronicle-timeline');
  container.replaceChildren();
  if (!state.current || !state.currentDetail) return;

  const turns = [...(state.currentDetail.turns || [])];
  if (state.current.source === 'sdk' && state.currentDetail.activeTurn) {
    turns.push(state.currentDetail.activeTurn);
  }

  if (!turns.length) {
    const empty = document.createElement('div');
    empty.className = 'rail-placeholder';
    empty.textContent = state.current.source === 'desktop'
      ? '该桌面会话暂无记录。桌面端开始运行后，这里会自动刷新。'
      : '输入消息开始对话。';
    container.append(empty);
    return;
  }

  const pendingApprovals = state.currentDetail.pendingApprovals || [];
  const pendingQuestions = state.currentDetail.pendingQuestions || [];

  for (const turn of turns) {
    container.append(
      buildTurnBlock(turn, {
        source: state.current.source,
        pendingApprovals,
        pendingQuestions,
        onResolveApproval: handleResolveApproval,
        onResolveQuestion: handleResolveQuestion,
      })
    );
  }
}

/* ================= Open / Create Conversations ================= */
async function openConversation(source, id, { scrollBottom = true } = {}) {
  const load = ++conversationLoad;
  try {
    const collection = source === 'sdk' ? '/sessions/' : '/desktop/conversations/';
    const detail = await api(endpoint(collection + encodeURIComponent(id)));
    if (load !== conversationLoad) return;
    state.current = {source, id};
    state.currentDetail = detail;
    syncUrlFromState();
    paintSidebar();
    paintHudAndDeck();
    paintFullTimeline();
    if (scrollBottom) {
      state.stickToBottom = true;
      scrollToBottom(true);
    }
  } catch (err) {
    if (load === conversationLoad) toast(err.message);
  }
}

function showLaunchpad() {
  conversationLoad++;
  state.current = null;
  state.currentDetail = null;
  syncUrlFromState();
  paintSidebar();
  paintHudAndDeck();
  $('input').focus();
}

/* ================= Inspector Panels (Artifacts / Preview / Telemetry) ================= */
function setInspectorOpen(open, tab) {
  state.inspectorOpen = !!open;
  if (tab) state.inspectorTab = tab;
  $('orbital-inspector').hidden = !state.inspectorOpen;
  document.body.classList.toggle('has-inspector', state.inspectorOpen);
  $('btn-toggle-inspector').setAttribute('aria-expanded', String(state.inspectorOpen));
  $('inspector-backdrop').hidden = !(state.inspectorOpen && window.innerWidth <= 1024);
  syncInspectorTabUi();
  if (state.inspectorOpen) paintInspectorPanels();
}

function syncInspectorTabUi() {
  for (const btn of document.querySelectorAll('.insp-tab')) {
    const active = btn.dataset.insp === state.inspectorTab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  $('insp-panel-artifacts').hidden = state.inspectorTab !== 'artifacts';
  $('insp-panel-preview').hidden = state.inspectorTab !== 'preview';
  $('insp-panel-telemetry').hidden = state.inspectorTab !== 'telemetry';
}

function renderPreviewContentInto(stage, meta, rawBaseUrl) {
  stage.replaceChildren();
  const head = document.createElement('div');
  head.className = 'preview-head-row';
  const title = document.createElement('strong');
  title.textContent = meta.name || '文件预览';
  const dl = document.createElement('a');
  dl.className = 'btn-secondary-sm';
  dl.href = `${rawBaseUrl}${rawBaseUrl.includes('?') ? '&' : '?'}download=1`;
  dl.textContent = '下载原件';
  head.append(title, dl);
  stage.append(head);

  if (meta.kind === 'markdown') {
    const body = document.createElement('div');
    body.className = 'assistant-prose';
    renderMarkdownToElement(body, meta.text || '');
    stage.append(body);
  } else if (meta.kind === 'text') {
    const pre = document.createElement('pre');
    pre.className = 'preview-code-text';
    pre.textContent = meta.text || '';
    stage.append(pre);
  } else if (meta.kind === 'image') {
    const img = document.createElement('img');
    img.className = 'preview-raw-img';
    img.alt = meta.name;
    img.src = `${rawBaseUrl}${rawBaseUrl.includes('?') ? '&' : '?'}raw=1`;
    stage.append(img);
  } else if (meta.kind === 'pdf') {
    const iframe = document.createElement('iframe');
    iframe.className = 'preview-raw-pdf';
    iframe.src = `${rawBaseUrl}${rawBaseUrl.includes('?') ? '&' : '?'}raw=1`;
    stage.append(iframe);
  } else {
    const p = document.createElement('p');
    p.className = 'muted-hint';
    p.textContent = meta.note || '暂不支持在线预览此格式，请点击上方按钮下载。';
    stage.append(p);
  }
}

async function openFileCitationPreview(filePath) {
  setInspectorOpen(true, 'preview');
  $('preview-path-input').value = filePath;
  const stage = $('file-preview-stage');
  stage.innerHTML = '<p class="muted-hint">正在读取文件…</p>';
  try {
    const params = new URLSearchParams({ path: filePath });
    if (state.current) {
      params.set('source', state.current.source);
      params.set('sessionId', state.current.id);
    }
    const baseUrl = endpoint(`/files/preview?${params.toString()}`);
    const meta = await api(baseUrl);
    renderPreviewContentInto(stage, meta, baseUrl);
  } catch (err) {
    stage.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'turn-error-banner';
    p.textContent = err.message;
    stage.append(p);
  }
}

function paintInspectorPanels() {
  if (!state.inspectorOpen) return;

  // 1. Artifacts
  const artList = $('artifact-list');
  const artViewer = $('artifact-viewer');
  artList.replaceChildren();
  const artifacts = state.currentDetail?.artifacts || [];
  if (!artifacts.length) {
    artViewer.hidden = true;
    const empty = document.createElement('p');
    empty.className = 'muted-hint';
    empty.textContent = state.current?.source === 'desktop'
      ? '当前桌面会话没有独立生成的 Markdown 文件。'
      : '会话生成或引用的文件可在对话中点击链接查看。';
    artList.append(empty);
  } else {
    for (const art of artifacts) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'artifact-row';
      const name = document.createElement('strong');
      name.textContent = `📄 ${art.relativePath}`;
      const detail = document.createElement('small');
      detail.textContent = `${formatShortBytes(art.size)} · ${art.summary || new Date(art.updatedAt).toLocaleString('zh-CN', { hour12: false })}`;
      btn.append(name, detail);
      btn.addEventListener('click', async () => {
        artViewer.hidden = false;
        artViewer.innerHTML = '<p class="muted-hint">读取产物内容…</p>';
        try {
          const baseUrl = endpoint(`/desktop/conversations/${encodeURIComponent(state.current.id)}/artifacts?path=${encodeURIComponent(art.relativePath)}`);
          const meta = await api(baseUrl);
          renderPreviewContentInto(artViewer, meta, baseUrl);
        } catch (err) {
          artViewer.textContent = err.message;
        }
      });
      artList.append(btn);
    }
  }

  // 2. Telemetry
  const summaryBox = $('telemetry-summary-cards');
  const stepBox = $('telemetry-step-list');
  summaryBox.replaceChildren();
  stepBox.replaceChildren();

  const u =
    state.current?.source === 'sdk'
      ? state.currentDetail?.session?.totalUsage
      : state.currentDetail?.totalUsage;

  if (u) {
    for (const [label, val] of [
      ['累计输入 Token', formatCompactTokens(u.inputTokens)],
      ['上下文缓存读取', formatCompactTokens(u.cacheReadTokens)],
      ['缓存命中率', `${u.cacheHitRate || 0}%`],
      ['累计输出 Token', formatCompactTokens(u.outputTokens)],
    ]) {
      const card = document.createElement('div');
      card.className = 't-metric-card';
      card.innerHTML = `<span>${label}</span><strong>${val}</strong>`;
      summaryBox.append(card);
    }
  }

  const steps =
    state.current?.source === 'desktop'
      ? state.currentDetail?.steps || []
      : (state.currentDetail?.turns || []).map((t, idx) => ({
          stepIndex: idx + 1,
          model: t.model,
          inputTokens: t.usage?.inputTokens || 0,
          cacheReadTokens: t.usage?.cacheReadTokens || 0,
          outputTokens: t.usage?.outputTokens || 0,
          toolCount: (t.segments || []).filter(s => s.kind === 'tool').length,
        }));

  for (const st of steps) {
    const total = Math.max(1, st.inputTokens + st.cacheReadTokens + st.outputTokens);
    const row = document.createElement('div');
    row.className = 't-step-item';
    const header = document.createElement('div');
    header.className = 'between';
    header.append(textElement('strong', `步骤 ${st.stepIndex}`), textElement('span', `${st.model || ''} · 工具 × ${st.toolCount || 0}`, 'muted-hint'));
    const note = textElement('div', `输入 ${formatCompactTokens(st.inputTokens)} · 缓存 ${formatCompactTokens(st.cacheReadTokens)} · 输出 ${formatCompactTokens(st.outputTokens)}`, 'muted-hint');
    const track = document.createElement('div');
    track.className = 't-bar-track';
    for (const [kind, amount] of [['in', st.inputTokens], ['cache', st.cacheReadTokens], ['out', st.outputTokens]]) {
      const span = document.createElement('span');
      span.className = 't-bar-'+kind;
      span.style.width = (Number(amount || 0) / total) * 100 + '%';
      track.append(span);
    }
    row.append(header, note, track);
    stepBox.append(row);
  }
}

/* ================= Live SSE Event Handling ================= */
function connectSse() {
  if (state.sse) {
    try { state.sse.close(); } catch {}
  }
  const es = new EventSource(endpoint('/events'));
  state.sse = es;

  es.addEventListener('ready', () => {
    paintLoad(bootBanner, '');
  });

  es.addEventListener('sdk', event => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    handleSdkEvent(data);
  });

  es.addEventListener('desktop', event => {
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    handleDesktopEvent(data);
  });

  es.onerror = () => {
    paintLoad(bootBanner, '实时连接已断开，正在重连…');
    try { es.close(); } catch {}
    clearTimeout(state.sseRetryTimer);
    state.sseRetryTimer = setTimeout(async () => {
      try {
        await refreshConversationsList();
        if (state.current) await openConversation(state.current.source, state.current.id, { scrollBottom: false });
      } catch {}
      connectSse();
    }, 2600);
  };
}

function upsertSdkSessionInList(meta) {
  if (!meta?.id) return;
  const idx = state.sdkSessions.findIndex(s => s.id === meta.id);
  if (idx >= 0) state.sdkSessions[idx] = { ...state.sdkSessions[idx], ...meta };
  else state.sdkSessions.unshift(meta);
}

function handleSdkEvent(evt) {
  if (evt.meta) upsertSdkSessionInList(evt.meta);
  if (evt.type === 'session:deleted') {
    state.sdkSessions = state.sdkSessions.filter(s => s.id !== evt.sessionId);
    if (state.current?.source === 'sdk' && state.current.id === evt.sessionId) {
      showLaunchpad();
    }
    paintSidebar();
    return;
  }

  const isActiveSession = state.current?.source === 'sdk' && state.current.id === evt.sessionId;
  if (!isActiveSession) {
    if (['turn:started', 'turn:finished', 'approval:requested', 'question:requested', 'session:created', 'session:updated'].includes(evt.type)) {
      refreshConversationsList().catch(() => {});
    }
    paintSidebar();
    return;
  }

  const detail = state.currentDetail;
  if (!detail) return;

  if (evt.type === 'turn:started') {
    detail.session = { ...detail.session, ...evt.meta, running: true };
    detail.activeTurn = structuredClone(evt.turn);
    paintSidebar();
    paintHudAndDeck();
    const timeline = $('chronicle-timeline');
    if (timeline.querySelector('.rail-placeholder')) timeline.replaceChildren();
    timeline.append(
      buildTurnBlock(detail.activeTurn, {
        source: 'sdk',
        onResolveApproval: handleResolveApproval,
        onResolveQuestion: handleResolveQuestion,
      })
    );
    scrollToBottom();
    return;
  }

  const turnEl = detail.activeTurn
    ? $('chronicle-timeline').querySelector(`.turn-block[data-turn-id="${detail.activeTurn.id}"]`)
    : null;

  if (evt.type === 'turn:thought' && detail.activeTurn && turnEl) {
    let seg = detail.activeTurn.segments.find(s => s.id === evt.segmentId);
    let podEl = turnEl.querySelector(`.thought-pod[data-segment-id="${evt.segmentId}"]`);
    if (!seg) {
      seg = { kind: 'thought', id: evt.segmentId, text: '' };
      detail.activeTurn.segments.push(seg);
    }
    seg.text += evt.delta || '';
    if (!podEl) {
      podEl = buildThoughtSegment(seg, true);
      turnEl.querySelector('.turn-segments')?.append(podEl);
    } else {
      podEl.querySelector('.thought-body').textContent = seg.text;
      podEl.querySelector('.thought-meta').textContent = `${seg.text.length} 字`;
    }
    scrollToBottom();
    return;
  }

  if (evt.type === 'turn:text' && detail.activeTurn && turnEl) {
    // Mark any streaming thought pod as finished pulsing
    for (const tp of turnEl.querySelectorAll('.thought-pod.is-streaming')) {
      tp.classList.remove('is-streaming');
    }
    let seg = detail.activeTurn.segments.find(s => s.id === evt.segmentId);
    let proseEl = turnEl.querySelector(`.assistant-prose[data-segment-id="${evt.segmentId}"]`);
    if (!seg) {
      seg = { kind: 'text', id: evt.segmentId, text: '' };
      detail.activeTurn.segments.push(seg);
    }
    seg.text += evt.delta || '';
    detail.activeTurn.assistantText = (detail.activeTurn.assistantText || '') + (evt.delta || '');
    if (!proseEl) {
      proseEl = document.createElement('div');
      proseEl.className = 'message assistant-prose';
      proseEl.dataset.segmentId = evt.segmentId;
      turnEl.querySelector('.turn-segments')?.append(proseEl);
    }
    renderMarkdownToElement(proseEl, seg.text);
    scrollToBottom();
    return;
  }

  if (evt.type === 'turn:tool_call' && detail.activeTurn && turnEl) {
    for (const tp of turnEl.querySelectorAll('.thought-pod.is-streaming')) {
      tp.classList.remove('is-streaming');
    }
    detail.activeTurn.segments.push(evt.segment);
    turnEl.querySelector('.turn-segments')?.append(buildToolSegment(evt.segment));
    scrollToBottom();
    return;
  }

  if (evt.type === 'turn:tool_result' && detail.activeTurn && turnEl) {
    const idx = detail.activeTurn.segments.findIndex(s => s.id === evt.segment.id);
    if (idx >= 0) detail.activeTurn.segments[idx] = evt.segment;
    const oldPod = turnEl.querySelector(`.tool-pod[data-tool-id="${evt.segment.id}"]`);
    const freshPod = buildToolSegment(evt.segment);
    if (oldPod) {
      freshPod.open = oldPod.open;
      oldPod.replaceWith(freshPod);
    }
    scrollToBottom();
    return;
  }

  if (evt.type === 'approval:requested' && turnEl) {
    detail.pendingApprovals = [...(detail.pendingApprovals || []), evt.approval];
    turnEl.querySelector('.turn-gateways')?.append(buildApprovalCard(evt.approval, handleResolveApproval));
    refreshConversationsList().catch(() => {});
    scrollToBottom(true);
    return;
  }

  if (evt.type === 'approval:resolved') {
    detail.pendingApprovals = (detail.pendingApprovals || []).filter(a => a.requestId !== evt.requestId);
    $('chronicle-timeline').querySelector(`[data-approval-id="${evt.requestId}"]`)?.remove();
    refreshConversationsList().catch(() => {});
    return;
  }

  if (evt.type === 'question:requested' && turnEl) {
    detail.pendingQuestions = [...(detail.pendingQuestions || []), evt.question];
    turnEl.querySelector('.turn-gateways')?.append(buildQuestionCard(evt.question, handleResolveQuestion));
    refreshConversationsList().catch(() => {});
    scrollToBottom(true);
    return;
  }

  if (evt.type === 'question:resolved') {
    detail.pendingQuestions = (detail.pendingQuestions || []).filter(q => q.requestId !== evt.requestId);
    $('chronicle-timeline').querySelector(`[data-question-id="${evt.requestId}"]`)?.remove();
    refreshConversationsList().catch(() => {});
    return;
  }

  if (evt.type === 'queue:updated') {
    detail.queue = evt.queue || [];
    paintQueueStrip(detail.queue);
    return;
  }

  if (evt.type === 'turn:finished') {
    detail.activeTurn = null;
    detail.pendingApprovals = [];
    detail.pendingQuestions = [];
    detail.turns = [...(detail.turns || []), evt.turn];
    detail.session = { ...detail.session, ...evt.meta, running: false };
    upsertSdkSessionInList(detail.session);
    paintSidebar();
    paintHudAndDeck();
    paintFullTimeline();
    scrollToBottom();
  }
}

function handleDesktopEvent(evt) {
  if (evt.type === 'desktop:created' && evt.conversation) {
    state.desktopConversations.unshift(evt.conversation);
    paintSidebar();
    return;
  }
  if (evt.type === 'desktop:updated' && evt.conversation) {
    const idx = state.desktopConversations.findIndex(c => c.id === evt.conversation.id);
    if (idx >= 0) state.desktopConversations[idx] = { ...state.desktopConversations[idx], ...evt.conversation };
    if (state.current?.source === 'desktop' && state.current.id === evt.conversation.id && state.currentDetail) {
      state.currentDetail.conversation = { ...state.currentDetail.conversation, ...evt.conversation };
      paintHudAndDeck();
    }
    paintSidebar();
    return;
  }
  if (evt.type === 'desktop:deleted') {
    state.desktopConversations = state.desktopConversations.filter(c => c.id !== evt.conversationId);
    if (state.current?.source === 'desktop' && state.current.id === evt.conversationId) {
      showLaunchpad();
    }
    paintSidebar();
    return;
  }
  if (evt.type === 'desktop:state') {
    const idx = state.desktopConversations.findIndex(c => c.id === evt.conversationId);
    if (idx >= 0) {
      state.desktopConversations[idx].runState = evt.runState;
      state.desktopConversations[idx].running = evt.running;
    }
    if (state.current?.source === 'desktop' && state.current.id === evt.conversationId && state.currentDetail) {
      state.currentDetail.conversation.runState = evt.runState;
      state.currentDetail.conversation.running = evt.running;
      paintHudAndDeck();
    }
    paintSidebar();
    return;
  }
  if (evt.type === 'desktop:transcript') {
    if (state.current?.source === 'desktop' && state.current.id === evt.conversationId && state.currentDetail) {
      state.currentDetail.turns = evt.turns || [];
      state.currentDetail.steps = evt.steps || [];
      state.currentDetail.totalUsage = evt.totalUsage || state.currentDetail.totalUsage;
      state.currentDetail.artifacts = evt.artifacts || [];
      if (evt.model) state.currentDetail.model = evt.model;
      if (evt.cwd) state.currentDetail.cwd = evt.cwd;
      paintHudAndDeck();
      paintFullTimeline();
      scrollToBottom();
    }
  }
}

/* ================= Composer & Attachments ================= */
function paintPendingAttachments() {
  const strip = $('attachment-strip');
  strip.replaceChildren();
  if (!state.pendingAttachments.length) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  for (const [idx, att] of state.pendingAttachments.entries()) {
    const chip = document.createElement('span');
    chip.className = 'composer-att-chip';
    chip.textContent = `${att.name} (${formatShortBytes(att.size)})`;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.textContent = '✕';
    rm.addEventListener('click', () => {
      state.pendingAttachments.splice(idx, 1);
      paintPendingAttachments();
    });
    chip.append(rm);
    strip.append(chip);
  }
}

async function uploadLocalFiles(fileList) {
  for (const file of fileList) {
    if (file.size > 10 * 1024 * 1024) {
      toast(`${file.name} 超过 10MB，请先通过 HANG05 上传区上传，再点击「已上传文件」挂载`);
      continue;
    }
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('读取本地文件失败'));
      reader.readAsDataURL(file);
    });
    try {
      const uploaded = await api(endpoint('/attachments'), {
        method: 'POST',
        body: { name: file.name, mimeType: file.type, dataUrl },
      });
      state.pendingAttachments.push(uploaded);
      paintPendingAttachments();
    } catch (err) {
      toast(err.message);
    }
  }
}

async function sendPrompt() {
  const input = $('input');
  const prompt = input.value.trim();
  const attachments = [...state.pendingAttachments];
  if (!prompt && !attachments.length) return;

  const model = $('composer-model').value;
  const thinkingLevel = $('composer-thinking').value;
  const access = $('composer-access').value;
  const approval = $('composer-approval').value;
  const engine = $('composer-engine').value === 'cli' ? 'cli' : 'sdk';

  if (engine === 'sdk' && !state.provider?.configured) {
    openSettingsDialog('provider');
    toast('SDK 需要模型凭据；也可以切换到「本机 CLI（账号额度）」');
    return;
  }

  $('send').disabled = true;
  try {
    let sessionId = state.current?.source === 'sdk' ? state.current.id : null;
    if (!sessionId) {
      const created = await api(endpoint('/sessions'), {
        method: 'POST',
        body: {
          cwd: state.draftCwd,
          engine,
          model,
          thinkingLevel,
          access,
          approval,
        },
      });
      sessionId = created.session.id;
      upsertSdkSessionInList(created.session);
      await openConversation('sdk', sessionId);
    }

    const res = await api(endpoint(`/sessions/${encodeURIComponent(sessionId)}/turns`), {
      method: 'POST',
      body: {
        prompt,
        attachments,
        model,
        thinkingLevel,
        access,
        approval,
        enqueueIfBusy: true,
      },
    });
    if (state.current?.id === sessionId) {
      if (input.value.trim() === prompt) input.value = '';
      input.dispatchEvent(new Event('input'));
      state.pendingAttachments = state.pendingAttachments.filter(attachment => !attachments.includes(attachment));
      paintPendingAttachments();
    }
    if (res.queued) {
      toast(`当前正在运行，已加入队列（第 ${res.queueLength} 条）`);
    }
  } catch (err) {
    toast(err.message);
    if (err.code === 'PROVIDER_UNCONFIGURED') {
      openSettingsDialog('provider');
    }
  } finally {
    $('send').disabled = false;
  }
}

/* ================= Settings, Provider, Notifications & Directory Modals ================= */
function ensureModelOption(modelId) {
  const sel = $('composer-model');
  if (modelId && ![...sel.options].some(o => o.value === modelId)) {
    sel.append(new Option(modelId, modelId));
  }
}

function applyEngineUi(selectedModel = '') {
  const engine = $('composer-engine').value === 'cli' ? 'cli' : 'sdk';
  const models = engine === 'cli'
    ? (state.capabilities?.cliModels || [])
    : (state.capabilities?.models || []);
  const select = $('composer-model');
  const previous = selectedModel || '';
  select.replaceChildren();
  for (const model of models) select.append(new Option(model.label, model.id));
  if (previous) ensureModelOption(previous);
  if (previous && [...select.options].some(option => option.value === previous)) select.value = previous;
  else if (select.options.length) select.value = select.options[0].value;

  const cli = engine === 'cli';
  $('composer-thinking').disabled = cli;
  $('composer-approval').disabled = cli;
  $('launchpad-provider-callout').hidden = cli || !!state.provider?.configured;
  if (cli) $('composer-approval').value = 'automatic';
}

function applyProjectNotifications(snapshot) {
  state.projectNoticeMeta = {
    revision: snapshot.revision ?? 1,
    defaultEnabled: snapshot.defaultEnabled !== false,
    masterEnabled: !!snapshot.masterEnabled,
    agyEnabled: !!snapshot.agyEnabled,
  };
  state.projectNotices = {};
  for (const p of snapshot.projects || []) {
    state.projectNotices[p.key] = p;
  }
}

async function loadProjectNotifications() {
  const data = await api(endpoint('/project-notifications'));
  applyProjectNotifications(data);
  paintProjectNoticeModalList();
}

function paintProjectNoticeModalList() {
  $('proj-notice-default').checked = state.projectNoticeMeta.defaultEnabled;
  $('host-notice-banner').textContent = `网站通知：${state.projectNoticeMeta.masterEnabled ? '已开启' : '未开启'} · ${shellName} 通知：${state.projectNoticeMeta.agyEnabled ? '已开启' : '未开启'}`;
  const list = $('project-notice-list');
  list.replaceChildren();
  const items = Object.values(state.projectNotices);
  if (!items.length) {
    list.innerHTML = '<p class="muted-hint">暂无项目记录。创建会话后会自动归类。</p>';
    return;
  }
  for (const p of items) {
    const row = document.createElement('div');
    row.className = 'proj-notice-row';
    const info = document.createElement('div');
    info.append(textElement('strong', p.name), textElement('div', p.cwd || '默认工作区', 'muted-hint'));
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = p.enabled !== false;
    toggle.addEventListener('change', async () => {
      try {
        const res = await api(endpoint('/project-notifications'), {
          method: 'PUT',
          body: { revision: state.projectNoticeMeta.revision, action: 'project', key: p.key, cwd: p.cwd, enabled: toggle.checked },
        });
        applyProjectNotifications(res);
        paintProjectNoticeModalList();
        paintSidebar();
      } catch (err) {
        toast(err.message);
        await loadProjectNotifications();
      }
    });
    row.append(info, toggle);
    list.append(row);
  }
}

async function openSettingsDialog(initialTab = 'provider') {
  const dlg = $('settings-dialog');
  switchSettingsTab(initialTab);
  try {
    const status = await api(endpoint('/status'));
    state.status = status;
    state.provider = status.provider;
    populateProviderForm(status.provider);
    paintRuntimeStatus(status);
    await loadProjectNotifications();
  } catch (err) {
    toast(err.message);
  }
  if (!dlg.open) dlg.showModal();
}

function switchSettingsTab(tab) {
  for (const btn of document.querySelectorAll('.d-tab')) {
    btn.classList.toggle('is-active', btn.dataset.dtab === tab);
  }
  $('provider-form').hidden = tab !== 'provider';
  $('notifications-section').hidden = tab !== 'notifications';
  $('runtime-section').hidden = tab !== 'runtime';
}

function populateProviderForm(p) {
  $('cfg-provider').value = p.provider || 'gemini';
  $('cfg-default-model').value = p.defaultModel || 'gemini-4-hydrogen';
  $('cfg-api-key').value = '';
  $('cfg-key-hint').textContent = p.hasSavedKey
    ? `已保存 (${p.keyHint})`
    : p.envKeyDetected
      ? '已检测到主机环境变量密钥'
      : '未配置';
  $('cfg-base-url').value = p.baseUrl || '';
  $('cfg-vertex-project').value = p.project || '';
  $('cfg-vertex-location').value = p.location || 'us-central1';
  $('cfg-thinking-level').value = p.thinkingLevel || 'high';
  $('cfg-service-tier').value = p.serviceTier || 'standard';
  $('cfg-system-instructions').value = p.systemInstructions || '';
  $('cfg-vertex-fields').hidden = $('cfg-provider').value !== 'vertex';
}

function paintRuntimeStatus(status) {
  const box = $('runtime-status-box');
  const sdk = status.sdk?.running ? `在线 (PID ${status.sdk.pid} · 127.0.0.1:${status.sdk.port})` : '待机（首次对话自动拉起）';
  const desktop = status.desktop?.connected ? `实时已连接 (${status.desktop.address})` : '未连接桌面实例（可查看本地历史）';
  box.replaceChildren();
  for (const [title, description] of [[`Python SDK ${status.sdk?.sdkVersion || ''}`, sdk], ['桌面连接', desktop]]) {
    const row = document.createElement('div');
    row.append(textElement('strong', title), textElement('div', description, 'muted-hint'));
    box.append(row);
  }
}

async function openDirectoryPicker() {
  const dlg = $('dir-dialog');
  const startDir =
    state.current?.source === 'sdk'
      ? state.currentDetail?.session?.cwd || state.draftCwd
      : state.draftCwd;
  await loadDirectoryListing(startDir || '');
  if (!dlg.open) dlg.showModal();
}

async function loadDirectoryListing(dirPath) {
  try {
    const q = dirPath ? `?path=${encodeURIComponent(dirPath)}` : '';
    const data = await api(endpoint(`/directories${q}`));
    state.dirPickerCurrent = data.path || '';
    $('dir-manual-input').value = state.dirPickerCurrent;
    $('btn-dir-up').disabled = data.parent === null;
    $('btn-dir-up').dataset.parent = data.parent ?? '';

    const list = $('dir-list');
    list.replaceChildren();
    for (const d of data.directories || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dir-entry';
      btn.append(textElement('span', d.name), textElement('span', '进入', 'muted-hint'));
      btn.addEventListener('click', () => loadDirectoryListing(d.path));
      list.append(btn);
    }
    if (!data.directories?.length) {
      list.innerHTML = '<p class="muted-hint">此目录下没有子文件夹，可直接点击「使用此目录」。</p>';
    }
  } catch (err) {
    toast(err.message);
  }
}

/* ================= Mobile Drawer Helpers ================= */
function closeMobileRail() {
  if (sidebar.mobile.matches) sidebar.set(false);
}

/* ================= Refresh Lists & Bootstrap ================= */
async function refreshConversationsList() {
  const [status, convs] = await Promise.all([
    api(endpoint('/status')),
    api(endpoint(`/conversations?includeArchived=${state.includeArchived ? '1' : '0'}`)),
  ]);
  state.status = status;
  state.provider = status.provider;
  if (status.csrf) state.csrf = status.csrf;
  state.desktopConnected = convs.desktopConnected;
  state.sdkSessions = convs.sdkSessions || [];
  state.desktopConversations = convs.desktopConversations || [];
  paintSidebar();
}

function bindEvents() {
  // Mobile Rail & Inspector
  $('inspector-backdrop').addEventListener('click', () => setInspectorOpen(false));

  $('btn-toggle-inspector').addEventListener('click', () => setInspectorOpen(!state.inspectorOpen));
  $('btn-close-inspector').addEventListener('click', () => setInspectorOpen(false));
  const inspectorOverlay = matchMedia('(max-width:1024px)');
  inspectorOverlay.addEventListener('change', () => {
    $('inspector-backdrop').hidden = !(state.inspectorOpen && inspectorOverlay.matches);
  });
  document.addEventListener('keydown', event => {
    if (document.body.hasAttribute('data-booting') || event.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (event.key === 'Escape' && state.inspectorOpen) setInspectorOpen(false);
    else if (event.key === 'Escape') closeMobileRail();
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      $('new').click();
    }
  });
  for (const btn of document.querySelectorAll('.insp-tab')) {
    btn.addEventListener('click', () => {
      state.inspectorTab = btn.dataset.insp;
      syncInspectorTabUi();
      paintInspectorPanels();
    });
  }

  // Theme cycle
  $('btn-theme-cycle').addEventListener('click', () => {
    const order = ['dark', 'light', 'auto'];
    state.themeMode = order[(order.indexOf(state.themeMode) + 1) % order.length];
    localStorage.setItem('hang05-agy-theme', state.themeMode);
    applyTheme();
  });

  // Launchpad & New Session
  $('new').addEventListener('click', () => {
    closeMobileRail();
    showLaunchpad();
  });

  const openDeskModal = () => {
    closeMobileRail();
    $('desktop-dispatch-dialog').showModal();
  };
  $('btn-open-desktop-dispatch').addEventListener('click', openDeskModal);
  $('callout-use-cli').addEventListener('click', () => {
    $('composer-engine').value = 'cli';
    applyEngineUi();
    toast(`已切换到本机 CLI，将使用 ${shellName} 账号额度`);
  });
  $('btn-desktop-new-task').addEventListener('click', openDeskModal);
  $('btn-desktop-open-artifacts').addEventListener('click', () => setInspectorOpen(true, 'artifacts'));

  // Fork Desktop -> SDK Session
  $('btn-fork-to-sdk').addEventListener('click', async () => {
    if (state.current?.source !== 'desktop') return;
    try {
      const res = await api(endpoint(`/desktop/conversations/${encodeURIComponent(state.current.id)}/fork`), {
        method: 'POST',
        body: {},
      });
      await refreshConversationsList();
      await openConversation('sdk', res.session.id);
      toast('已复制桌面会话上下文到新的 SDK 会话，可以继续对话。');
    } catch (err) {
      toast(err.message);
    }
  });

  for (const button of document.querySelectorAll('.suggestions [data-prompt]')) {
    button.addEventListener('click', () => {
      $('input').value = button.dataset.prompt;
      $('input').focus();
    });
  }

  // Filter & Search
  for (const tab of document.querySelectorAll('.track-tab')) {
    tab.addEventListener('click', () => {
      state.filter = tab.dataset.filter;
      for (const t of document.querySelectorAll('.track-tab')) {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      }
      paintSidebar();
    });
  }
  $('search').addEventListener('input', e => {
    state.search = e.target.value;
    paintSidebar();
  });
  $('toggle-archived').addEventListener('change', async e => {
    state.includeArchived = e.target.checked;
    await refreshConversationsList();
  });
  $('refresh').addEventListener('click', async () => {
    await refreshConversationsList();
    if (state.current) await openConversation(state.current.source, state.current.id, { scrollBottom: false });
    toast('列表已刷新');
  });

  // Session Header Actions (Rename, Star, Pin, Archive, Delete)
  $('rename').addEventListener('click', async () => {
    if (!state.current || !state.currentDetail) return;
    const currentTitle =
      state.current.source === 'sdk'
        ? state.currentDetail.session.title
        : state.currentDetail.conversation.title;
    const next = prompt('重命名会话标题：', currentTitle || '');
    if (!next || !next.trim() || next.trim() === currentTitle) return;
    try {
      if (state.current.source === 'sdk') {
        await api(endpoint(`/sessions/${encodeURIComponent(state.current.id)}`), {
          method: 'PATCH',
          body: { title: next.trim() },
        });
      } else {
        await api(endpoint(`/desktop/conversations/${encodeURIComponent(state.current.id)}`), {
          method: 'PATCH',
          body: { title: next.trim() },
        });
      }
      await refreshConversationsList();
      await openConversation(state.current.source, state.current.id, { scrollBottom: false });
    } catch (err) {
      toast(err.message);
    }
  });

  const patchAnnotation = async field => {
    if (!state.current || !state.currentDetail) return;
    const obj = state.current.source === 'sdk' ? state.currentDetail.session : state.currentDetail.conversation;
    const nextVal = !obj[field];
    try {
      const url =
        state.current.source === 'sdk'
          ? endpoint(`/sessions/${encodeURIComponent(state.current.id)}`)
          : endpoint(`/desktop/conversations/${encodeURIComponent(state.current.id)}`);
      await api(url, { method: 'PATCH', body: { [field]: nextVal } });
      await refreshConversationsList();
      if (field === 'archived' && nextVal && !state.includeArchived) {
        showLaunchpad();
      } else {
        await openConversation(state.current.source, state.current.id, { scrollBottom: false });
      }
    } catch (err) {
      toast(err.message);
    }
  };
  $('btn-star-session').addEventListener('click', () => patchAnnotation('starred'));
  $('btn-pin-session').addEventListener('click', () => patchAnnotation('pinned'));
  $('btn-archive-session').addEventListener('click', () => patchAnnotation('archived'));

  $('btn-delete-session').addEventListener('click', async () => {
    if (!state.current) return;
    if (!confirm('确认永久删除该会话记录？如仅需隐藏可使用归档功能。')) return;
    try {
      const url =
        state.current.source === 'sdk'
          ? endpoint(`/sessions/${encodeURIComponent(state.current.id)}`)
          : endpoint(`/desktop/conversations/${encodeURIComponent(state.current.id)}`);
      await api(url, { method: 'DELETE' });
      showLaunchpad();
      await refreshConversationsList();
      toast('会话已永久删除');
    } catch (err) {
      toast(err.message);
    }
  });

  // Composer Interactions
  $('composer-engine').addEventListener('change', () => applyEngineUi());

  const input = $('input');
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(200, input.scrollHeight) + 'px';
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendPrompt();
    }
  });
  input.addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) uploadLocalFiles(files);
  });

  $('send').addEventListener('click', sendPrompt);
  $('interrupt').addEventListener('click', async () => {
    if (state.current?.source !== 'sdk') return;
    try {
      await api(endpoint(`/sessions/${encodeURIComponent(state.current.id)}/cancel`), {
        method: 'POST',
        body: {},
      });
      toast('已发送中止信号');
    } catch (err) {
      toast(err.message);
    }
  });

  // Attachments
  $('btn-attach-local').addEventListener('click', () => $('attachment-file-input').click());
  $('attachment-file-input').addEventListener('change', async e => {
    if (e.target.files?.length) await uploadLocalFiles([...e.target.files]);
    e.target.value = '';
  });

  $('btn-attach-hub').addEventListener('click', async () => {
    const dlg = $('hub-uploads-dialog');
    const list = $('hub-uploads-list');
    list.innerHTML = '<p class="muted-hint">读取已上传文件…</p>';
    dlg.showModal();
    try {
      const data = await api(endpoint('/hub-uploads'));
      list.replaceChildren();
      if (!data.files?.length) {
        list.innerHTML = '<p class="muted-hint">已上传目录目前为空。</p>';
        return;
      }
      for (const f of data.files) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'dir-entry';
        btn.append(textElement('span', f.name), textElement('span', formatShortBytes(f.size), 'muted-hint'));
        btn.addEventListener('click', () => {
          state.pendingAttachments.push({
            name: f.name,
            size: f.size,
            uploadedRelPath: f.uploadedRelPath,
          });
          paintPendingAttachments();
          dlg.close();
        });
        list.append(btn);
      }
    } catch (err) {
      list.textContent = err.message;
    }
  });

  // Click delegation for file:/// citations inside timeline or inspector
  document.addEventListener('click', e => {
    const cite = e.target instanceof Element ? e.target.closest('a[data-file-cite]') : null;
    if (cite) {
      e.preventDefault();
      openFileCitationPreview(cite.dataset.fileCite);
    }
  });

  $('btn-preview-go').addEventListener('click', () => {
    const val = $('preview-path-input').value.trim();
    if (val) openFileCitationPreview(val);
  });

  // Settings & Dialogs
  $('account').addEventListener('click', () => openSettingsDialog('provider'));
  $('callout-open-provider').addEventListener('click', () => openSettingsDialog('provider'));
  for (const btn of document.querySelectorAll('[data-close-dialog]')) {
    btn.addEventListener('click', () => $(btn.dataset.closeDialog)?.close());
  }
  for (const btn of document.querySelectorAll('.d-tab')) {
    btn.addEventListener('click', () => switchSettingsTab(btn.dataset.dtab));
  }
  $('cfg-provider').addEventListener('change', () => {
    $('cfg-vertex-fields').hidden = $('cfg-provider').value !== 'vertex';
  });

  $('provider-form').addEventListener('submit', async e => {
    e.preventDefault();
    try {
      const saved = await api(endpoint('/provider'), {
        method: 'PUT',
        body: {
          provider: $('cfg-provider').value,
          defaultModel: $('cfg-default-model').value.trim(),
          apiKey: $('cfg-api-key').value,
          baseUrl: $('cfg-base-url').value.trim(),
          project: $('cfg-vertex-project').value.trim(),
          location: $('cfg-vertex-location').value.trim(),
          thinkingLevel: $('cfg-thinking-level').value,
          serviceTier: $('cfg-service-tier').value,
          systemInstructions: $('cfg-system-instructions').value,
        },
      });
      state.provider = saved;
      ensureModelOption(saved.defaultModel);
      if (!state.current) $('composer-model').value = saved.defaultModel;
      populateProviderForm(saved);
      refreshGlobalIndicators();
      toast('引擎模型与密钥配置已保存');
      $('settings-dialog').close();
    } catch (err) {
      toast(err.message);
    }
  });

  $('btn-clear-api-key').addEventListener('click', async () => {
    if (!confirm('确认清除已保存的 API Key？')) return;
    try {
      const saved = await api(endpoint('/provider'), { method: 'PUT', body: { clearApiKey: true } });
      state.provider = saved;
      populateProviderForm(saved);
      refreshGlobalIndicators();
      toast('已清除保存的密钥');
    } catch (err) {
      toast(err.message);
    }
  });

  // Project Notifications batch controls
  $('proj-notice-default').addEventListener('change', async e => {
    try {
      const res = await api(endpoint('/project-notifications'), {
        method: 'PUT',
        body: { revision: state.projectNoticeMeta.revision, action: 'default', enabled: e.target.checked },
      });
      applyProjectNotifications(res);
    } catch (err) {
      toast(err.message);
    }
  });
  $('btn-proj-notice-all-on').addEventListener('click', async () => {
    const res = await api(endpoint('/project-notifications'), {
      method: 'PUT',
      body: { revision: state.projectNoticeMeta.revision, action: 'all', enabled: true },
    });
    applyProjectNotifications(res);
    paintProjectNoticeModalList();
    paintSidebar();
  });
  $('btn-proj-notice-all-off').addEventListener('click', async () => {
    const res = await api(endpoint('/project-notifications'), {
      method: 'PUT',
      body: { revision: state.projectNoticeMeta.revision, action: 'all', enabled: false },
    });
    applyProjectNotifications(res);
    paintProjectNoticeModalList();
    paintSidebar();
  });

  // Runtime controls inside settings modal
  const runEngineAction = async action => {
    try {
      await api(`${managementPath}/${action}`, { method: 'POST', body: {} });
      const status = await api(endpoint('/status'));
      state.status = status;
      paintRuntimeStatus(status);
      toast('引擎操作已完成');
    } catch (err) {
      toast(err.message);
    }
  };
  $('btn-rt-start').addEventListener('click', () => runEngineAction('start'));
  $('btn-rt-restart').addEventListener('click', () => runEngineAction('restart'));
  $('btn-rt-stop').addEventListener('click', () => runEngineAction('stop'));
  $('btn-rt-logs').addEventListener('click', async () => {
    try {
      const data = await api(managementPath+'/logs');
      $('runtime-logs-view').textContent = data.text || '（暂无 Python 桥接日志）';
    } catch (err) {
      toast(err.message);
    }
  });

  // Directory Picker
  $('project-directory').addEventListener('click', openDirectoryPicker);
  $('btn-dir-jump').addEventListener('click', () => loadDirectoryListing($('dir-manual-input').value.trim()));
  $('btn-dir-up').addEventListener('click', e => loadDirectoryListing(e.currentTarget.dataset.parent || ''));
  $('btn-dir-confirm').addEventListener('click', async () => {
    const chosen = $('dir-manual-input').value.trim() || state.dirPickerCurrent;
    if (!chosen) return;
    state.draftCwd = chosen;
    if (state.current?.source === 'sdk') {
      try {
        const res = await api(endpoint(`/sessions/${encodeURIComponent(state.current.id)}`), {
          method: 'PATCH',
          body: { cwd: chosen },
        });
        state.currentDetail.session = res.session;
        paintHudAndDeck();
      } catch (err) {
        toast(err.message);
      }
    } else {
      updateComposerCwdDisplay(chosen);
    }
    $('dir-dialog').close();
  });

  // Desktop Dispatch Form
  $('desktop-dispatch-form').addEventListener('submit', async e => {
    e.preventDefault();
    const promptText = $('desk-prompt').value.trim();
    if (!promptText) return;
    try {
      const tags = $('desk-tags').value
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      const res = await api(endpoint('/desktop/conversations'), {
        method: 'POST',
        body: {
          title: $('desk-title').value.trim(),
          model: $('desk-model').value,
          tags,
          promptText,
        },
      });
      $('desktop-dispatch-form').reset();
      $('desktop-dispatch-dialog').close();
      await refreshConversationsList();
      await openConversation('desktop', res.conversation.id);
      toast(res.warning || '已发送到桌面端，正在同步记录。');
    } catch (err) {
      toast(err.message);
    }
  });
}

async function bootstrap() {
  bindEvents();
  sidebarResize($('sidebar'), {storageKey: 'agy-sidebar-width'});
  mountMobileSidebarShortcut({toggle: () => sidebar.toggle(), settings: $('runtime-section'), notice: toast, storageKey: 'agy-mobile-sidebar-shortcut'});
  for (const id of ['composer-engine','composer-model','composer-thinking','composer-access','composer-approval']) animatedSelect($(id));
  mountDetailsMenu(document.querySelector('.thread-menu'));
  mountDetailsMenu(document.querySelector('.agent-attachments'), {placement:'above'});
  for (const control of document.querySelectorAll('[data-agent-management]')) control.hidden = !managementPath;
  $('btn-attach-hub').hidden = !uploadsPicker;

  const authInfo = await api(authStatusPath);
  if (!authInfo.authenticated) {
    location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);
    return;
  }
  state.csrf = authInfo.csrf || '';

  const [caps, projNotices] = await Promise.all([
    api(endpoint('/capabilities')),
    api(endpoint('/project-notifications')),
  ]);
  state.capabilities = caps;
  applyProjectNotifications(projNotices);

  await refreshConversationsList();

  // Populate engine and model selects
  const initialEngine = caps.defaultEngine === 'cli' ? 'cli' : 'sdk';
  $('composer-engine').value = initialEngine;
  applyEngineUi(initialEngine === 'cli' ? undefined : state.provider?.defaultModel);
  if (state.provider?.thinkingLevel) {
    $('composer-thinking').value = state.provider.thinkingLevel;
  }

  // Default draft cwd from existing sessions or fallback
  state.draftCwd = state.sdkSessions[0]?.cwd || caps.defaultCwd || '';
  updateComposerCwdDisplay(state.draftCwd);

  const initialTarget = readInitialRouteFromUrl();
  if (initialTarget) {
    await openConversation(initialTarget.source, initialTarget.id);
  } else {
    paintHudAndDeck();
  }

  delete document.body.dataset.booting;
  for (const node of document.querySelectorAll('.chat-header, .composer-wrap')) node.inert = false;
  sidebar.sync();
  paintLoad(bootBanner, '');
  connectSse();
}

bootstrap().catch(err => {
  paintLoad(bootBanner, '页面加载失败 · '+err.message, {retry: () => location.reload()});
});
