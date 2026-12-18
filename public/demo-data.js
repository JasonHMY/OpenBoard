// Self-contained synthetic dataset and in-memory backend for OpenBoard's login-free /demo showcase.
// Zero network writes, zero database mutations, zero real session reads.

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;

function isoOffset(minutesAgo) {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString();
}

function buildInitialAudit() {
  const actions = [
    ['agent:claude-code', 'write_card', 'api-server', 'oauth-rollout', { state: 'you', version: 4 }],
    ['agent:codex-worker', 'write_card', 'web-app', 'release-report', { state: 'done', look: true, version: 3 }],
    ['agent:openbot-ops', 'write_card', 'infra-ops', 'canary-check', { state: 'stopped', version: 2 }],
    ['agent:claude-code', 'write_card', 'api-server', 'queue-retries', { state: 'doing', version: 5 }],
    ['owner', 'reply', 'web-app', 'dark-contrast', { option: 'Ship v2 tokens' }],
    ['agent:codex-worker', 'ack_replies', 'web-app', 'dark-contrast', { receipt: 'delivered' }],
  ];
  const entries = [];
  for (let i = 0; i < 105; i += 1) {
    const id = 1050 - i;
    const [actor, action, project, target, detail] = actions[i % actions.length];
    entries.push({
      id,
      id_str: String(id),
      at: isoOffset(5 + i * 11),
      actor,
      action,
      project,
      target: i < 6 ? target : `${target}-r${105 - i}`,
      detail,
    });
  }
  return entries;
}

