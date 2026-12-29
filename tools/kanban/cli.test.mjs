import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
const exec = promisify(execFile);

test('installer seeds an empty board and updates tool code with backup, preserving project data',
  { skip: !existsSync(new URL('../../scripts/install-into-project.sh', import.meta.url)) }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'probare-install-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const installer = new URL('../../scripts/install-into-project.sh', import.meta.url).pathname;
  await exec('bash', [installer, dir]);
  assert.deepEqual(await readdir(path.join(dir, 'tools/kanban/cards')), []);
  const board = path.join(dir, 'tools/kanban');
  await writeFile(path.join(board, 'server.mjs'), '// local customization');
  const preserved = ['tools/kanban/cards/TASK-123.json', 'tools/kanban/epics.json',
    'tools/kanban/NOW.md', 'tools/kanban/status.json', 'ai/context/project-map.md', '.codex/config.toml'];
  for (const name of preserved) await writeFile(path.join(dir, name), 'project-owned');
  await exec('bash', [installer, dir, '--update-tools']);
  for (const name of preserved) assert.equal(await readFile(path.join(dir, name), 'utf8'), 'project-owned');
  const backup = (await readdir(path.join(dir, 'tools'))).find(name => name.startsWith('kanban-backup.'));
  assert.equal(await readFile(path.join(dir, 'tools', backup, 'server.mjs'), 'utf8'), '// local customization');
  assert.equal(await readFile(path.join(board, 'server.mjs'), 'utf8'), await readFile(new URL('./server.mjs', import.meta.url), 'utf8'));
});

test('CLI against isolated real server: preservation, evidence, gates, conflicts and import', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'probare-cli-'));
  const source = await readFile(new URL('./server.mjs', import.meta.url), 'utf8');
  await writeFile(path.join(dir, 'server.mjs'), source.replace('const PORT = 4430;', 'const PORT = 0;')
    .replace('server.listen(PORT, HOST, () => {', 'server.listen(PORT, HOST, () => { console.log("TEST_PORT=" + server.address().port);'));
  await writeFile(path.join(dir, 'epics.json'), '{"epics":[]}');
  const server = spawn(process.execPath, [path.join(dir, 'server.mjs')], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(async () => {
    const exited = new Promise(resolve => server.once('exit', resolve));
    if (server.exitCode === null) { server.kill(); await exited; }
    await rm(dir, { recursive: true, force: true });
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('server startup timeout')), 5000);
    server.once('error', e => { clearTimeout(timer); reject(e); });
    let output = '';
    server.stdout.on('data', data => {
      output += data;
      const m = output.match(/TEST_PORT=(\d+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
  });
  const url = `http://127.0.0.1:${port}`;
  const cli = async (...args) => JSON.parse((await exec(process.execPath,
    [new URL('./cli.mjs', import.meta.url).pathname, ...args, '--url', url])).stdout);
  let n = 0;
  const input = async value => {
    const file = path.join(dir, `${++n}.json`);
    await writeFile(file, JSON.stringify(value));
    return file;
  };
  const created = await cli('create', '--file', await input({ title: 'Isolated', stage: 'ready' }));
  await assert.rejects(cli('create', '--file', await input({ title: 'Skip gates', stage: 'done' })), /pending card/);
  const id = created.id;
  await cli('claim', id, '--agent', 'test', '--note', 'start');
  await assert.rejects(cli('release', id, '--agent', 'other'), /403/);
  const dependent = await cli('create', '--file', await input({ title: 'Dependency', dependsOn: [id] }));
  await assert.rejects(cli('update', dependent.id, '--file', await input({ stage: 'ready' })), /400/);
  await cli('update', id, '--file', await input({ links: { taskCard: 'scope.md' } }));
  let card = await cli('show', id);
  assert.equal(card.agent, 'test');
  assert.equal(card.progressNote, 'start');
  assert.equal(card.links.taskCard, 'scope.md');
  assert.equal(card.links.pr, '');
  await assert.rejects(cli('done', id), /requires stage=verify/);
  await cli('verify', id, '--agent', 'test');
  await assert.rejects(cli('done', id), /400/);
  await cli('evidence', id, '--command', 'test', '--result', 'pass');
  const stale = await cli('show', id);
  await cli('update', id, '--note', 'new');
  await assert.rejects(cli('import', '--file', await input([stale])), /409/);
  assert.equal((await cli('show', id)).progressNote, 'new');
  await cli('done', id);
  card = await cli('show', id);
  assert.equal(card.stage, 'done');
  assert.deepEqual(card.evidence.commands, ['test: pass']);
  await assert.rejects(cli('show', 'TASK-999'), /404/);
  await assert.rejects(cli('update', id, '--file', await input({ updatedAt: 'bad' })), /cannot be updated/);
  const high = await cli('create', '--file', await input({ title: 'High', risk: 'high', stage: 'implementing', agent: 'test' }));
  await cli('verify', high.id, '--agent', 'test', '--finding', 'reviewed');
  await assert.rejects(cli('done', high.id), /400/);
  const snapshot = await cli('show', id);
  const batch = [100, 101].map(i => ({ ...snapshot, id: `TASK-${i}`, title: `Batch ${i}`, stage: 'backlog', updatedAt: '' }));
  assert.equal((await cli('import', '--file', await input(batch))).updated, 2);
});
