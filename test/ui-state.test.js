import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { startBoard } from './helpers.js';

function allowsPerm(rule, value) {
  return rule === '*' || (Array.isArray(rule) && rule.includes(value));
}

function eligibleAgentsForProject(agents, projectName) {
  return agents.filter((a) => (
    !a.revoked_at &&
    allowsPerm(a.permissions?.projects, projectName) &&
    allowsPerm(a.permissions?.actions, 'fetch_replies') &&
    allowsPerm(a.permissions?.actions, 'ack_replies')
  ));
}

describe('Batch 3B: /owner/state agent permissions & task retry recipient eligibility', () => {
  test('returns permissions on /owner/state agents and supports all four retry eligibility scenarios', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    await board.project('solo');
    const owner = await board.owner();

    // 1. Original recipient active, plus read-only & wrong-project agents.
    await board.addAgent('bot-a', { permissions: { v: 1, projects: ['app'], actions: '*' } });
    await board.addAgent('bot-b', { permissions: { v: 1, projects: ['app'], actions: ['fetch_replies', 'ack_replies'] } });
    await board.addAgent('bot-ro', { permissions: { v: 1, projects: ['app'], actions: ['read_card'] } });
    await board.addAgent('bot-other', { permissions: { v: 1, projects: ['solo'], actions: '*' } });

    const st1 = await owner('GET', '/owner/state');
    assert.equal(st1.status, 200);
    // Never expose token_sha256, always expose permissions for UI eligibility checks.
    assert.ok(st1.data.agents.every((a) => a.permissions && !('token_sha256' in a)));

    // Case 1 & 3: bot-a and bot-b are eligible for 'app'; bot-ro (insufficient actions) and bot-other (wrong project) are excluded.
    assert.deepEqual(
      eligibleAgentsForProject(st1.data.agents, 'app').map((a) => a.id),
      ['bot-a', 'bot-b'],
    );

    const dispatched = await owner('POST', '/owner/task', { project: 'app', agent_id: 'bot-a', text: 'Run checks' });
    assert.equal(dispatched.status, 200);
    const taskId = dispatched.data.task_id_str;

    // Retry while original recipient bot-a is active succeeds.
    const retryActive = await owner('POST', '/owner/task/retry', { task_id: taskId, agent_id: 'bot-a' });
    assert.equal(retryActive.status, 200);
    const taskId2 = retryActive.data.task_id_str;

    // Case 2: Revoke bot-a and release its messages -> task becomes returned; eligible list leaves only bot-b -> reassigning to bot-b succeeds!
    await board.admin('POST', '/admin/agents/bot-a/revoke', {});
    await board.admin('POST', '/admin/agents/bot-a/release', {});
    const st2 = await owner('GET', '/owner/state');
    assert.deepEqual(eligibleAgentsForProject(st2.data.agents, 'app').map((a) => a.id), ['bot-b']);
    const returnedTask = st2.data.open_tasks.find((x) => x.id_str === taskId2);
    assert.equal(returnedTask.status, 'returned');

    // Trying to retry to read-only bot-ro is rejected by the server (403); retrying to eligible bot-b succeeds (200).
    assert.equal((await owner('POST', '/owner/task/retry', { task_id: taskId2, agent_id: 'bot-ro' })).status, 403);
    const retryReassigned = await owner('POST', '/owner/task/retry', { task_id: taskId2, agent_id: 'bot-b' });
    assert.equal(retryReassigned.status, 200);

    // Case 4: Revoke bot-b too -> zero eligible agents remain for 'app'.
    await board.admin('POST', '/admin/agents/bot-b/revoke', {});
    await board.admin('POST', '/admin/agents/bot-b/release', {});
    const st3 = await owner('GET', '/owner/state');
    assert.deepEqual(eligibleAgentsForProject(st3.data.agents, 'app'), []);
  });
});