function buildInitialState() {
  return {
    tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    preview_origins: [],
    projects: [
      { name: 'api-server', display_name: 'API Server', sort_order: 1, in_others: false, hidden: false, created_at: isoOffset(4200) },
      { name: 'web-app', display_name: 'Web App', sort_order: 2, in_others: false, hidden: false, created_at: isoOffset(4100) },
      { name: 'cli-tools', display_name: 'CLI Tools', sort_order: 3, in_others: false, hidden: false, created_at: isoOffset(3900) },
      { name: 'infra-ops', display_name: 'Infra Ops', sort_order: 4, in_others: true, hidden: false, created_at: isoOffset(3800) },
    ],
    agents: [
      {
        id: 'claude-code',
        label: 'Claude Code',
        kind: 'claude-code',
        channel: 'pull',
        permissions: { v: 1, projects: '*', actions: '*' },
        last_seen_at: isoOffset(1),
        revoked_at: null,
      },
      {
        id: 'codex-worker',
        label: 'Codex',
        kind: 'codex',
        channel: 'pull',
        permissions: { v: 1, projects: ['api-server', 'web-app', 'cli-tools'], actions: '*' },
        last_seen_at: isoOffset(2),
        revoked_at: null,
      },
      {
        id: 'openbot-ops',
        label: 'OpenBot',
        kind: 'openbot',
        channel: 'pull',
        permissions: { v: 1, projects: ['infra-ops', 'api-server'], actions: ['read_card', 'write_card', 'ask_owner', 'fetch_replies', 'ack_replies'] },
        last_seen_at: isoOffset(4),
        revoked_at: null,
      },
      {
        id: 'legacy-bot',
        label: 'Legacy Runner',
        kind: 'generic',
        channel: 'pull',
        permissions: { v: 1, projects: ['cli-tools'], actions: ['read_card'] },
        last_seen_at: isoOffset(1440),
        revoked_at: isoOffset(720),
      },
    ],
    cards: [
      {
        project: 'api-server',
        key: 'oauth-rollout',
        title: 'Approve OAuth refresh-token rotation window',
        state: 'you',
        holder: 'claude-code',
        version: 4,
        body: [
          'Dual-signing soak test passed across staging with zero invalidations.',
          'Progress: 4/5 rollout gates complete',
          '| Check | Result |',
          '| --- | --- |',
          '| Token replay guard | [done] verified |',
          '| Mobile session refresh | [done] 99.98% ok |',
          '| Production switch | [needs you] awaiting window |',
        ].join('\n'),
        ask: 'Switch production signing keys at 14:00 today or hold for Monday morning?',
        suggest: 'Approve 14:00 window (low traffic, instant rollback ready)',
        options: ['Approve 14:00 window', 'Hold for Monday'],
        steps: null,
        due_at: isoOffset(-45),
        look: false,
        seen_at: null,
        answered_at: null,
        last_answer: null,
        preview_url: null,
        updated_at: isoOffset(6),
        updated_by: 'agent:claude-code',
      },
      {
        project: 'web-app',
        key: 'release-window',
        title: 'Confirm public npm release tag for v0.2.0',
        state: 'you',
        holder: 'codex-worker',
        version: 2,
        body: 'All 126 SQLite and PostgreSQL parity tests passed with clean tarball manifest.',
        ask: 'Publish openboard-ai v0.2.0 now or keep as release candidate?',
        suggest: 'Tag v0.2.0-rc.1 first for 24h smoke testing',
        options: ['Tag v0.2.0-rc.1', 'Publish v0.2.0 now'],
        steps: null,
        due_at: isoOffset(-120),
        look: false,
        seen_at: null,
        answered_at: null,
        last_answer: null,
        preview_url: null,
        updated_at: isoOffset(12),
        updated_by: 'agent:codex-worker',
      },
      {
        project: 'web-app',
        key: 'release-report',
        title: 'v2.4 Motion & Contrast Verification Report',
        state: 'done',
        holder: 'codex-worker',
        version: 3,
        body: '[done] Verified WCAG AA contrast across light, dark, and manual overrides with zero CSP violations.',
        ask: null,
        suggest: null,
        options: null,
        steps: null,
        due_at: null,
        look: true,
        seen_at: null,
        answered_at: null,
        last_answer: null,
        preview_url: '/demo-preview.html',
        updated_at: isoOffset(18),
        updated_by: 'agent:codex-worker',
      },
      {
        project: 'infra-ops',
        key: 'canary-check',
        title: 'Canary health probe timeout on EU edge node',
        state: 'stopped',
        holder: 'openbot-ops',
        version: 2,
        body: 'Waiting for upstream TLS certificate rotation to propagate on edge-eu-2.',
        ask: null,
        suggest: null,
        options: null,
        steps: [
          { name: 'Drain edge-eu-2 traffic', status: 'done' },
          { name: 'Verify renewed leaf cert', status: 'stop', why: 'Upstream DNS propagation pending' },
          { name: 'Restore weighted routing', status: 'todo' },
        ],
        due_at: isoOffset(-90),
        look: false,
        seen_at: null,
        answered_at: null,
        last_answer: null,
        preview_url: null,
        updated_at: isoOffset(25),
        updated_by: 'agent:openbot-ops',
      },
      {
        project: 'api-server',
        key: 'queue-retries',
        title: 'Implement jittered exponential backoff for webhook relay',
        state: 'doing',
        holder: 'claude-code',
        version: 5,
        body: 'Adding deterministic jitter bounds and crash-safe retry state persistence.',
        ask: null,
        suggest: null,
        options: null,
        steps: [
          { name: 'State schema & bounds', status: 'done' },
          { name: 'Retry scheduler & flock tests', status: 'doing' },
          { name: 'Chaos disconnect soak', status: 'todo' },
        ],
        due_at: isoOffset(-180),
        look: false,
        seen_at: null,
        answered_at: null,
        last_answer: null,
        preview_url: null,
        updated_at: isoOffset(9),
        updated_by: 'agent:claude-code',
      },
      {
        project: 'cli-tools',
        key: 'sqlite-vacuum',
        title: 'Add WAL checkpoint verification on local uninstall',
        state: 'doing',
        holder: 'codex-worker',
        version: 2,
        body: '```sh\n./bin/board doctor --json\n```',
        ask: null,
        suggest: null,
        options: null,
        steps: [
          { name: 'Checkpoint WAL before Trash move', status: 'done' },
          { name: 'Cross-volume fallback test', status: 'doing' },
        ],
        due_at: null,
        look: false,
        seen_at: null,
        answered_at: null,
        last_answer: null,
        preview_url: null,
        updated_at: isoOffset(31),
        updated_by: 'agent:codex-worker',
      },
      {
        project: 'cli-tools',
        key: 'preset-audit',
        title: 'Verify zero-write detect matrix across Linux containers',
        state: 'queued',
        holder: 'codex-worker',
        version: 1,
        body: 'Queued behind sqlite-vacuum completion.',
        ask: null,
        suggest: null,
        options: null,
        steps: null,
        due_at: null,
        look: false,
        seen_at: null,
        answered_at: null,
        last_answer: null,
        preview_url: null,
        updated_at: isoOffset(44),
        updated_by: 'agent:codex-worker',
      },
      {
        project: 'web-app',
        key: 'dark-contrast',
        title: 'Audit dark-mode hairline and specular rim tokens',
        state: 'waiting',
        holder: 'codex-worker',
        version: 3,
        body: 'Applying approved semantic token mappings across dialogs and drawers.',
        ask: null,
        suggest: null,
        options: null,
        steps: null,
        due_at: null,
        look: false,
        seen_at: null,
        answered_at: isoOffset(52),
        last_answer: 'Ship v2 tokens',
        preview_url: null,
        updated_at: isoOffset(50),
        updated_by: 'agent:codex-worker',
      },
      {
        project: 'api-server',
        key: 'rate-limit-buckets',
        title: 'Separate per-agent and bad-token rate-limit buckets',
        state: 'done',
        holder: 'claude-code',
        version: 4,
        body: '[done] Verified isolation under synthetic Docker NAT bursts.',
        ask: null,
        suggest: null,
        options: null,
        steps: null,
        due_at: null,
        look: false,
        seen_at: isoOffset(180),
        answered_at: null,
        last_answer: null,
        preview_url: null,
        updated_at: isoOffset(190),
        updated_by: 'agent:claude-code',
      },
      {
        project: 'cli-tools',
        key: 'symlink-launcher',
        title: 'Resolve chained relative symlinks in npm global installs',
        state: 'done',
        holder: 'codex-worker',
        version: 2,
        body: '[done] Verified with spaces in prefix path and zero node_modules.',
        ask: null,
        suggest: null,
        options: null,
        steps: null,
        due_at: null,
        look: false,
        seen_at: isoOffset(240),
        answered_at: null,
        last_answer: null,
        preview_url: null,
        updated_at: isoOffset(260),
        updated_by: 'agent:codex-worker',
      },
    ],
    questions: [
      {
        id: 501,
        id_str: '501',
        source: 'card_you',
        card_id: 1,
        agent_id: 'claude-code',
        agent_label: 'Claude Code',
        project: 'api-server',
        key: 'oauth-rollout',
        body: 'Switch production signing keys at 14:00 today or hold for Monday morning?',
        suggest: 'Approve 14:00 window (low traffic, instant rollback ready)',
        options: ['Approve 14:00 window', 'Hold for Monday'],
        created_at: isoOffset(6),
      },
      {
        id: 502,
        id_str: '502',
        source: 'card_you',
        card_id: 2,
        agent_id: 'codex-worker',
        agent_label: 'Codex',
        project: 'web-app',
        key: 'release-window',
        body: 'Publish openboard-ai v0.2.0 now or keep as release candidate?',
        suggest: 'Tag v0.2.0-rc.1 first for 24h smoke testing',
        options: ['Tag v0.2.0-rc.1', 'Publish v0.2.0 now'],
        created_at: isoOffset(12),
      },
    ],
    answered: [
      {
        id: 498,
        id_str: '498',
        agent_id: 'codex-worker',
        project: 'web-app',
        key: 'dark-contrast',
        body: 'Use semantic tokens for all status badges and drop hardcoded overrides?',
        created_at: isoOffset(65),
        reply_id: 499,
        reply: 'Ship v2 tokens',
        fetched_at: isoOffset(51),
        receipt: 'delivered',
        refusal: null,
        withdrawn_at: null,
        reply_withdrawn_at: null,
      },
    ],
    open_tasks: [
      {
        id: 701,
        id_str: '701',
        agent_id: 'claude-code',
        project: 'api-server',
        key: 'queue-retries',
        body: 'Verify zero duplicate deliveries after mid-flight SIGKILL restart.',
        status: 'queued',
        created_at: isoOffset(14),
      },
    ],
    audit: buildInitialAudit(),
    nextId: 2000,
  };
}

