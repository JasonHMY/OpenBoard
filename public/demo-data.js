// Self-contained synthetic dataset and in-memory backend for OpenBoard's login-free /demo showcase.
// Zero network writes, zero database mutations, zero real session reads.

const PROJECT_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const CARD_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const CREDENTIAL = /wb[alsim]_[A-Za-z0-9_-]{43}/;

// Made-up models and numbers for the model speed page: [name, past day, past week, past month] tokens per second.
const DEMO_SPEEDS = [
  ['Aurora Mini', 212, 198.4, 191.7],
  ['Cobalt Coder', 96.3, 104, 101.2],
  ['Aurora Large', 58.1, 55.6, 54],
  ['Drift 7B', null, 31.5, 29.8],
  ['Lumen Preview', null, null, null],
];

function demoComputer(slot, index = 287) {
  const wave = Math.sin(index / 14 + slot);
  return { slot, name: slot === 1 ? 'Studio' : 'Build server',
    at: Math.floor(Date.now() / 1000) - (287 - index) * 300,
    cpu: Math.round(28 + 15 * wave + 10 * Math.cos(index * 0.7) + (index % 19 === 0 ? 32 : 0)),
    memory: Math.round(35 + 11 * slot + 8 * wave), disk: 24 + 12 * slot + Math.floor(index / 48) };
}

function demoSpeed() {
  const list = (column) => DEMO_SPEEDS.map((row) => ({ name: row[0], speed: row[column] }))
    .sort((a, b) => (b.speed ?? -1) - (a.speed ?? -1) || (a.name < b.name ? -1 : 1));
  return { at: isoOffset(25), periods: { day: list(1), week: list(2), month: list(3) } };
}

function isoOffset(minutesAgo) {
  return new Date(Date.now() - minutesAgo * 60_000).toISOString();
}

function parsePosInt(raw, { allowZero = false } = {}) {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) return null;
    return raw >= (allowZero ? 0 : 1) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!/^(0|[1-9][0-9]*)$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isSafeInteger(n)) return null;
  return n >= (allowZero ? 0 : 1) ? n : null;
}

function allows(rule, item) {
  return rule === '*' || (Array.isArray(rule) && rule.includes(item));
}

// The server's two switches (read and write), kept in memory for the demo: `actions` are the ones allowed for good,
// `until` holds a switch that is on for a limited time.
const SWITCHES = {
  read: ['list_projects', 'list_cards', 'search_cards', 'read_card', 'list_todos'],
  write: ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies', 'add_todo', 'edit_todo', 'complete_todo'],
};

function switchState(agent, name) {
  const until = agent.until?.[name];
  return {
    actions: SWITCHES[name].filter((a) => allows(agent.permissions.actions, a)),
    until: until && Date.parse(until) > Date.now() ? until : null,
  };
}

function describeSwitch(name, { actions, until }) {
  const on = Boolean(until) || actions.length === SWITCHES[name].length;
  return { on, partial: !on && actions.length > 0, until: until ?? null };
}

// One agent as the page gets it: what it may do now, and its two switches.
function agentView(agent) {
  const { until, ...rest } = agent;
  const access = {};
  const live = [];
  for (const [name, list] of Object.entries(SWITCHES)) {
    const state = switchState(agent, name);
    const shown = describeSwitch(name, state);
    access[name] = { ...shown, expired_at: !shown.on && until?.[name] ? until[name] : null };
    live.push(...(state.until ? list : state.actions));
  }
  const all = live.length === Object.values(SWITCHES).flat().length;
  return { ...rest, permissions: { v: 1, projects: agent.permissions.projects, actions: all ? '*' : live }, access };
}

function agentCanReceiveTask(agent, projectName) {
  if (!agent || agent.revoked_at) return false;
  const { projects, actions } = agentView(agent).permissions;
  return allows(projects, projectName) && allows(actions, 'fetch_replies') && allows(actions, 'ack_replies');
}

// The server's rule for handing over an unfetched reply (src/server.js), with its default reminder time.
const REPLY_REMINDER_MS = 120_000;

function canHoldCard(agent, projectName) {
  const { projects, actions } = agentView(agent).permissions;
  return allows(projects, projectName) && ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies'].every((a) => allows(actions, a));
}

function mapTask(t, agentsById) {
  const ag = agentsById.get(t.agent_id);
  return {
    id: t.id,
    id_str: String(t.id),
    agent_id: t.agent_id,
    agent_label: ag?.label ?? t.agent_label ?? t.agent_id,
    agent_revoked_at: ag?.revoked_at ?? t.agent_revoked_at ?? null,
    project: t.project,
    key: t.key ?? null,
    body: t.body,
    created_at: t.created_at,
    fetched_at: t.fetched_at ?? null,
    acked_at: t.acked_at ?? null,
    receipt: t.receipt ?? null,
    refusal: t.refusal ?? null,
    withdrawn_at: t.withdrawn_at ?? null,
    cancelled_at: t.cancelled_at ?? null,
    superseded_by: t.superseded_by ?? null,
    superseded_by_str: t.superseded_by === null || t.superseded_by === undefined ? null : String(t.superseded_by),
    status: t.cancelled_at ? 'cancelled'
      : t.superseded_by ? 'superseded'
        : t.receipt === 'delivered' ? 'delivered'
          : t.receipt === 'failed' ? 'failed'
            : t.withdrawn_at ? 'returned'
              : t.receipt === 'checking' ? 'checking'
                : t.fetched_at ? 'claimed'
                  : 'queued',
  };
}

