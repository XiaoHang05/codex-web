import {
  formatCompactTokens,
  formatRelativeTime,
  formatShortBytes,
  renderMarkdownToElement,
} from './markdown.js';
import {animateDisclosure, userMetadata} from '../../message-ui.js';
import {sidebarIcon} from '../../sidebar-actions.js';

// Plain-language labels only; no decorative prefixes.

export function summarizeToolTarget(name, args = {}) {
  if (!args || typeof args !== 'object') return '';
  if (args.toolSummary) return String(args.toolSummary);
  if (args.CommandLine || args.command) return String(args.CommandLine || args.command).slice(0, 110);
  if (args.Path || args.path || args.file_path || args.DirectoryPath) {
    return String(args.Path || args.path || args.file_path || args.DirectoryPath);
  }
  if (args.query || args.Query) return `查询: ${String(args.query || args.Query).slice(0, 90)}`;
  if (args.focus) return String(args.focus);
  if (args.Role || args.Prompt) return String(args.Role || args.Prompt).slice(0, 90);
  const keys = Object.keys(args);
  if (!keys.length) return '';
  return `${keys[0]}: ${String(args[keys[0]]).slice(0, 80)}`;
}

export function buildThoughtSegment(seg, isStreaming = false) {
  const details = document.createElement('details');
  details.className = 'thought-pod' + (isStreaming ? ' is-streaming' : '');
  details.dataset.segmentId = seg.id || '';
  if (isStreaming) details.open = true;

  const summary = document.createElement('summary');
  const dot = document.createElement('span');
  dot.className = 'thought-pulse';
  const title = document.createElement('span');
  title.textContent = isStreaming ? '思考中…' : '思考过程';
  const meta = document.createElement('span');
  meta.className = 'thought-meta';
  meta.textContent = `${(seg.text || '').length} 字`;
  summary.append(dot, title, meta);

  const body = document.createElement('div');
  body.className = 'thought-body';
  body.textContent = seg.text || '';

  details.append(summary, body);
  return details;
}

export function buildToolSegment(seg) {
  const details = document.createElement('details');
  details.className = 'tool-pod';
  details.dataset.toolId = seg.id || '';

  const summary = document.createElement('summary');
  const pill = document.createElement('span');
  pill.className = 'tool-name-pill';
  pill.textContent = seg.name || 'tool';

  const target = document.createElement('span');
  target.className = 'tool-target-summary';
  target.textContent = summarizeToolTarget(seg.name, seg.args) || '展开查看参数与输出';

  const statusTag = document.createElement('span');
  statusTag.className = 'tool-state-tag';
  const st = seg.status || 'done';
  statusTag.dataset.status = st;
  statusTag.textContent = st === 'running' ? '执行中' : st === 'error' ? '异常' : st === 'cancelled' ? '已取消' : '完成';

  summary.append(pill, target, statusTag);

  const body = document.createElement('div');
  body.className = 'tool-details-body';

  if (seg.args && Object.keys(seg.args).length > 0) {
    const inBlock = document.createElement('div');
    inBlock.className = 'tool-io-block';
    const inLabel = document.createElement('strong');
    inLabel.textContent = '参数';
    const inPre = document.createElement('pre');
    inPre.textContent = JSON.stringify(seg.args, null, 2);
    inBlock.append(inLabel, inPre);
    body.append(inBlock);
  }

  const outBlock = document.createElement('div');
  outBlock.className = 'tool-io-block';
  const outLabel = document.createElement('strong');
  outLabel.textContent = '输出';
  const outPre = document.createElement('pre');
  outPre.className = 'tool-output-pre';
  outPre.textContent = seg.output != null ? String(seg.output) : st === 'running' ? '等待工具返回…' : '（无文本输出）';
  outBlock.append(outLabel, outPre);
  body.append(outBlock);

  details.append(summary, body);
  return details;
}