export function createDemoStore({ latencyMs = 60 } = {}) {
  const db = buildInitialState();

  const wait = () => (latencyMs > 0 ? new Promise((r) => setTimeout(r, latencyMs)) : Promise.resolve());

  const recordAudit = (actor, action, project, target, detail) => {
    const id = ++db.nextId;
    db.audit.unshift({
      id,
      id_str: String(id),
      at: new Date().toISOString(),
      actor,
      action,
      project: project || null,
      target: target || null,
      detail: detail || {},
    });
  };

  async function handle(pathname, body) {
    const url = new URL(pathname, 'http://demo.invalid');
    const p = url.pathname;

    if (p === '/owner/state' && body === undefined) {
      const sortedProjects = [...db.projects].sort((a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));
      return {
        status: 200,
        data: {
          tz: db.tz,
          preview_origins: [],
          projects: structuredClone(sortedProjects),
          cards: structuredClone(db.cards),
          questions: structuredClone(db.questions),
          answered: structuredClone(db.answered),
          open_tasks: structuredClone(db.open_tasks),
          open_tasks_total: db.open_tasks.length,
          has_more_open_tasks: false,
          open_tasks_next_after: null,
          agents: structuredClone(db.agents),
        },
      };
    }

    if (p === '/owner/audit' && body === undefined) {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 200);
      const beforeRaw = url.searchParams.get('before');
      const beforeId = beforeRaw ? Number(beforeRaw) : null;
      const filtered = beforeId && Number.isFinite(beforeId)
        ? db.audit.filter((e) => e.id < beforeId)
        : db.audit;
      return {
        status: 200,
        data: { entries: structuredClone(filtered.slice(0, limit)) },
      };
    }

    await wait();

    if (p === '/owner/reply') {
      const qId = String(body?.question_id ?? '');
      const idx = db.questions.findIndex((q) => q.id_str === qId);
      if (idx < 0) return { status: 404, data: { error: 'not_found', message: 'Question already answered' } };
      const answer = typeof body?.option === 'string' && body.option.trim()
        ? body.option.trim()
        : String(body?.text ?? '').trim();
      if (!answer) return { status: 400, data: { error: 'invalid_input', message: 'Empty reply' } };
      const [q] = db.questions.splice(idx, 1);
      const replyId = ++db.nextId;
      const nowIso = new Date().toISOString();
      db.answered.unshift({
        id: q.id,
        id_str: q.id_str,
        agent_id: q.agent_id,
        project: q.project,
        key: q.key,
        body: q.body,
        created_at: q.created_at,
        reply_id: replyId,
        reply: answer,
        fetched_at: nowIso,
        receipt: 'delivered',
        refusal: null,
        withdrawn_at: null,
        reply_withdrawn_at: null,
      });
      if (q.source === 'card_you' && q.key) {
        const card = db.cards.find((c) => c.project === q.project && c.key === q.key);
        if (card) {
          card.state = 'waiting';
          card.last_answer = answer;
          card.answered_at = nowIso;
          card.updated_at = nowIso;
          card.version += 1;
        }
      }
      recordAudit('owner', 'reply', q.project, q.key || q.id_str, { answer });
      return { status: 200, data: { ok: true, reply_id_str: String(replyId) } };
    }

    if (p === '/owner/seen') {
      const card = db.cards.find((c) => c.project === body?.project && c.key === body?.key);
      if (!card) return { status: 404, data: { error: 'not_found' } };
      card.seen_at = new Date().toISOString();
      card.updated_at = card.seen_at;
      recordAudit('owner', 'seen', card.project, card.key, { seen: true });
      return { status: 200, data: { ok: true } };
    }

    if (p === '/owner/task') {
      const project = String(body?.project ?? '');
      const agentId = String(body?.agent_id ?? '');
      const text = String(body?.text ?? '').trim();
      if (!project || !agentId || !text) {
        return { status: 400, data: { error: 'invalid_input', message: 'Missing task fields' } };
      }
      const id = ++db.nextId;
      db.open_tasks.unshift({
        id,
        id_str: String(id),
        agent_id: agentId,
        project,
        key: null,
        body: text,
        status: 'queued',
        created_at: new Date().toISOString(),
      });
      recordAudit('owner', 'task', project, agentId, { task_id: id });
      return { status: 200, data: { ok: true, task_id_str: String(id) } };
    }

    if (p === '/owner/task/withdraw') {
      const idStr = String(body?.task_id ?? '');
      const idx = db.open_tasks.findIndex((tk) => tk.id_str === idStr);
      if (idx < 0) return { status: 404, data: { error: 'not_found' } };
      const [removed] = db.open_tasks.splice(idx, 1);
      recordAudit('owner', 'task_withdraw', removed.project, removed.id_str, {});
      return { status: 200, data: { ok: true } };
    }

    if (p === '/owner/task/retry') {
      const idStr = String(body?.task_id ?? '');
      const idx = db.open_tasks.findIndex((tk) => tk.id_str === idStr);
      if (idx < 0) return { status: 404, data: { error: 'not_found' } };
      const oldTask = db.open_tasks[idx];
      const nextAgent = String(body?.agent_id || oldTask.agent_id);
      const id = ++db.nextId;
      db.open_tasks.splice(idx, 1, {
        ...oldTask,
        id,
        id_str: String(id),
        agent_id: nextAgent,
        status: 'queued',
        created_at: new Date().toISOString(),
      });
      recordAudit('owner', 'task_retry', oldTask.project, String(id), { from: oldTask.id_str, agent_id: nextAgent });
      return { status: 200, data: { ok: true, task_id_str: String(id) } };
    }

    if (p === '/owner/projects') {
      const action = body?.action;
      if (action === 'add') {
        const name = String(body?.name ?? '').trim();
        if (!SLUG_RE.test(name)) {
          return { status: 400, data: { error: 'invalid_input', message: 'Invalid project slug' } };
        }
        if (db.projects.some((x) => x.name === name)) {
          return { status: 409, data: { error: 'already_exists', message: 'Project already exists' } };
        }
        const maxOrder = db.projects.reduce((m, x) => Math.max(m, x.sort_order), 0);
        db.projects.push({
          name,
          display_name: String(body?.display_name ?? '').trim() || null,
          sort_order: maxOrder + 1,
          in_others: false,
          hidden: false,
          created_at: new Date().toISOString(),
        });
        recordAudit('owner', 'project_add', name, name, {});
        return { status: 201, data: { ok: true } };
      }
      if (action === 'update') {
        const proj = db.projects.find((x) => x.name === body?.name);
        if (!proj) return { status: 404, data: { error: 'not_found' } };
        if (body.display_name !== undefined) proj.display_name = String(body.display_name).trim() || null;
        if (body.in_others !== undefined) proj.in_others = Boolean(body.in_others);
        if (body.hidden !== undefined) proj.hidden = Boolean(body.hidden);
        recordAudit('owner', 'project_update', proj.name, proj.name, {});
        return { status: 200, data: { ok: true } };
      }
      if (action === 'reorder' && Array.isArray(body?.order)) {
        body.order.forEach((name, idx) => {
          const proj = db.projects.find((x) => x.name === name);
          if (proj) proj.sort_order = idx + 1;
        });
        recordAudit('owner', 'project_reorder', null, null, { order: body.order });
        return { status: 200, data: { ok: true } };
      }
      return { status: 400, data: { error: 'invalid_input' } };
    }

    return { status: 404, data: { error: 'not_found' } };
  }

  return { handle };
}