function buildInitialAudit() {
  const actions = [
    ['agent:claude-code', 'card.write', 'api-server', 'oauth-rollout', { state: 'you', version: 4 }],
    ['agent:codex-worker', 'card.write', 'web-app', 'release-report', { state: 'done', look: true, version: 3 }],
    ['agent:cursor-ops', 'card.write', 'infra-ops', 'canary-check', { state: 'stopped', version: 2 }],
    ['agent:claude-code', 'card.write', 'api-server', 'queue-retries', { state: 'doing', version: 5 }],
    ['owner', 'reply.send', 'web-app', 'dark-contrast', { option: 'Ship v2 tokens' }],
    ['agent:codex-worker', 'reply.ack', 'web-app', 'dark-contrast', { receipt: 'delivered' }],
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

// The owner's own to-dos in the made-up projects: today's, dated, undated, one set aside and one done.
function buildDemoTodos(tz) {
  const day = (ahead) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(Date.now() + ahead * 86_400_000);
  const todo = (id, project, title, fields = {}) => ({
    id: String(id), project, title, note: null, copy: null, link: null, date: null, word: null, card: null,
    card_title: null, state: 'open', by: 'agent', added_by: 'claude-code', proof: null, rev: 1, problem: null,
    created_at: isoOffset(300 - id), updated_at: isoOffset(300 - id), ...fields,
  });
  return [
    todo(1, 'api-server', 'Approve the new OAuth scopes in the provider console', {
      date: day(0), card: 'oauth-rollout', card_title: 'Approve OAuth refresh-token rotation window',
      note: 'Only the account owner can press Approve there.',
    }),
    todo(2, 'web-app', 'Send the release note to the design channel', {
      date: day(0), added_by: 'codex-worker', copy: 'Version 2.4 is ready: motion and contrast checks passed.',
    }),
    todo(3, 'web-app', 'Renew the preview domain', {
      date: day(3), word: 'due', link: 'https://example.com/domains', added_by: 'codex-worker',
    }),
    todo(8, 'mobile-app', 'Accept the updated store agreement', { date: day(1), note: 'The store only lets the account holder accept it.' }),
    todo(9, 'web-app', 'Record a ten second clip of the new board', { date: day(1), added_by: 'codex-worker' }),
    todo(10, 'docs-site', 'Read the getting started page once as a newcomer', { date: day(6), word: 'review', added_by: 'codex-worker' }),
    todo(11, 'web-app', 'Try the checkout page on an old phone', { date: day(9), added_by: 'codex-worker' }),
    todo(12, 'web-app', 'Choose the cover picture for the launch post', { date: day(12), by: 'owner', added_by: 'owner' }),
    todo(13, 'web-app', 'Renew the design font license', { date: day(33), word: 'due', added_by: 'codex-worker' }),
    todo(4, 'web-app', 'Pick a name for the dark theme', { by: 'owner', added_by: 'owner' }),
    todo(5, 'cli-tools', 'Try the installer on a clean machine', { by: 'owner', added_by: 'owner' }),
    todo(6, 'web-app', 'Draft the changelog headline', { state: 'parked', by: 'owner' }),
    todo(7, 'web-app', 'Turn on the preview build', {
      state: 'done', proof: 'The preview build finished', rev: 2, added_by: 'codex-worker',
    }),
  ];
}

// A card with only what is said about it; everything else is empty.
function demoCard(project, key, title, state, holder, minutesAgo, fields = {}) {
  return {
    project, key, title, state, holder, version: 2, body: '', ask: null, suggest: null, options: null, steps: null,
    due_at: null, look: false, seen_at: null, answered_at: null, last_answer: null, preview_url: null,
    updated_at: isoOffset(minutesAgo), updated_by: `agent:${holder}`, ...fields,
  };
}

function buildInitialState() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return {
    tz,
    preview_origins: [],
    todos: buildDemoTodos(tz),
    projects: [
      { name: 'api-server', display_name: 'API Server', sort_order: 10, in_others: false, hidden: false, icon: 'server', created_at: isoOffset(4200) },
      { name: 'web-app', display_name: 'Web App', sort_order: 20, in_others: false, hidden: false, icon: 'globe', created_at: isoOffset(4100) },
      { name: 'cli-tools', display_name: 'CLI Tools', sort_order: 30, in_others: false, hidden: false, icon: 'terminal', created_at: isoOffset(3900) },
      { name: 'docs-site', display_name: 'Docs Site', sort_order: 32, in_others: false, hidden: false, icon: 'book-open', created_at: isoOffset(3880) },
      { name: 'mobile-app', display_name: 'Mobile App', sort_order: 34, in_others: false, hidden: false, icon: 'smartphone', created_at: isoOffset(3860) },
      { name: 'infra-ops', display_name: 'Infra Ops', sort_order: 40, in_others: true, hidden: false, icon: 'cloud', created_at: isoOffset(3800) },
    ],
    agents: [
      {
        id: 'claude-code',
        computer: demoComputer(1),
        label: 'Claude Code',
        kind: 'claude-code',
        channel: 'pull',
        permissions: { v: 1, projects: '*', actions: '*' },
        last_seen_at: isoOffset(1),
        revoked_at: null,
      },
      {
        id: 'codex-worker',
        computer: demoComputer(2),
        label: 'Codex',
        kind: 'codex',
        channel: 'pull',
        permissions: { v: 1, projects: ['api-server', 'web-app', 'cli-tools', 'docs-site', 'mobile-app'], actions: '*' },
        last_seen_at: isoOffset(2),
        revoked_at: null,
      },
      {
        id: 'cursor-ops',
        label: 'Cursor',
        kind: 'cursor',
        channel: 'pull',
        permissions: { v: 1, projects: ['infra-ops', 'api-server'], actions: '*' },
        last_seen_at: isoOffset(4),
        revoked_at: null,
      },
      {
        id: 'gemini-cli',
        label: 'Gemini CLI',
        kind: 'gemini-cli',
        channel: 'pull',
        permissions: { v: 1, projects: ['cli-tools', 'infra-ops'], actions: ['list_projects', 'list_cards', 'search_cards', 'read_card', 'list_todos'] },
        last_seen_at: isoOffset(200),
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
          'Metrics: Soak pass rate = 99.98% (+0.12% positive) | Replay errors = 0 (clean positive) | Rollback = 15s (instant accent)',
          'Diff: Signing key config',
          '| Field | Before | After |',
          '| --- | --- | --- |',
          '| Key algorithm | RSA-256 | Ed25519 |',
          '| Rotation window | manual | dual-sign 24h |',
          '| Session TTL | 7d | 7d |',
          'Progress: 4/5 rollout gates complete',
          'Details: Staging verification checklist',
          '- Verified token replay guard across 12,000 synthetic refreshes',
          '- Confirmed instant rollback switch under 15 seconds in staging',
        ].join('\n'),
        ask: 'Switch production signing keys at 14:00 today or hold for Monday morning?',
        suggest: 'Approve 14:00 window',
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
        body: [
          'All 150 SQLite and PostgreSQL parity tests passed with clean tarball manifest.',
          'Options: Release rollout plan',
          '- Tag v0.2.0-rc.1 [Recommended] | Run 24h smoke check before stable tag | + Catch packaging edge cases early | - Adds 1 day before latest tag | Impact: Zero breaking risk for existing users',
          '- Publish v0.2.0 now | Ship directly to npm latest today | + Immediate access to new features | - Rollback requires a patch release | Impact: All new installs pick up v0.2.0 immediately',
        ].join('\n'),
        ask: 'Publish openboard-ai v0.2.0 now or keep as release candidate?',
        suggest: 'Tag v0.2.0-rc.1',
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
        holder: 'cursor-ops',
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
        updated_by: 'agent:cursor-ops',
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
        holder: 'gemini-cli',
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
        updated_at: isoOffset(200),
        updated_by: 'agent:gemini-cli',
      },
      {
        project: 'cli-tools',
        key: 'preset-audit',
        title: 'Verify zero-write detect matrix across Linux containers',
        state: 'queued',
        holder: 'gemini-cli',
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
        updated_at: isoOffset(210),
        updated_by: 'agent:gemini-cli',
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
        seen_at: isoOffset(30),
        answered_at: null,
        last_answer: null,
        preview_url: null,
        updated_at: isoOffset(35),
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
      demoCard('mobile-app', 'push-wording', 'Choose the wording of the first notification', 'you', 'codex-worker', 21, {
        body: 'Both versions fit on one line on the smallest phone.',
        ask: 'Which wording should the first notification use?',
        suggest: 'Your build is ready',
        options: ['Your build is ready', 'Tap to see your build'],
      }),
      demoCard('infra-ops', 'cert-renewal', 'Certificate renewal at the provider', 'waiting', 'claude-code', 95, {
        body: 'The provider renews it on the date below. The probe checks it an hour later.', due_at: isoOffset(-2880),
      }),
      demoCard('docs-site', 'reader-feedback', 'Feedback from the first three readers', 'waiting', 'codex-worker', 110, {
        body: 'The draft went out. Two of three have answered.', due_at: isoOffset(-7200),
      }),
      demoCard('docs-site', 'search-index', 'Rebuild the search index with the new headings', 'done', 'codex-worker', 80),
      demoCard('api-server', 'log-retention', 'Choose how long to keep request logs', 'waiting', 'codex-worker', 9, {
        body: 'The cleanup job is ready and takes the number of days from your answer.',
        answered_at: isoOffset(9), last_answer: 'Keep 30 days',
      }),
      demoCard('web-app', 'focus-order', 'Keep the keyboard order in the settings dialog', 'done', 'codex-worker', 100),
      demoCard('web-app', 'image-sizes', 'Serve pictures in three sizes', 'done', 'codex-worker', 1500),
      demoCard('web-app', 'form-errors', 'Say next to the field what is wrong with it', 'done', 'codex-worker', 1620),
      demoCard('mobile-app', 'offline-start', 'Open the last board without a connection', 'done', 'codex-worker', 1700),
      demoCard('api-server', 'slow-query', 'Add the missing index behind the slow list', 'done', 'claude-code', 2900),
      demoCard('api-server', 'audit-export', 'Export the activity list as a file', 'done', 'claude-code', 3000),
    ],
    questions: [
      {
        id: 501,
        id_str: '501',
        source: 'card_you',
        card_id: 1,
        card_id_str: '1',
        agent_id: 'claude-code',
        agent_label: 'Claude Code',
        project: 'api-server',
        key: 'oauth-rollout',
        body: 'Switch production signing keys at 14:00 today or hold for Monday morning?',
        suggest: 'Approve 14:00 window',
        options: ['Approve 14:00 window', 'Hold for Monday'],
        created_at: isoOffset(6),
      },
      {
        id: 502,
        id_str: '502',
        source: 'card_you',
        card_id: 2,
        card_id_str: '2',
        agent_id: 'codex-worker',
        agent_label: 'Codex',
        project: 'web-app',
        key: 'release-window',
        body: 'Publish openboard-ai v0.2.0 now or keep as release candidate?',
        suggest: 'Tag v0.2.0-rc.1',
        options: ['Tag v0.2.0-rc.1', 'Publish v0.2.0 now'],
        created_at: isoOffset(12),
      },
      {
        id: 503,
        id_str: '503',
        source: 'card_you',
        card_id: 3,
        card_id_str: '3',
        agent_id: 'codex-worker',
        agent_label: 'Codex',
        project: 'mobile-app',
        key: 'push-wording',
        body: 'Which wording should the first notification use?',
        suggest: 'Your build is ready',
        options: ['Your build is ready', 'Tap to see your build'],
        created_at: isoOffset(21),
      },
    ],
    answered: [
      {
        id: 498,
        id_str: '498',
        source: 'card_you',
        card_id: 8,
        agent_id: 'codex-worker',
        agent_label: 'Codex',
        agent_revoked_at: null,
        project: 'web-app',
        key: 'dark-contrast',
        body: 'Use semantic tokens for all status badges and drop hardcoded overrides?',
        created_at: isoOffset(65),
        answered_at: isoOffset(52),
        withdrawn_at: null,
        reply_id: 499,
        reply_id_str: '499',
        reply: 'Ship v2 tokens',
        reply_kind: 'option',
        fetched_at: isoOffset(51),
        acked_at: isoOffset(50),
        receipt: 'delivered',
        refusal: null,
        reply_withdrawn_at: null,
      },
      // Answered but never fetched: the one card that shows an unclaimed reply.
      {
        id: 495,
        id_str: '495',
        source: 'card_you',
        card_id: 9,
        agent_id: 'codex-worker',
        agent_label: 'Codex',
        agent_revoked_at: null,
        project: 'api-server',
        key: 'log-retention',
        body: 'How long should request logs be kept?',
        created_at: isoOffset(30),
        answered_at: isoOffset(9),
        withdrawn_at: null,
        reply_id: 496,
        reply_id_str: '496',
        reply: 'Keep 30 days',
        reply_kind: 'option',
        fetched_at: null,
        acked_at: null,
        receipt: null,
        refusal: null,
        reply_withdrawn_at: null,
      },
    ],
    open_tasks: [
      {
        id: 701,
        agent_id: 'claude-code',
        project: 'api-server',
        key: 'queue-retries',
        body: 'Verify zero duplicate deliveries after mid-flight SIGKILL restart.',
        created_at: isoOffset(14),
        fetched_at: null,
        acked_at: null,
        receipt: null,
        refusal: null,
        withdrawn_at: null,
        cancelled_at: null,
        superseded_by: null,
      },
    ],
    recent_tasks: [],
    audit: buildInitialAudit(),
    nextId: 2000,
  };
}

function parseDisplayName(raw) {
  if (raw === null || raw === '') return { ok: true, value: null };
  if (typeof raw !== 'string' || raw.includes('\u0000')) {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: 'display_name must be a string up to 80 characters or null' } };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 80) {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: 'display_name must be up to 80 characters' } };
  }
  if (CREDENTIAL.test(trimmed)) {
    return { ok: false, status: 422, data: { error: 'credential_blocked', message: 'display_name contains a board secret' } };
  }
  return { ok: true, value: trimmed };
}