export function buildApprovalCard(approval, onResolve) {
  const card = document.createElement('div');
  card.className = 'airlock-card';
  card.dataset.approvalId = approval.requestId;

  const head = document.createElement('div');
  head.className = 'airlock-head';
  const badge = document.createElement('span');
  badge.className = 'airlock-badge';
  badge.textContent = '等待审批';
  const toolLabel = document.createElement('code');
  toolLabel.textContent = approval.toolName;
  head.append(badge, toolLabel);

  const sum = document.createElement('p');
  sum.className = 'airlock-summary';
  sum.textContent = approval.summary || `请求执行工具 ${approval.toolName}`;

  card.append(head, sum);

  if (approval.reason) {
    const reason = document.createElement('p');
    reason.className = 'muted-hint';
    reason.textContent = `策略说明：${approval.reason}`;
    card.append(reason);
  }

  const argsPre = document.createElement('pre');
  argsPre.className = 'airlock-args';
  argsPre.textContent = JSON.stringify(approval.args || {}, null, 2);
  card.append(argsPre);

  const actions = document.createElement('div');
  actions.className = 'airlock-actions';

  const mkBtn = (label, cls, payload) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.textContent = label;
    btn.addEventListener('click', async () => {
      for (const b of actions.querySelectorAll('button')) b.disabled = true;
      await onResolve(approval.requestId, payload, card);
    });
    return btn;
  };

  actions.append(
    mkBtn('允许一次', 'btn-primary-sm', { allow: true, rememberSession: false }),
    mkBtn('本会话都允许', 'btn-secondary-sm', { allow: true, rememberSession: true }),
    mkBtn('拒绝', 'btn-secondary-sm is-danger-text', { allow: false, rememberSession: false })
  );
  card.append(actions);
  return card;
}

export function buildQuestionCard(qItem, onSubmit) {
  const card = document.createElement('div');
  card.className = 'airlock-card';
  card.dataset.questionId = qItem.requestId;

  const head = document.createElement('div');
  head.className = 'airlock-head';
  const badge = document.createElement('span');
  badge.className = 'airlock-badge';
  badge.textContent = '需要你的选择';
  head.append(badge);
  card.append(head);

  const blocks = [];
  for (const [idx, q] of (qItem.questions || []).entries()) {
    const block = document.createElement('div');
    block.className = 'question-block';
    const prompt = document.createElement('p');
    prompt.textContent = `${idx + 1}. ${q.question}`;
    block.append(prompt);

    const optWrap = document.createElement('div');
    optWrap.className = 'question-options';
    const inputType = q.isMultiSelect ? 'checkbox' : 'radio';
    const groupName = `${qItem.requestId}_q_${idx}`;

    for (const opt of q.options || []) {
      const label = document.createElement('label');
      label.className = 'question-opt-label';
      const input = document.createElement('input');
      input.type = inputType;
      input.name = groupName;
      input.value = opt.id;
      const span = document.createElement('span');
      span.textContent = opt.text;
      label.append(input, span);
      optWrap.append(label);
    }
    block.append(optWrap);

    const free = document.createElement('input');
    free.type = 'text';
    free.className = 'question-freeform';
    free.placeholder = '或输入补充回答（可选）';
    block.append(free);

    blocks.push({ block, optWrap, free });
    card.append(block);
  }

  const actions = document.createElement('div');
  actions.className = 'airlock-actions';

  const submitBtn = document.createElement('button');
  submitBtn.type = 'button';
  submitBtn.className = 'btn-primary-sm';
  submitBtn.textContent = '提交回答';
  submitBtn.addEventListener('click', async () => {
    submitBtn.disabled = true;
    const responses = blocks.map(({ optWrap, free }) => {
      const selectedOptionIds = [...optWrap.querySelectorAll('input:checked')].map(el => el.value);
      const freeformResponse = free.value.trim() || null;
      return {
        selectedOptionIds,
        freeformResponse,
        skipped: selectedOptionIds.length === 0 && !freeformResponse,
      };
    });
    await onSubmit(qItem.requestId, { cancelled: false, responses }, card);
  });

  const skipBtn = document.createElement('button');
  skipBtn.type = 'button';
  skipBtn.className = 'btn-secondary-sm';
  skipBtn.textContent = '跳过提问';
  skipBtn.addEventListener('click', async () => {
    skipBtn.disabled = true;
    await onSubmit(qItem.requestId, { cancelled: true, responses: [] }, card);
  });

  actions.append(submitBtn, skipBtn);
  card.append(actions);
  return card;
}

