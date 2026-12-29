#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const help = `Usage: node tools/kanban/cli.mjs <command> [ID] [options]
Commands: status, show ID, create --file JSON, update ID --file JSON,
          claim ID --agent NAME --note TEXT, verify ID --agent NAME,
          release ID --agent NAME, done ID, evidence ID --command TEXT --result TEXT,
          import --file JSON
Options: --note TEXT, --finding TEXT, --full, --url http://127.0.0.1:4430
update accepts a partial card; nested objects merge, arrays replace.
import accepts complete cards with explicit IDs and versions (one bulk PUT).
No automatic conflict retry. Evidence is recorded, never executed.`;

try {
  const { values: v, positionals: p } = parseArgs({ allowPositionals: true, options: {
    file: { type: 'string' }, agent: { type: 'string' }, note: { type: 'string' },
    finding: { type: 'string' }, command: { type: 'string' }, result: { type: 'string' },
    url: { type: 'string', default: 'http://127.0.0.1:4430' }, full: { type: 'boolean' },
    help: { type: 'boolean' }
  }});
  const [cmd, id] = p;
  if (v.help || !cmd) { console.log(help); process.exit(0); }
  const base = new URL(v.url);
  if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.username || base.password || base.pathname !== '/' || base.search || base.hash) throw Error('URL must be a local HTTP server origin');
  const request = async (route, method = 'GET', body) => {
    const res = await fetch(new URL(route, base), { method, redirect: 'error',
      signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw Error(`${res.status}: ${data.error || 'request failed'}`);
    return data;
  };
  const file = async () => {
    if (!v.file) throw Error('--file is required');
    return JSON.parse(await readFile(v.file, 'utf8'));
  };
  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const merge = (a, b) => {
    const out = { ...a };
    for (const [k, value] of Object.entries(b)) {
      if (['__proto__', 'constructor', 'prototype'].includes(k)) throw Error('Unsafe key');
      out[k] = object(value) ? merge(object(a[k]) ? a[k] : {}, value) : value;
    }
    return out;
  };
  let result;
  if (cmd === 'status') {
    const s = await request('/api/status');
    result = v.full ? s : { counts: s.counts, nextClaim: s.nextClaim?.id,
      implementing: s.implementing?.map(c => ({ id: c.id, agent: c.agent, progressNote: c.progressNote })) };
  } else if (cmd === 'create' || cmd === 'import') {
    const data = await file();
    if (cmd === 'create' ? !object(data) : !Array.isArray(data)) throw Error('Invalid input shape');
    if (cmd === 'create' && data.stage === 'done') throw Error('Create a pending card, then verify and done');
    result = await request('/api/cards', cmd === 'create' ? 'POST' : 'PUT', data);
  } else {
    if (!['show', 'update', 'claim', 'verify', 'release', 'done', 'evidence'].includes(cmd)) throw Error('Unknown command');
    if (!id || p.length !== 2) throw Error('Exactly one card ID is required');
    const route = '/api/cards/' + encodeURIComponent(id);
    const card = await request(route);
    if (cmd === 'show') result = card;
    else if (['claim', 'verify', 'release'].includes(cmd)) {
      if (!v.agent) throw Error('--agent is required');
      result = await request(route + '/' + (cmd === 'verify' ? 'join-verify' : cmd), 'POST', {
        agent: v.agent, note: v.note, finding: v.finding, expectedUpdatedAt: card.updatedAt
      });
    } else {
      let updated = card;
      if (cmd === 'update') {
        const patch = v.file ? await file() : {};
        if (!object(patch)) throw Error('update requires an object');
        if (['id', 'updatedAt', 'createdAt'].some(k => Object.hasOwn(patch, k))) throw Error('Identity/version fields cannot be updated');
        if (!v.file && v.note === undefined) throw Error('update requires --file or --note');
        updated = merge(card, patch);
      }
      if (cmd === 'evidence') {
        if (!v.command || !v.result) throw Error('--command and --result are required');
        updated.evidence.commands.push(`${v.command}: ${v.result}`);
      }
      if (cmd === 'done') {
        if (card.stage !== 'verify') throw Error('done requires stage=verify');
        updated.stage = 'done';
      }
      if (v.note !== undefined) updated.progressNote = v.note;
      result = await request(route, 'PUT', updated);
    }
  }
  console.log(JSON.stringify(v.full || cmd === 'show' || cmd === 'status' ? result :
    result.cards ? { updated: result.updated, ids: result.cards.map(c => c.id) } :
    { id: result.id, stage: result.stage, updatedAt: result.updatedAt }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