// Mirrors the "p-*" symbols in public/index.html.
const PROJECT_ICONS = new Set([
  'server', 'globe', 'terminal', 'file-text', 'smartphone', 'cloud',
  'database', 'palette', 'layers', 'package', 'book-open', 'chart-line',
  'shopping-cart', 'camera', 'music', 'heart', 'rocket', 'flask-conical',
  'wrench', 'lightbulb', 'message-circle', 'map', 'graduation-cap', 'pencil',
]);

function parseIcon(raw) {
  if (raw === null || PROJECT_ICONS.has(raw)) return { ok: true, value: raw };
  return { ok: false, status: 400, data: { error: 'invalid_input', message: 'icon must be a known icon name or null' } };
}

function parseSortOrder(raw) {
  if (!Number.isInteger(raw) || raw < -100000 || raw > 100000) {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: 'sort_order must be an integer between -100000 and 100000' } };
  }
  return { ok: true, value: raw };
}

function parseBool(raw, field) {
  if (typeof raw !== 'boolean') {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: `${field} must be a boolean` } };
  }
  return { ok: true, value: raw };
}

function parseCardTarget(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: 'request body must be a JSON object' } };
  }
  const project = typeof body.project === 'string' ? body.project.trim() : '';
  const key = typeof body.key === 'string' ? body.key.trim() : '';
  if (!project || project.includes('\u0000') || !key || key.includes('\u0000')) {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: 'project and key are required' } };
  }
  let version = null;
  if (body.version !== undefined && body.version !== null) {
    if (!Number.isInteger(body.version) || body.version < 1) {
      return { ok: false, status: 400, data: { error: 'invalid_input', message: 'version must be a positive integer' } };
    }
    version = body.version;
  }
  return { ok: true, project, key, version };
}

function parseFutureIsoOrNull(raw) {
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string' || raw.length > 64 || raw.includes('\u0000')) {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: 'due_at must be null or a future ISO-8601 timestamp' } };
  }
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/i.exec(raw);
  if (!m) {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: 'due_at must be null or a future ISO-8601 timestamp' } };
  }
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = m[6] === undefined ? 0 : Number(m[6]);
  const cal = new Date(Date.UTC(y, mo - 1, d));
  if (cal.getUTCFullYear() !== y || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== d ||
      hh > 23 || mm > 59 || ss > 59) {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: 'due_at must be a valid calendar timestamp' } };
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= Date.now()) {
    return { ok: false, status: 400, data: { error: 'invalid_input', message: 'due_at must be in the future' } };
  }
  return { ok: true, value: new Date(ms).toISOString() };
}

function checkDemoPermissions(p) {
  const list = (v) => v === '*' || (Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length <= 80));
  if (!p || typeof p !== 'object' || p.v !== 1 || !list(p.projects) || !list(p.actions)) {
    return { ok: false, status: 400, data: { error: 'invalid_permissions', message: 'permissions must be {"v":1,"projects":"*"|[...],"actions":"*"|[...]}' } };
  }
  return { ok: true, value: { v: 1, projects: p.projects, actions: p.actions } };
}