export function buildTurnBlock(turn, { source = 'sdk', onResolveApproval, onResolveQuestion, pendingApprovals = [], pendingQuestions = [] } = {}) {
  const article = document.createElement('article');
  article.className =
    'turn-block' +
    (source === 'desktop' || turn.importedFromDesktop ? ' is-desktop-turn' : '') +
    (turn.status === 'running' ? ' is-running' : '');
  article.dataset.turnId = turn.id || '';
  if (typeof turn.stepIndex === 'number') {
    article.id = `step-anchor-${turn.stepIndex}`;
  }

  // User Command
  if (turn.userText || (turn.attachments && turn.attachments.length)) {
    const userCard = document.createElement('div');
    userCard.className = 'message user';
    if (turn.userText) {
      const body = document.createElement('div');
      body.className = 'user-command-text';
      body.textContent = turn.userText;
      userCard.append(body);
    }

    if (Array.isArray(turn.attachments) && turn.attachments.length) {
      const attRow = document.createElement('div');
      attRow.className = 'user-attachments';
      for (const att of turn.attachments) {
        const chip = document.createElement('span');
        chip.className = 'att-badge';
        chip.textContent = `${att.name} (${formatShortBytes(att.size)})`;
        attRow.append(chip);
      }
      userCard.append(attRow);
    }
    userMetadata(userCard, {_sentAt:turn.createdAt}, turn.userText || '');
    article.append(userCard);
  }

  // Segments container
  const segmentsWrap = document.createElement('div');
  segmentsWrap.className = 'turn-segments';
  segmentsWrap.style.display = 'flex';
  segmentsWrap.style.flexDirection = 'column';
  segmentsWrap.style.gap = '10px';

  for (const seg of turn.segments || []) {
    if (seg.kind === 'thought') {
      segmentsWrap.append(buildThoughtSegment(seg, turn.status === 'running'));
    } else if (seg.kind === 'tool') {
      segmentsWrap.append(buildToolSegment(seg));
    } else if (seg.kind === 'text') {
      const prose = document.createElement('div');
      prose.className = 'message assistant-prose';
      prose.dataset.segmentId = seg.id || '';
      renderMarkdownToElement(prose, seg.text || '');
      segmentsWrap.append(prose);
    }
  }
  article.append(segmentsWrap);

  // Active Gateways (Approvals / Questions)
  const gatewaysWrap = document.createElement('div');
  gatewaysWrap.className = 'turn-gateways';
  gatewaysWrap.style.display = 'flex';
  gatewaysWrap.style.flexDirection = 'column';
  gatewaysWrap.style.gap = '10px';
  for (const apr of pendingApprovals) {
    if (!apr.turnId || apr.turnId === turn.id) {
      gatewaysWrap.append(buildApprovalCard(apr, onResolveApproval));
    }
  }
  for (const qst of pendingQuestions) {
    if (!qst.turnId || qst.turnId === turn.id) {
      gatewaysWrap.append(buildQuestionCard(qst, onResolveQuestion));
    }
  }
  article.append(gatewaysWrap);

  // Error or Cancelled status
  if (turn.status === 'failed' && turn.error) {
    const errDiv = document.createElement('div');
    errDiv.className = 'turn-error-banner';
    errDiv.textContent = `执行失败：${turn.error}`;
    article.append(errDiv);
  } else if (turn.status === 'cancelled') {
    const cancelDiv = document.createElement('div');
    cancelDiv.className = 'turn-foot-telemetry';
    cancelDiv.textContent = '本轮已停止';
    article.append(cancelDiv);
  }

  // Turn Telemetry Footnote
  const u = turn.usage;
  if (u && (u.inputTokens || u.outputTokens || u.cacheReadTokens)) {
    const foot = document.createElement('div');
    foot.className = 'turn-foot-telemetry';
    foot.textContent = `${turn.model || ''} · IN ${formatCompactTokens(u.inputTokens)} · CACHE ${formatCompactTokens(u.cacheReadTokens)} · OUT ${formatCompactTokens(u.outputTokens)}`;
    article.append(foot);
  }

  return article;
}

export function renderSessionTree(container, {
  sdkSessions = [],
  desktopConversations = [],
  filter = 'all',
  search = '',
  selectedKey = '',
  projectNotices = {},
  onSelect,
  onToggleProjectBell,
  expandedProjects,
}) {
  container.replaceChildren();
  const q = search.trim().toLowerCase();

  const merged = [];
  if (filter === 'all' || filter === 'sdk') {
    for (const s of sdkSessions) merged.push({ ...s, source: 'sdk', navKey: `sdk:${s.id}` });
  }
  if (filter === 'all' || filter === 'desktop') {
    for (const c of desktopConversations) merged.push({ ...c, source: 'desktop', navKey: `desktop:${c.id}` });
  }

  const filtered = merged.filter(item => {
    if (!q) return true;
    const hay = `${item.title || ''} ${item.summary || ''} ${item.cwd || ''} ${(item.tags || []).join(' ')}`.toLowerCase();
    return hay.includes(q);
  });

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'rail-placeholder';
    empty.textContent = q ? '没有匹配的会话' : '暂无会话';
    container.append(empty);
    return;
  }

  // Group 1: Pinned or Starred
  const highlights = filtered.filter(i => i.pinned || i.starred);
  const rest = filtered.filter(i => !i.pinned && !i.starred);

  const renderRow = item => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'thread';
    if (item.navKey === selectedKey) btn.setAttribute('aria-current', 'true');

    const orb = document.createElement('span');
    orb.className = 'session-orb' + (item.running ? ' is-running' : '');
    orb.dataset.source = item.source;

    const title = document.createElement('span');
    title.className = 'session-item-title';
    title.append(orb, document.createTextNode((item.starred ? '★ ' : '') + (item.title || '未命名会话')));

    const meta = document.createElement('small');
    meta.className = 'session-item-meta';

    const tag = document.createElement('span');
    tag.className = 'tiny-pill';
    tag.textContent = item.source === 'desktop' ? '桌面' : item.engine === 'cli' ? 'CLI' : 'SDK';
    meta.append(tag);

    if (item.pendingApprovalCount || item.pendingQuestionCount) {
      const alertPill = document.createElement('span');
      alertPill.className = 'tiny-pill is-alert';
      alertPill.textContent = '待确认';
      meta.append(alertPill);
    } else if (item.running) {
      const runPill = document.createElement('span');
      runPill.className = 'tiny-pill';
      runPill.textContent = '运行中';
      meta.append(runPill);
    }

    const time = document.createElement('span');
    time.textContent = formatRelativeTime(item.updatedAt);
    meta.append(time);

    btn.append(title, meta);
    btn.addEventListener('click', () => onSelect(item));
    return btn;
  };

  const groups = new Map();
  for (const item of rest) {
    const rawCwd = String(item.cwd || '').trim().replace(/[\\/]+$/, '');
    const key = rawCwd ? rawCwd.toLowerCase() : item.source === 'desktop' ? '__desktop_hub__' : '__default__';
    const label = rawCwd
      ? rawCwd.split(/[\\/]/).at(-1) || rawCwd
      : item.source === 'desktop'
        ? '桌面会话'
        : '默认工作区';
    if (!groups.has(key)) groups.set(key, { key, cwd: rawCwd, label, items: [] });
    groups.get(key).items.push(item);
  }

  const pinned = {key:'', label:'置顶与星标', items:highlights};
  for (const grpData of highlights.length ? [pinned, ...groups.values()] : groups.values()) {
    const grp = document.createElement('details');
    grp.className = 'project';
    grp.dataset.project = grpData.key;
    grp.open = !!q || expandedProjects.get(grpData.key) !== false;
    const hdr = document.createElement('summary');
    const folder = document.createElement('span');
    folder.className = 'project-chevron';
    folder.innerHTML = sidebarIcon('folder');
    hdr.append(folder);

    const titleSpan = document.createElement('span');
    titleSpan.className = 'project-group-title';
    titleSpan.title = grpData.cwd || grpData.label;
    titleSpan.textContent = `${grpData.label} (${grpData.items.length})`;
    hdr.append(titleSpan);

    if (grpData.cwd) {
      const pNotice = projectNotices[grpData.key];
      const enabled = pNotice ? pNotice.enabled !== false : true;
      const bell = document.createElement('button');
      bell.type = 'button';
      bell.className = 'sidebar-project-notification';
      bell.setAttribute('aria-label', grpData.label + ' 项目通知');
      bell.setAttribute('role', 'switch');
      bell.setAttribute('aria-checked', String(enabled));
      bell.title = enabled ? '该项目通知已开启（点击静音）' : '该项目通知已静音（点击开启）';
      bell.innerHTML = sidebarIcon(enabled ? 'bell' : 'bellOff');
      bell.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        onToggleProjectBell(grpData.key, grpData.cwd, !enabled);
      });
      hdr.append(bell);
    }

    const body = document.createElement('div');
    body.className = 'project-body';
    for (const item of grpData.items) body.append(renderRow(item));
    grp.append(hdr, body);
    animateDisclosure(grp, body);
    grp.addEventListener('toggle', () => {
      if (!q && grp.isConnected) expandedProjects.set(grpData.key, grp.open);
    });
    container.append(grp);
  }
}