export function createDemoStore({ latencyMs = 60 } = {}) {
  const db = buildInitialState();
  const questionArchive = new Map();
  // Handed-over replies: when each new one was queued, and which old ones are spent.
  const queuedAt = new Map();
  const handedOver = new Set();
  const waitingSince = (a) => a.hold_until ?? queuedAt.get(a.reply_id) ?? a.answered_at;

  function reassignReply(a, targetId) {
    const refuse = (status, error, message) => ({ status, data: { error, message } });
    const holdMs = a.hold_until ? Date.parse(a.hold_until) : NaN;
    if (holdMs > Date.now()) return refuse(409, 'reply_held', 'The reply is still inside its undo window');
    // The demo counts a reply as delivered once its undo window has passed.
    if (a.receipt === 'delivered' || Number.isFinite(holdMs)) return refuse(409, 'already_delivered', 'This reply was already delivered');
    if (a.reply_withdrawn_at || a.receipt) return refuse(409, 'reply_returned', 'This reply came back to you; retry or reopen it instead');
    if (a.fetched_at || a.acked_at) return refuse(409, 'already_claimed', 'The agent has fetched this reply and may be acting on it');
    if (a.source !== 'card_you') return refuse(409, 'not_reassignable', 'Only the decision of a card can be handed over');
    if (a.withdrawn_at) return refuse(409, 'question_superseded', 'This question was replaced or closed');
    const card = db.cards.find((c) => c.project === a.project && c.key === a.key);
    if (!card || card.state !== 'waiting' || card.holder !== a.agent_id) {
      return refuse(409, 'card_state_changed', 'The card has already moved on from this reply');
    }
    if (Date.now() - Date.parse(waitingSince(a)) < REPLY_REMINDER_MS) {
      return refuse(409, 'not_overdue', 'The agent still has time to fetch this reply');
    }
    if (targetId === a.agent_id) return refuse(409, 'same_agent', 'The reply already waits for this agent');
    const target = db.agents.find((x) => x.id === targetId);
    if (!target) return refuse(404, 'no_agent', `No agent ${targetId}`);
    if (target.revoked_at) return refuse(409, 'agent_revoked', `Agent ${targetId} is revoked; pick an active agent`);
    if (!canHoldCard(target, a.project)) return refuse(403, 'permission_denied', `Agent ${targetId} cannot take over cards of ${a.project}`);

    const oldId = a.reply_id;
    const previous = a.agent_id;
    const newId = ++db.nextId;
    const nowIso = new Date().toISOString();
    handedOver.add(oldId);
    queuedAt.set(newId, nowIso);
    Object.assign(a, { reply_id: newId, reply_id_str: String(newId), agent_id: target.id, agent_label: target.label, agent_revoked_at: null });
    const question = questionArchive.get(a.id);
    if (question) Object.assign(question, { agent_id: target.id, agent_label: target.label });
    Object.assign(card, { holder: target.id, version: card.version + 1, updated_at: nowIso, updated_by: 'owner' });
    const ids = { superseded_reply_id: oldId, superseded_reply_id_str: String(oldId) };
    recordAudit('owner', 'reply.reassign', a.project, `reply:${newId}`, {
      ...ids, question_id: a.id, question_id_str: a.id_str, from_agent: previous, agent: target.id,
    });
    return {
      status: 200,
      data: { ok: true, action: 'reassign', reply_id: newId, reply_id_str: String(newId), ...ids, agent_id: target.id, previous_agent_id: previous },
    };
  }
  let inviteSeq = 0;

  const wait = () => (latencyMs > 0 ? new Promise((r) => setTimeout(r, latencyMs)) : Promise.resolve());

  const sortedProjects = () => [...db.projects].sort((a, b) => (a.sort_order - b.sort_order) || a.name.localeCompare(b.name));

  const agentsMap = () => new Map(db.agents.map((a) => [a.id, a]));
  const accessLog = [];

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

  const sameState = (a, b) => a.until === b.until && String(a.actions) === String(b.actions);

  function setSwitch(agent, name, next) {
    const before = switchState(agent, name);
    if (sameState(before, next)) return false;
    const held = agent.permissions.actions === '*' ? Object.values(SWITCHES).flat() : agent.permissions.actions;
    const actions = [...held.filter((a) => !SWITCHES[name].includes(a)), ...next.actions];
    agent.permissions = { ...agent.permissions, actions };
    agent.until = { ...agent.until, [name]: next.until };
    accessLog.unshift({ id: String(++db.nextId), at: new Date().toISOString(), actor: 'owner', agent: agent.id, switch: name, before, after: next });
    recordAudit('owner', `agent.access.${name}`, null, agent.id, { before, after: next });
    return true;
  }

  // What the page lists: the newest changes, each with what undoing it would restore.
  function accessChanges() {
    const seen = new Set();
    return accessLog.slice(0, 30).map((c) => {
      const key = `${c.agent} ${c.switch}`;
      const latest = !seen.has(key);
      seen.add(key);
      const agent = db.agents.find((a) => a.id === c.agent);
      const undo = latest && agent && !agent.revoked_at && !sameState(switchState(agent, c.switch), c.before)
        ? { on: describeSwitch(c.switch, c.before).on, until: c.before.until }
        : null;
      return { ...c, before: describeSwitch(c.switch, c.before), after: describeSwitch(c.switch, c.after), undo };
    });
  }

  function handleAccess(p, body) {
    const bad = (status, error, message) => ({ status, data: { error, message } });
    if (p === '/owner/agents/access/undo') {
      const change = accessLog.find((c) => c.id === String(body?.change_id));
      if (!change) return bad(404, 'change_not_found', 'No such access change');
      if (accessLog.find((c) => c.agent === change.agent && c.switch === change.switch) !== change) {
        return bad(409, 'access_changed', 'This switch changed again since');
      }
      const agent = db.agents.find((a) => a.id === change.agent);
      if (agent.revoked_at) return bad(409, 'agent_revoked', `Agent ${agent.id} is revoked`);
      const until = change.before.until && Date.parse(change.before.until) > Date.now() ? change.before.until : null;
      if (!setSwitch(agent, change.switch, { actions: change.before.actions, until })) {
        return bad(409, 'nothing_to_undo', 'The access this change replaced has ended');
      }
      return { status: 200, data: { ok: true, agent: structuredClone(agentView(agent)) } };
    }
    const agent = db.agents.find((a) => a.id === body?.id);
    if (!agent) return bad(404, 'no_agent', `No agent ${body?.id}`);
    if (agent.revoked_at) return bad(409, 'agent_revoked', `Agent ${agent.id} is revoked`);
    if (p === '/owner/agents/access/off') {
      for (const name of Object.keys(SWITCHES)) setSwitch(agent, name, { actions: [], until: null });
    } else {
      if (!Object.hasOwn(SWITCHES, body.switch) || typeof body.on !== 'boolean') {
        return bad(400, 'invalid_input', 'switch and on are required');
      }
      const until = body.on && body.hours ? new Date(Date.now() + Number(body.hours) * 3_600_000).toISOString() : null;
      setSwitch(agent, body.switch, { actions: body.on && !until ? [...SWITCHES[body.switch]] : [], until });
    }
    return { status: 200, data: { ok: true, agent: structuredClone(agentView(agent)) } };
  }

  // To-dos, with the server's answers. No agent hears anything here.
  function todoSnapshot() {
    const counts = {};
    for (const item of db.todos) {
      if (item.state === 'open') continue;
      counts[item.project] ??= { parked: 0, done: 0, dropped: 0 };
      counts[item.project][item.state] += 1;
    }
    return { items: db.todos.filter((item) => item.state === 'open'), counts };
  }

  const todoInvalid = (message) => ({ status: 400, data: { error: 'invalid_input', message } });
  const todoMissing = { status: 404, data: { error: 'not_found' } };
  const hasProject = (name) => db.projects.some((x) => x.name === name);

  function listTodos(params) {
    const state = params.get('state');
    if (!['parked', 'done', 'dropped'].includes(state)) return todoInvalid('state must be parked, done or dropped');
    if (!hasProject(params.get('project'))) return todoMissing;
    const items = db.todos.filter((item) => item.project === params.get('project') && item.state === state)
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || Number(b.id) - Number(a.id));
    const from = params.get('cursor') ? items.findIndex((item) => item.id === params.get('cursor')) + 1 : 0;
    const shown = items.slice(from, from + 50);
    return { status: 200, data: { items: structuredClone(shown), next: items.length > from + 50 ? shown.at(-1).id : null } };
  }

  const addedByCid = new Map();

  function addTodo(body) {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 80 || /[\n\r]/.test(title)) return todoInvalid('title must be 1-80 characters on one line');
    if (CREDENTIAL.test(title)) return { status: 422, data: { error: 'credential_blocked' } };
    if (!hasProject(body.project)) return todoMissing;
    let item = db.todos.find((x) => x.id === addedByCid.get(body.cid));
    if (!item) {
      const at = new Date().toISOString();
      item = {
        id: String(++db.nextId), project: body.project, title, note: null, copy: null, link: null, date: null,
        word: null, card: null, card_title: null, state: 'open', by: 'owner', added_by: 'owner', proof: null, rev: 1,
        problem: null, created_at: at, updated_at: at,
      };
      db.todos.push(item);
      if (body.cid) addedByCid.set(body.cid, item.id);
      recordAudit('owner', 'todo.add', item.project, `todo:${item.id}`, { title });
    }
    return { status: 200, data: { todo: structuredClone(item) } };
  }

  function setTodo(body) {
    const item = db.todos.find((x) => x.id === String(body?.id) && x.project === body.project);
    if (!['open', 'done', 'parked', 'dropped'].includes(body?.state)) return todoInvalid('state is not one of the four');
    if (!item) return todoMissing;
    if (item.state !== body.state) {
      if (item.rev !== body.rev) return { status: 409, data: { error: 'todo_changed', todo: structuredClone(item) } };
      Object.assign(item, {
        state: body.state, by: 'owner', proof: null, rev: item.rev + 1, updated_at: new Date().toISOString(),
      });
      recordAudit('owner', 'todo.state', item.project, `todo:${item.id}`, { title: item.title, state: item.state });
    }
    return { status: 200, data: { todo: structuredClone(item) } };
  }

  async function handle(pathname, body) {
    const url = new URL(pathname, 'http://demo.invalid');
    const p = url.pathname;

    if (p === '/owner/state' && body === undefined) {
      const rawAfter = url.searchParams.get('tasks_after');
      const tasksAfter = rawAfter === null || rawAfter === ''
        ? 0
        : parsePosInt(rawAfter, { allowZero: true });
      if (tasksAfter === null) {
        return { status: 400, data: { error: 'invalid_input', message: 'tasks_after must be 0 or a positive integer id' } };
      }
      const rawLimit = url.searchParams.get('tasks_limit');
      const tasksLimit = rawLimit ? Math.min(Math.max(Number(rawLimit) || 200, 1), 200) : 200;

      const agById = agentsMap();
      const sortedOpen = [...db.open_tasks].sort((a, b) => a.id - b.id);
      const afterRows = sortedOpen.filter((tk) => tk.id > tasksAfter);
      const hasMoreOpenTasks = afterRows.length > tasksLimit;
      const openTasks = (hasMoreOpenTasks ? afterRows.slice(0, tasksLimit) : afterRows).map((tk) => mapTask(tk, agById));
      const sortedCards = [...db.cards].sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
      const sortedQuestions = [...db.questions].sort((a, b) => a.id - b.id);

      const nowMs = Date.now();
      const STALE_AGENT_MS = 2 * 60 * 60 * 1000;
      const answered = db.answered.map((a) => {
        const holdMs = a.hold_until ? Date.parse(a.hold_until) : NaN;
        if (!a.acked_at && !a.reply_withdrawn_at && Number.isFinite(holdMs) && holdMs <= nowMs) {
          return { ...a, fetched_at: a.hold_until, acked_at: a.hold_until, receipt: 'delivered' };
        }
        return a;
      });
      const latestReplyByCard = new Map();
      for (const a of answered) {
        if (a.source === 'card_you' && a.project && a.key && a.reply_id && !a.withdrawn_at) {
          const cid = `${a.project}/${a.key}`;
          if (!latestReplyByCard.has(cid)) latestReplyByCard.set(cid, a);
        }
      }
      const mappedCards = sortedCards.map((c) => {
        const ag = c.holder ? agById.get(c.holder) : null;
        const lastSeenMs = ag?.last_seen_at ? Date.parse(ag.last_seen_at) : NaN;
        const latestR = latestReplyByCard.get(`${c.project}/${c.key}`);
        const replyUnread = c.state === 'waiting' && latestR && latestR.agent_id === c.holder
          && !latestR.fetched_at && !latestR.acked_at && !latestR.reply_withdrawn_at;
        const agentStale = Boolean(
          c.state !== 'done' && ag && (
            ag.revoked_at ||
            ((c.state === 'doing' || replyUnread) && (!Number.isFinite(lastSeenMs) || (nowMs - lastSeenMs) > STALE_AGENT_MS))
          ),
        );
        let replyIssue = null;
        let pendingUndo = null;
        if (c.state === 'waiting' && latestR) {
          const holdMs = latestR.hold_until ? Date.parse(latestR.hold_until) : NaN;
          if (!latestR.acked_at && !latestR.reply_withdrawn_at && Number.isFinite(holdMs) && holdMs > nowMs) {
            pendingUndo = {
              reply_id: latestR.reply_id,
              reply_id_str: latestR.reply_id_str,
              question_id: latestR.id,
              question_id_str: latestR.id_str,
              hold_until: latestR.hold_until,
            };
          } else if (latestR.receipt === 'failed' || latestR.receipt === 'checking' || latestR.reply_withdrawn_at) {
            replyIssue = {
              reply_id: latestR.reply_id,
              reply_id_str: latestR.reply_id_str,
              question_id: latestR.id,
              question_id_str: latestR.id_str,
              status: latestR.receipt || 'returned',
              refusal: latestR.refusal ?? null,
              agent_revoked: Boolean(latestR.agent_revoked_at),
            };
          }
        }
        let unclaimedReply = null;
        if (c.state === 'waiting' && latestR && latestR.agent_id === c.holder
            && !latestR.fetched_at && !latestR.acked_at && !latestR.receipt && !latestR.reply_withdrawn_at
            && nowMs - Date.parse(waitingSince(latestR)) >= REPLY_REMINDER_MS) {
          unclaimedReply = {
            reply_id: latestR.reply_id,
            reply_id_str: latestR.reply_id_str,
            question_id: latestR.id,
            question_id_str: latestR.id_str,
            agent_id: latestR.agent_id,
            waiting_since: waitingSince(latestR),
            question: latestR.body,
            text: latestR.reply,
            eligible_agents: db.agents
              .filter((x) => !x.revoked_at && x.id !== latestR.agent_id && canHoldCard(x, c.project))
              .map((x) => x.id),
          };
        }
        const lastReply = latestR && latestR.reply === c.last_answer ? {
          reply_id: latestR.reply_id,
          reply_id_str: latestR.reply_id_str,
          receipt: latestR.receipt,
          refusal: latestR.refusal,
          fetched_at: latestR.fetched_at,
          reply_withdrawn_at: latestR.reply_withdrawn_at,
          question: latestR.body,
        } : null;
        return { ...c, agent_stale: agentStale, reply_issue: replyIssue, pending_undo: pendingUndo, unclaimed_reply: unclaimedReply, last_reply: lastReply };
      });

      return {
        status: 200,
        data: {
          version: 'demo',
          board_instance_id: 'demo-board',
          tz: db.tz,
          preview_origins: [],
          projects: structuredClone(sortedProjects()),
          cards: structuredClone(mappedCards),
          has_older_cards: false,
          questions: structuredClone(sortedQuestions),
          answered: structuredClone(answered.slice(0, 50)),
          open_tasks: structuredClone(openTasks),
          open_tasks_total: db.open_tasks.length,
          has_more_open_tasks: hasMoreOpenTasks,
          open_tasks_next_after: openTasks.length ? openTasks[openTasks.length - 1].id_str : String(tasksAfter),
          recent_tasks: structuredClone(db.recent_tasks.slice(0, 50).map((tk) => mapTask(tk, agById))),
          agents: structuredClone(db.agents.map(agentView)),
          access_changes: structuredClone(accessChanges()),
          todos: structuredClone(todoSnapshot()),
        },
      };
    }

    if (p === '/owner/computers') {
      const a = agentsMap().get(body?.id ?? url.searchParams.get('id'));
      if (!a?.computer || a.revoked_at) return { status: 404, data: { error: 'not_found' } };
      if (body) {
        a.computer = body.removed ? { removed: true } : demoComputer(a === db.agents[0] ? 1 : 2);
        return { status: 200, data: { ok: true } };
      }
      if (a.computer.removed) return { status: 404, data: { error: 'not_found' } };
      const points = Array.from({ length: 288 }, (_, i) => demoComputer(a.computer.slot, i));
      return { status: 200, data: { points } };
    }
    if (p === '/owner/speed' && body === undefined) return { status: 200, data: demoSpeed() };

    if (p === '/owner/todos' && body === undefined) return listTodos(url.searchParams);

    if (p === '/owner/audit' && body === undefined) {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 500);
      const rawBefore = url.searchParams.get('before');
      let beforeId = null;
      if (rawBefore !== null && rawBefore !== '') {
        beforeId = parsePosInt(rawBefore, { allowZero: false });
        if (beforeId === null) {
          return { status: 400, data: { error: 'invalid_input', message: 'before must be a positive integer id' } };
        }
      }
      const sorted = [...db.audit].sort((a, b) => b.id - a.id);
      const filtered = beforeId !== null ? sorted.filter((e) => e.id < beforeId) : sorted;
      return {
        status: 200,
        data: { entries: structuredClone(filtered.slice(0, limit)) },
      };
    }

    await wait();

    if (p === '/owner/todo/add') return addTodo(body);
    if (p === '/owner/todo/state') return setTodo(body);

    if (p === '/owner/reply') {
      const questionId = parsePosInt(body?.question_id, { allowZero: false });
      if (questionId === null) {
        return { status: 400, data: { error: 'invalid_input', message: 'question_id is required' } };
      }
      let undoWindowMs = 0;
      if (body?.undo_window_ms !== undefined && body?.undo_window_ms !== null) {
        if (!Number.isInteger(body.undo_window_ms) || body.undo_window_ms < 0 || body.undo_window_ms > 15000) {
          return { status: 400, data: { error: 'invalid_input', message: 'undo_window_ms must be an integer from 0 to 15000' } };
        }
        undoWindowMs = body.undo_window_ms;
      }
      const idx = db.questions.findIndex((q) => q.id === questionId);
      if (idx < 0) {
        if (db.answered.some((a) => a.id === questionId)) {
          return { status: 409, data: { error: 'already_answered' } };
        }
        return { status: 404, data: { error: 'not_found' } };
      }
      const q = db.questions[idx];
      const ag = db.agents.find((a) => a.id === q.agent_id);
      if (!ag || ag.revoked_at) {
        return { status: 409, data: { error: 'agent_revoked', message: 'The agent was removed; nobody would read this reply' } };
      }
      let card = null;
      if (q.source === 'card_you') {
        card = db.cards.find((c) => c.project === q.project && c.key === q.key) ?? null;
        if (!card || card.state !== 'you' || card.holder !== q.agent_id) {
          return { status: 409, data: { error: 'question_superseded', message: 'This card is no longer waiting on this decision' } };
        }
      }
      let answer;
      let kind;
      if (body?.option !== undefined) {
        if (!Array.isArray(q.options) || !q.options.includes(body.option)) {
          return { status: 400, data: { error: 'invalid_input', message: 'Not one of the offered options' } };
        }
        answer = body.option;
        kind = 'option';
      } else {
        answer = typeof body?.text === 'string' ? body.text.trim() : '';
        if (!answer || answer.length > 4000) {
          return { status: 400, data: { error: 'invalid_input', message: 'Write a reply of up to 4000 characters' } };
        }
        if (CREDENTIAL.test(answer)) {
          return { status: 422, data: { error: 'credential_blocked', message: 'The reply contains a board secret' } };
        }
        kind = 'reply';
      }

      db.questions.splice(idx, 1);
      questionArchive.set(q.id, structuredClone(q));
      const replyId = ++db.nextId;
      const nowIso = new Date().toISOString();
      const holdUntil = undoWindowMs > 0 ? new Date(Date.now() + undoWindowMs).toISOString() : null;
      db.answered.unshift({
        id: q.id,
        id_str: q.id_str,
        source: q.source,
        card_id: q.card_id ?? null,
        agent_id: q.agent_id,
        agent_label: ag.label,
        agent_revoked_at: ag.revoked_at,
        project: q.project,
        key: q.key,
        body: q.body,
        created_at: q.created_at,
        answered_at: nowIso,
        withdrawn_at: null,
        superseded_by: null,
        superseded_by_str: null,
        reply_id: replyId,
        reply_id_str: String(replyId),
        reply: answer,
        reply_kind: kind,
        fetched_at: holdUntil ? null : nowIso,
        acked_at: holdUntil ? null : nowIso,
        receipt: holdUntil ? null : 'delivered',
        refusal: null,
        reply_withdrawn_at: null,
        hold_until: holdUntil,
      });
      if (card) {
        card.state = 'waiting';
        card.last_answer = answer;
        card.answered_at = nowIso;
        card.updated_at = nowIso;
        card.updated_by = 'owner';
        card.version += 1;
      }
      recordAudit('owner', 'reply.send', q.project, `reply:${replyId}`, {
        question_id: q.id,
        question_id_str: q.id_str,
        agent: q.agent_id,
        kind,
        text: answer,
        ...(holdUntil ? { hold_until: holdUntil } : {}),
      });
      return { status: 200, data: { ok: true, reply_id: replyId, reply_id_str: String(replyId), hold_until: holdUntil } };
    }

    if (p === '/owner/reply/undo') {
      const replyId = parsePosInt(body?.reply_id, { allowZero: false });
      if (replyId === null) {
        return { status: 400, data: { error: 'invalid_input', message: 'reply_id is required' } };
      }
      const idx = db.answered.findIndex((a) => a.reply_id === replyId);
      if (idx < 0) return { status: 404, data: { error: 'not_found' } };
      const a = db.answered[idx];
      const holdMs = a.hold_until ? Date.parse(a.hold_until) : NaN;
      if (a.acked_at || a.fetched_at || a.reply_withdrawn_at || !Number.isFinite(holdMs) || holdMs <= Date.now()) {
        return { status: 409, data: { error: 'undo_expired', message: 'The undo window has expired or the reply was already delivered' } };
      }
      db.answered.splice(idx, 1);
      const origQ = questionArchive.get(a.id);
      if (origQ) {
        db.questions.push(origQ);
        questionArchive.delete(a.id);
      }
      if (a.source === 'card_you') {
        const card = db.cards.find((c) => c.project === a.project && c.key === a.key);
        if (card && card.state === 'waiting' && card.holder === a.agent_id) {
          card.state = 'you';
          card.answered_at = null;
          card.last_answer = null;
          card.updated_at = new Date().toISOString();
          card.updated_by = 'owner';
          card.version += 1;
        }
      }
      recordAudit('owner', 'reply.undo', a.project, `reply:${replyId}`, {
        question_id: a.id,
        question_id_str: a.id_str,
        agent: a.agent_id,
      });
      return {
        status: 200,
        data: {
          ok: true,
          undone: true,
          reply_id: replyId,
          reply_id_str: String(replyId),
          question_id: a.id,
          question_id_str: a.id_str,
        },
      };
    }

    if (p === '/owner/reply/retry') {
      const replyId = parsePosInt(body?.reply_id, { allowZero: false });
      if (replyId === null) {
        return { status: 400, data: { error: 'invalid_input', message: 'reply_id is required' } };
      }
      const action = body?.action === undefined ? 'retry' : String(body.action);
      if (action !== 'retry' && action !== 'reopen' && action !== 'reassign') {
        return { status: 400, data: { error: 'invalid_input', message: 'action must be retry, reopen or reassign' } };
      }
      const targetId = body?.agent_id;
      if (action === 'reassign' && (typeof targetId !== 'string' || !targetId.trim() || targetId.includes('\u0000'))) {
        return { status: 400, data: { error: 'invalid_input', message: 'agent_id is required' } };
      }
      if (handedOver.has(replyId)) {
        return { status: 409, data: { error: 'already_handled', message: 'This reply was already handed over, retried or cancelled' } };
      }
      const idx = db.answered.findIndex((a) => a.reply_id === replyId);
      if (idx < 0) return { status: 404, data: { error: 'not_found' } };
      const a = db.answered[idx];
      if (action === 'reassign') return reassignReply(a, targetId);
      if (a.receipt === 'delivered') {
        return { status: 409, data: { error: 'already_delivered', message: 'This reply was already delivered' } };
      }
      if (a.receipt !== 'failed' && a.receipt !== 'checking' && !a.reply_withdrawn_at) {
        return { status: 409, data: { error: 'not_retryable', message: 'Only failed, checking, or returned replies can be retried or reopened' } };
      }
      const ag = db.agents.find((x) => x.id === a.agent_id);
      if (!ag || ag.revoked_at) {
        return { status: 409, data: { error: 'agent_revoked', message: 'The agent was removed; nobody would receive this reply' } };
      }
      if (a.withdrawn_at) {
        return { status: 409, data: { error: 'question_superseded', message: 'This question was replaced or closed' } };
      }
      const card = a.source === 'card_you'
        ? (db.cards.find((c) => c.project === a.project && c.key === a.key) ?? null)
        : null;
      if (a.source === 'card_you' && (!card || card.state !== 'waiting' || card.holder !== a.agent_id)) {
        return { status: 409, data: { error: 'card_state_changed', message: 'The card has already moved on and cannot be retried or reopened' } };
      }
      if (action === 'retry') {
        const newId = ++db.nextId;
        const nowIso = new Date().toISOString();
        a.reply_id = newId;
        a.reply_id_str = String(newId);
        a.fetched_at = nowIso;
        a.acked_at = nowIso;
        a.receipt = 'delivered';
        a.refusal = null;
        a.reply_withdrawn_at = null;
        recordAudit('owner', 'reply.retry', a.project, `reply:${newId}`, {
          superseded_reply_id: replyId,
          superseded_reply_id_str: String(replyId),
          question_id: a.id,
          question_id_str: a.id_str,
          agent: a.agent_id,
        });
        return {
          status: 200,
          data: {
            ok: true,
            action: 'retry',
            reply_id: newId,
            reply_id_str: String(newId),
            superseded_reply_id: replyId,
            superseded_reply_id_str: String(replyId),
          },
        };
      }
      db.answered.splice(idx, 1);
      const origQ = questionArchive.get(a.id) ?? {
        id: a.id,
        id_str: a.id_str,
        source: a.source,
        card_id: a.card_id,
        agent_id: a.agent_id,
        agent_label: a.agent_label,
        project: a.project,
        key: a.key,
        body: a.body,
        suggest: card?.suggest ?? null,
        options: card?.options ?? null,
        created_at: a.created_at,
      };
      db.questions.push(origQ);
      questionArchive.delete(a.id);
      if (card) {
        card.state = 'you';
        card.answered_at = null;
        card.last_answer = null;
        card.updated_at = new Date().toISOString();
        card.updated_by = 'owner';
        card.version += 1;
      }
      recordAudit('owner', 'reply.reopen', a.project, `question:${a.id_str}`, {
        cancelled_reply_id: replyId,
        cancelled_reply_id_str: String(replyId),
        agent: a.agent_id,
      });
      return { status: 200, data: { ok: true, action: 'reopen', question_id: a.id, question_id_str: a.id_str } };
    }

    if (p === '/owner/seen') {
      const project = typeof body?.project === 'string' ? body.project : '';
      const key = typeof body?.key === 'string' ? body.key : '';
      if (!project || !key) {
        return { status: 400, data: { error: 'invalid_input', message: 'project and key are required' } };
      }
      const card = db.cards.find((c) => c.project === project && c.key === key);
      if (!card) return { status: 404, data: { error: 'not_found' } };
      if (card.state !== 'done' || !card.look) {
        return { status: 409, data: { error: 'not_waiting_to_look', message: 'Only completed cards marked look=true can be marked seen' } };
      }
      if (!card.seen_at) card.seen_at = new Date().toISOString();
      recordAudit('owner', 'card.seen', project, key, {});
      return { status: 200, data: { ok: true, seen_at: card.seen_at } };
    }

    if (p === '/owner/card/close') {
      const target = parseCardTarget(body);
      if (!target.ok) return { status: target.status, data: target.data };
      const { project, key, version: expectedVersion } = target;
      const card = db.cards.find((c) => c.project === project && c.key === key);
      if (!card) return { status: 404, data: { error: 'not_found' } };
      const nowMs = Date.now();
      const hasPendingUndo = db.answered.some((a) => (
        a.source === 'card_you' &&
        a.project === project &&
        a.key === key &&
        !a.acked_at &&
        !a.reply_withdrawn_at &&
        a.hold_until &&
        Date.parse(a.hold_until) > nowMs
      ));
      if (hasPendingUndo) {
        return { status: 409, data: { error: 'pending_undo', message: 'Card has a pending owner decision in its undo window' } };
      }
      if (expectedVersion !== null && Number(card.version) !== expectedVersion) {
        return { status: 409, data: { error: 'stale_version', message: 'Card was updated since you last loaded it', current_version: card.version } };
      }
      if (card.state === 'done' && !card.look) {
        return { status: 200, data: { ok: true, card: structuredClone(card), unchanged: true } };
      }
      const nowIso = new Date().toISOString();
      const prevState = card.state;
      card.state = 'done';
      card.look = false;
      card.ask = null;
      card.suggest = null;
      card.options = null;
      card.due_at = null;
      card.version += 1;
      card.updated_at = nowIso;
      card.updated_by = 'owner';
      for (let i = db.questions.length - 1; i >= 0; i -= 1) {
        const q = db.questions[i];
        if (q.source === 'card_you' && q.project === project && q.key === key) {
          db.questions.splice(i, 1);
          const ag = db.agents.find((a) => a.id === q.agent_id);
          db.answered.unshift({
            ...q,
            agent_revoked_at: ag?.revoked_at ?? null,
            answered_at: null,
            withdrawn_at: nowIso,
            superseded_by: null,
            superseded_by_str: null,
            reply_id: null,
            reply_id_str: null,
            reply: null,
            reply_kind: null,
            fetched_at: null,
            acked_at: null,
            receipt: null,
            refusal: null,
            reply_withdrawn_at: null,
            hold_until: null,
          });
        }
      }
      recordAudit('owner', 'card.close', project, key, { prev_state: prevState, version: card.version });
      return { status: 200, data: { ok: true, card: structuredClone(card) } };
    }

    if (p === '/owner/card/snooze') {
      const target = parseCardTarget(body);
      if (!target.ok) return { status: target.status, data: target.data };
      const { project, key, version: expectedVersion } = target;
      if (!Object.hasOwn(body, 'due_at')) {
        return { status: 400, data: { error: 'invalid_input', message: 'due_at is required (null or future ISO-8601 timestamp)' } };
      }
      const parsedDue = parseFutureIsoOrNull(body.due_at);
      if (!parsedDue.ok) return { status: parsedDue.status, data: parsedDue.data };
      const park = body.park === undefined ? false : body.park;
      if (typeof park !== 'boolean') {
        return { status: 400, data: { error: 'invalid_input', message: 'park must be a boolean' } };
      }
      const card = db.cards.find((c) => c.project === project && c.key === key);
      if (!card) return { status: 404, data: { error: 'not_found' } };
      const nowMs = Date.now();
      const hasPendingUndo = db.answered.some((a) => (
        a.source === 'card_you' &&
        a.project === project &&
        a.key === key &&
        !a.acked_at &&
        !a.reply_withdrawn_at &&
        a.hold_until &&
        Date.parse(a.hold_until) > nowMs
      ));
      if (hasPendingUndo) {
        return { status: 409, data: { error: 'pending_undo', message: 'Card has a pending owner decision in its undo window' } };
      }
      if (expectedVersion !== null && Number(card.version) !== expectedVersion) {
        return { status: 409, data: { error: 'stale_version', message: 'Card was updated since you last loaded it', current_version: card.version } };
      }
      if (card.state === 'done' && parsedDue.value !== null) {
        return { status: 409, data: { error: 'card_done', message: 'Cannot snooze a completed card' } };
      }
      const nowIso = new Date().toISOString();
      if (park && card.state !== 'done') {
        card.state = 'waiting';
        card.ask = null;
        card.suggest = null;
        card.options = null;
        for (let i = db.questions.length - 1; i >= 0; i -= 1) {
          const q = db.questions[i];
          if (q.source === 'card_you' && q.project === project && q.key === key) {
            db.questions.splice(i, 1);
            const ag = db.agents.find((a) => a.id === q.agent_id);
            db.answered.unshift({
              ...q,
              agent_revoked_at: ag?.revoked_at ?? null,
              answered_at: null,
              withdrawn_at: nowIso,
              superseded_by: null,
              superseded_by_str: null,
              reply_id: null,
              reply_id_str: null,
              reply: null,
              reply_kind: null,
              fetched_at: null,
              acked_at: null,
              receipt: null,
              refusal: null,
              reply_withdrawn_at: null,
              hold_until: null,
            });
          }
        }
      }
      card.due_at = parsedDue.value;
      card.version += 1;
      card.updated_at = nowIso;
      card.updated_by = 'owner';
      recordAudit('owner', 'card.snooze', project, key, { due_at: parsedDue.value, park, version: card.version });
      return { status: 200, data: { ok: true, card: structuredClone(card) } };
    }

    if (p.startsWith('/owner/agents/access')) return handleAccess(p, body);

    if (p === '/owner/agents/revoke') {
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { status: 400, data: { error: 'invalid_input', message: 'request body must be a JSON object' } };
      }
      if (typeof body.id !== 'string' || !body.id.trim() || body.id.includes('\u0000')) {
        return { status: 400, data: { error: 'invalid_input', message: 'id is required' } };
      }
      const id = body.id.trim();
      const ag = db.agents.find((a) => a.id === id);
      if (!ag) return { status: 404, data: { error: 'not_found', message: `No agent ${id}` } };
      const nowIso = new Date().toISOString();
      const alreadyRevoked = Boolean(ag.revoked_at);
      if (!alreadyRevoked) {
        ag.revoked_at = nowIso;
        recordAudit('owner', 'token.revoke', null, id, {});
      }
      let cardsHandedBack = 0;
      for (const c of db.cards) {
        if (c.holder === id && c.state !== 'done') {
          c.holder = null;
          if (c.state === 'you') c.state = 'waiting';
          c.version += 1;
          c.updated_at = nowIso;
          c.updated_by = 'system';
          cardsHandedBack += 1;
          recordAudit('system', 'card.handback', c.project, c.key, {
            version: c.version,
            state: c.state,
            note: `agent ${id} was removed; card returned to the project owner`,
          });
        }
      }
      let withdrawnQuestions = 0;
      for (let i = db.questions.length - 1; i >= 0; i -= 1) {
        const q = db.questions[i];
        if (q.agent_id === id) {
          db.questions.splice(i, 1);
          withdrawnQuestions += 1;
          db.answered.unshift({
            ...q,
            agent_revoked_at: ag.revoked_at,
            answered_at: null,
            withdrawn_at: nowIso,
            superseded_by: null,
            superseded_by_str: null,
            reply_id: null,
            reply_id_str: null,
            reply: null,
            reply_kind: null,
            fetched_at: null,
            acked_at: null,
            receipt: null,
            refusal: null,
            reply_withdrawn_at: null,
            hold_until: null,
          });
        }
      }
      let repliesReturned = 0;
      for (const a of db.answered) {
        if (a.agent_id === id) a.agent_revoked_at = ag.revoked_at;
        if (a.agent_id === id && a.reply_id && !a.acked_at && !a.reply_withdrawn_at) {
          a.reply_withdrawn_at = nowIso;
          a.receipt = 'checking';
          a.refusal = 'agent removed before handling it';
          repliesReturned += 1;
        }
      }
      let tasksReturned = 0;
      for (const tk of db.open_tasks) {
        if (tk.agent_id === id && !tk.acked_at && !tk.withdrawn_at && !tk.cancelled_at && !tk.superseded_by) {
          tk.withdrawn_at = nowIso;
          tk.receipt = 'checking';
          tk.refusal = 'agent removed before handling it';
          tasksReturned += 1;
        }
      }
      const counts = {
        withdrawn_questions: withdrawnQuestions,
        replies_returned: repliesReturned,
        tasks_returned: tasksReturned,
        cards_handed_back: cardsHandedBack,
      };
      recordAudit('owner', 'agent.remove', null, id, counts);
      const already = alreadyRevoked &&
        cardsHandedBack === 0 &&
        withdrawnQuestions === 0 &&
        repliesReturned === 0 &&
        tasksReturned === 0;
      return {
        status: 200,
        data: {
          ok: true,
          agent: structuredClone(ag),
          revoked_at: ag.revoked_at,
          already,
          ...counts,
        },
      };
    }

    if (p === '/owner/invites') {
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { status: 400, data: { error: 'invalid_input', message: 'request body must be a JSON object' } };
      }
      const minutes = body.minutes === undefined ? 60 : body.minutes;
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60) {
        return { status: 400, data: { error: 'invalid_input', message: 'minutes must be an integer from 1 to 10080' } };
      }
      const rawPerms = body.permissions ?? { v: 1, projects: '*', actions: '*' };
      if (CREDENTIAL.test(JSON.stringify(rawPerms ?? null))) {
        return { status: 422, data: { error: 'credential_blocked', message: 'permissions must not hold board secrets' } };
      }
      const checked = checkDemoPermissions(rawPerms);
      if (!checked.ok) return { status: checked.status, data: checked.data };
      const perms = checked.value;
      inviteSeq += 1;
      const suffix = `${String(inviteSeq).padStart(4, '0')}${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`;
      const code = `demo_invite_${suffix}`;
      const expires_at = new Date(Date.now() + minutes * 60_000).toISOString();
      recordAudit('owner', 'invite.create', null, null, { minutes, projects: perms.projects });
      return {
        status: 201,
        data: { ok: true, code, expires_at, minutes, permissions: perms },
      };
    }

    if (p === '/owner/task') {
      const projectName = typeof body?.project === 'string' ? body.project.trim() : '';
      if (!projectName || projectName.includes('\u0000')) {
        return { status: 400, data: { error: 'invalid_input', message: 'project is required' } };
      }
      const text = typeof body?.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 4000 || text.includes('\u0000')) {
        return { status: 400, data: { error: 'invalid_input', message: 'Write a task of up to 4000 characters' } };
      }
      if (CREDENTIAL.test(text)) {
        return { status: 422, data: { error: 'credential_blocked', message: 'The task contains a board secret' } };
      }
      let cardKey = null;
      if (body?.key !== undefined && body.key !== null && body.key !== '') {
        if (typeof body.key !== 'string' || !CARD_KEY_RE.test(body.key)) {
          return { status: 400, data: { error: 'invalid_input', message: 'key must be a valid card key' } };
        }
        cardKey = body.key;
      }
      let explicitAgent = null;
      if (body?.agent_id !== undefined && body.agent_id !== null && body.agent_id !== '') {
        if (typeof body.agent_id !== 'string' || !body.agent_id.trim() || body.agent_id.includes('\u0000')) {
          return { status: 400, data: { error: 'invalid_input', message: 'agent_id must be a non-empty string' } };
        }
        explicitAgent = body.agent_id.trim();
      }
      const proj = db.projects.find((x) => x.name === projectName);
      if (!proj) return { status: 404, data: { error: 'not_found', message: `No project ${projectName}` } };

      let chosenAgent;
      if (explicitAgent !== null) {
        const ag = db.agents.find((a) => a.id === explicitAgent);
        if (!ag) return { status: 404, data: { error: 'no_agent', message: `No agent ${explicitAgent}` } };
        if (ag.revoked_at) return { status: 409, data: { error: 'agent_revoked', message: `Agent ${explicitAgent} is revoked` } };
        if (!agentCanReceiveTask(ag, proj.name)) {
          return { status: 403, data: { error: 'permission_denied', message: `Agent ${explicitAgent} cannot receive tasks for ${proj.name}` } };
        }
        chosenAgent = ag;
      } else {
        const eligible = db.agents.filter((a) => agentCanReceiveTask(a, proj.name)).sort((a, b) => a.id.localeCompare(b.id));
        if (eligible.length === 0) {
          return { status: 400, data: { error: 'no_eligible_agent', message: `No active agent can receive tasks for ${proj.name}` } };
        }
        if (eligible.length > 1) {
          return {
            status: 409,
            data: {
              error: 'ambiguous_agent',
              message: `Multiple active agents can receive tasks for ${proj.name}; specify agent_id`,
              eligible_agents: eligible.map((a) => a.id),
            },
          };
        }
        chosenAgent = eligible[0];
      }

      if (cardKey !== null && !db.cards.some((c) => c.project === proj.name && c.key === cardKey)) {
        return { status: 404, data: { error: 'not_found', message: `No card ${cardKey} in ${proj.name}` } };
      }

      const id = ++db.nextId;
      const createdAt = new Date().toISOString();
      db.open_tasks.push({
        id,
        agent_id: chosenAgent.id,
        project: proj.name,
        key: cardKey,
        body: text,
        created_at: createdAt,
        fetched_at: null,
        acked_at: null,
        receipt: null,
        refusal: null,
        withdrawn_at: null,
        cancelled_at: null,
        superseded_by: null,
      });
      recordAudit('owner', 'task.send', proj.name, `task:${id}`, { agent: chosenAgent.id, key: cardKey, text });
      return {
        status: 200,
        data: {
          ok: true,
          task_id: id,
          task_id_str: String(id),
          agent_id: chosenAgent.id,
          created_at: createdAt,
        },
      };
    }

    if (p === '/owner/task/withdraw') {
      const taskId = parsePosInt(body?.task_id, { allowZero: false });
      if (taskId === null) {
        return { status: 400, data: { error: 'invalid_input', message: 'task_id is required' } };
      }
      const openIdx = db.open_tasks.findIndex((tk) => tk.id === taskId);
      const task = openIdx >= 0 ? db.open_tasks[openIdx] : db.recent_tasks.find((tk) => tk.id === taskId);
      if (!task) return { status: 404, data: { error: 'not_found' } };
      if (task.receipt === 'delivered') return { status: 409, data: { error: 'already_delivered', message: 'This task was already delivered' } };
      if (task.cancelled_at) return { status: 409, data: { error: 'already_cancelled', message: 'This task was already cancelled' } };
      if (task.superseded_by) return { status: 409, data: { error: 'already_superseded', message: 'This task was already replaced by a retry' } };

      const nowIso = new Date().toISOString();
      db.open_tasks.splice(openIdx, 1);
      task.cancelled_at = nowIso;
      task.withdrawn_at = task.withdrawn_at || nowIso;
      db.recent_tasks.unshift(task);
      recordAudit('owner', 'task.withdraw', task.project, `task:${taskId}`, {
        agent: task.agent_id,
        had_been_fetched: Boolean(task.fetched_at),
      });
      return { status: 200, data: { ok: true, task_id: task.id, task_id_str: String(task.id) } };
    }

    if (p === '/owner/task/retry') {
      const taskId = parsePosInt(body?.task_id, { allowZero: false });
      if (taskId === null) {
        return { status: 400, data: { error: 'invalid_input', message: 'task_id is required' } };
      }
      const openIdx = db.open_tasks.findIndex((tk) => tk.id === taskId);
      const old = openIdx >= 0 ? db.open_tasks[openIdx] : db.recent_tasks.find((tk) => tk.id === taskId);
      if (!old) return { status: 404, data: { error: 'not_found' } };

      const explicitAgent = body?.agent_id !== undefined && body.agent_id !== null && body.agent_id !== '' ? String(body.agent_id) : null;
      const targetAgentId = explicitAgent ?? old.agent_id;
      const ag = db.agents.find((a) => a.id === targetAgentId);
      if (!ag) return { status: 404, data: { error: 'no_agent', message: `No agent ${targetAgentId}` } };
      if (ag.revoked_at) return { status: 409, data: { error: 'agent_revoked', message: `Agent ${targetAgentId} is revoked; pick an active agent` } };
      if (!agentCanReceiveTask(ag, old.project)) {
        return { status: 403, data: { error: 'permission_denied', message: `Agent ${targetAgentId} cannot receive tasks for ${old.project}` } };
      }
      if (old.cancelled_at) return { status: 409, data: { error: 'already_cancelled', message: 'This task was cancelled by the owner' } };
      if (old.superseded_by) return { status: 409, data: { error: 'already_superseded', message: 'This task was already retried' } };
      if (old.receipt === 'delivered') return { status: 409, data: { error: 'already_delivered', message: 'This task was already delivered' } };

      const wasClaimed = Boolean(old.fetched_at && !old.acked_at && !old.withdrawn_at);
      if (wasClaimed && body?.force_claimed !== true) {
        return {
          status: 409,
          data: {
            error: 'task_already_claimed',
            message: 'This task was already fetched by its agent and may be running; confirm force_claimed to send a replacement',
          },
        };
      }

      const newId = ++db.nextId;
      const nowIso = new Date().toISOString();
      db.open_tasks.splice(openIdx, 1);
      old.withdrawn_at = old.withdrawn_at || nowIso;
      old.superseded_by = newId;
      db.recent_tasks.unshift(old);
      db.open_tasks.push({
        id: newId,
        agent_id: ag.id,
        project: old.project,
        key: old.key,
        body: old.body,
        created_at: nowIso,
        fetched_at: null,
        acked_at: null,
        receipt: null,
        refusal: null,
        withdrawn_at: null,
        cancelled_at: null,
        superseded_by: null,
      });
      recordAudit('owner', 'task.retry', old.project, `task:${newId}`, {
        previous_task_id: String(taskId),
        agent: ag.id,
        forced_claimed: wasClaimed,
      });
      return {
        status: 200,
        data: {
          ok: true,
          task_id: newId,
          task_id_str: String(newId),
          ...(wasClaimed ? { warning: 'prior_recipient_may_have_executed' } : {}),
        },
      };
    }

    if (p === '/owner/projects') {
      const action = typeof body?.action === 'string' ? body.action : '';
      if (action === 'add') {
        const name = body?.name;
        if (typeof name !== 'string' || !PROJECT_SLUG.test(name)) {
          return { status: 400, data: { error: 'invalid_name', message: 'Project names use letters, digits, . _ - (up to 63)' } };
        }
        if (CREDENTIAL.test(name)) {
          return { status: 422, data: { error: 'credential_blocked', message: 'Project name contains a board secret' } };
        }
        let displayName = null;
        if (Object.hasOwn(body, 'display_name')) {
          const parsed = parseDisplayName(body.display_name);
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          displayName = parsed.value;
        }
        let sortOrder = 0;
        if (Object.hasOwn(body, 'sort_order')) {
          const parsed = parseSortOrder(body.sort_order);
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          sortOrder = parsed.value;
        }
        let inOthers = false;
        if (Object.hasOwn(body, 'in_others')) {
          const parsed = parseBool(body.in_others, 'in_others');
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          inOthers = parsed.value;
        }
        let hidden = false;
        if (Object.hasOwn(body, 'hidden')) {
          const parsed = parseBool(body.hidden, 'hidden');
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          hidden = parsed.value;
        }
        let icon = null;
        if (Object.hasOwn(body, 'icon')) {
          const parsed = parseIcon(body.icon);
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          icon = parsed.value;
        }
        const existing = db.projects.find((x) => x.name === name);
        if (existing) {
          return { status: 200, data: { ok: true, created: false, project: structuredClone(existing) } };
        }
        const created = {
          name,
          display_name: displayName,
          sort_order: sortOrder,
          in_others: inOthers,
          hidden,
          icon,
          created_at: new Date().toISOString(),
        };
        db.projects.push(created);
        recordAudit('owner', 'project.add', name, null, {
          display_name: displayName,
          sort_order: sortOrder,
          in_others: inOthers,
          hidden,
          icon,
        });
        return { status: 201, data: { ok: true, created: true, project: structuredClone(created) } };
      }

      if (action === 'update') {
        const name = body?.name;
        if (typeof name !== 'string' || !PROJECT_SLUG.test(name)) {
          return { status: 400, data: { error: 'invalid_name', message: 'Project names use letters, digits, . _ - (up to 63)' } };
        }
        const patch = {};
        if (Object.hasOwn(body, 'display_name')) {
          const parsed = parseDisplayName(body.display_name);
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          patch.display_name = parsed.value;
        }
        if (Object.hasOwn(body, 'sort_order')) {
          const parsed = parseSortOrder(body.sort_order);
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          patch.sort_order = parsed.value;
        }
        if (Object.hasOwn(body, 'in_others')) {
          const parsed = parseBool(body.in_others, 'in_others');
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          patch.in_others = parsed.value;
        }
        if (Object.hasOwn(body, 'hidden')) {
          const parsed = parseBool(body.hidden, 'hidden');
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          patch.hidden = parsed.value;
        }
        if (Object.hasOwn(body, 'icon')) {
          const parsed = parseIcon(body.icon);
          if (!parsed.ok) return { status: parsed.status, data: parsed.data };
          patch.icon = parsed.value;
        }
        if (!Object.keys(patch).length) {
          return { status: 400, data: { error: 'invalid_input', message: 'Provide display_name, sort_order, in_others, hidden, or icon to update' } };
        }
        const proj = db.projects.find((x) => x.name === name);
        if (!proj) return { status: 404, data: { error: 'not_found', message: `No project ${name}` } };
        Object.assign(proj, patch);
        recordAudit('owner', 'project.update', name, null, patch);
        return { status: 200, data: { ok: true, project: structuredClone(proj) } };
      }

      if (action === 'reorder') {
        const order = body?.order;
        const base = body?.base_order;
        const isNames = (list) => Array.isArray(list) && list.length > 0 && list.length <= 500
          && list.every((n) => typeof n === 'string' && PROJECT_SLUG.test(n)) && new Set(list).size === list.length;
        if (!isNames(order)) {
          return { status: 400, data: { error: 'invalid_input', message: 'order must be a non-empty array of unique project names' } };
        }
        if (base !== undefined) {
          if (!isNames(base) || order.length !== base.length || !order.every((n) => base.includes(n))) {
            return { status: 400, data: { error: 'invalid_input', message: 'base_order must be the same unique project names as order' } };
          }
          if (sortedProjects().map((x) => x.name).join() !== base.join()) {
            return { status: 409, data: { error: 'stale_order', message: 'The project order has changed; reload it and try again' } };
          }
        }
        const byName = new Map(db.projects.map((x) => [x.name, x]));
        const missing = order.find((n) => !byName.has(n));
        if (missing) {
          return { status: 404, data: { error: 'not_found', message: `No project ${missing}` } };
        }
        for (let i = 0; i < order.length; i += 1) {
          byName.get(order[i]).sort_order = i * 10;
        }
        recordAudit('owner', 'project.reorder', null, null, { order });
        return { status: 200, data: { ok: true, projects: structuredClone(sortedProjects()) } };
      }

      return { status: 400, data: { error: 'invalid_input', message: 'action must be add, update, or reorder' } };
    }

    return { status: 404, data: { error: 'not_found' } };
  }

  return { handle };
}
