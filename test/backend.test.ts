// Integration test: bundle the real Forge backend with esbuild, swap the Forge SDK for
// fakes, and drive the resolvers and Rovo actions against an in-memory Jira.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { SAMPLE_LABEL, SAMPLE_REQUESTS } from '../src/core/sample.ts';

const root = new URL('..', import.meta.url).pathname;
const out = `${root}.test-out/backend.cjs`;
mkdirSync(`${root}.test-out`, { recursive: true });

interface Issue { key: string; summary: string; description: string; created: string; labels: string[]; duedate?: string; done?: boolean; comments: { body: any; properties?: any[] }[] }
let issues: Map<string, Issue>;
let hideDueDate: boolean;
let readOnly: boolean;
let labelsLocked: boolean;
let userZone: string | undefined;
let nextNum: number;
let lastJql: string;

const adf = (text: string) => ({ type: 'doc', version: 1, content: text.split('\n').map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })) });
const adfToText = (doc: any): string => (doc?.content ?? []).map((p: any) => (p.content ?? []).map((n: any) => (n.type === 'hardBreak' ? '\n' : n.text ?? '')).join('')).join('\n\n');

function issueJson(i: Issue) {
  return { key: i.key, fields: { summary: i.summary, description: adf(i.description), created: i.created, reporter: { displayName: 'Maria Lopez' }, labels: i.labels, project: { key: 'MAINT' }, status: { statusCategory: { key: i.done ? 'done' : 'new' } } } };
}

const g = globalThis as Record<string, unknown>;
g.__fake = {
  calls: [] as string[],
  confluence: () => ({ status: 404, body: {} }),
  jira: (path: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    if (path === '/rest/api/3/myself') return userZone ? { status: 200, body: { timeZone: userZone } } : { status: 401, body: {} };
    if (path === '/rest/api/3/serverInfo') return { status: 200, body: { baseUrl: 'https://acme.atlassian.net' } };
    if (path === '/rest/api/3/search/jql' && method === 'POST') {
      lastJql = JSON.parse(init!.body!).jql;
      return { status: 200, body: { issues: [...issues.values()].filter((i) => !i.done).reverse().map(issueJson) } };
    }
    if (path === '/rest/api/3/project/MAINT') return { status: 200, body: { issueTypes: [{ id: '1', name: 'Epic' }, { id: '2', name: 'Task' }, { id: '3', name: 'Service Request' }, { id: '4', name: 'Sub-task', subtask: true }] } };
    if (path.startsWith('/rest/api/3/project/')) return { status: 404, body: {} };
    if (path === '/rest/api/3/issue/bulk' && method === 'POST') {
      if (readOnly) return { status: 403, body: {} };
      const b = JSON.parse(init!.body!);
      const made = b.issueUpdates.map((u: any) => {
        assert.equal(u.fields.issuetype.id, '3');
        const key = `MAINT-${nextNum++}`;
        issues.set(key, { key, summary: u.fields.summary, description: adfToText(u.fields.description), created: new Date().toISOString(), labels: u.fields.labels, comments: [] });
        return { key };
      });
      return { status: 201, body: { issues: made, errors: [] } };
    }
    const comment = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/comment$/.exec(path);
    if (comment && method === 'POST') {
      const b = JSON.parse(init!.body!);
      issues.get(comment[1])!.comments.push({ body: b.body, properties: b.properties });
      return { status: 201, body: {} };
    }
    const one = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)(\?|$)/.exec(path);
    if (one) {
      const i = issues.get(one[1]);
      if (!i) return { status: 404, body: {} };
      if (method === 'GET') return { status: 200, body: issueJson(i) };
      if (method === 'PUT') {
        if (readOnly) return { status: 403, body: {} };
        const b = JSON.parse(init!.body!);
        if (labelsLocked) return { status: 400, body: { errors: { labels: 'Field labels cannot be set.' } } };
        if (b.fields?.duedate && hideDueDate) return { status: 400, body: { errors: { duedate: 'Field cannot be set.' } } };
        for (const op of b.update?.labels ?? []) {
          if (op.add && !i.labels.includes(op.add)) i.labels.push(op.add);
          if (op.remove) i.labels = i.labels.filter((l) => l !== op.remove);
        }
        if (b.fields?.duedate) i.duedate = b.fields.duedate;
        return { status: 204, body: {} };
      }
    }
    return { status: 500, body: { path } };
  },
};

let app: any;
before(() => {
  buildSync({
    entryPoints: [`${root}src/index.ts`],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    logLevel: 'silent',
    alias: {
      '@forge/api': `${root}test/fakes/forge-api.ts`,
      '@forge/kvs': `${root}test/fakes/forge-kvs.ts`,
      '@forge/resolver': `${root}test/fakes/forge-resolver.ts`,
    },
  });
  app = createRequire(import.meta.url)(out);
});

const HOUR = 3_600_000;
function add(summary: string, description: string, hoursAgo = 1, done = false): string {
  const key = `MAINT-${nextNum++}`;
  issues.set(key, { key, summary, description, created: new Date(Date.now() - hoursAgo * HOUR).toISOString(), labels: [], comments: [], done });
  return key;
}

beforeEach(() => {
  issues = new Map();
  hideDueDate = false;
  readOnly = false;
  labelsLocked = false;
  userZone = undefined;
  nextNum = 1;
  (g.__kvs as Map<string, unknown> | undefined)?.clear();
  lastJql = '';
});

const call = (functionKey: string, context: unknown, payload: unknown = {}) => app.handler({ call: { functionKey, payload }, context });
const onIssue = (key: string) => ({ timezone: 'America/Los_Angeles', extension: { issue: { key } } });
const onProject = { timezone: 'America/Los_Angeles', extension: { project: { key: 'MAINT' } } };

test('panel triages the open request and drafts the reply and work order', async () => {
  const key = add('Water dripping from the ceiling light', 'Apt 12. Water is coming out of the bathroom light fixture.');
  const v = await call('panel', onIssue(key));
  assert.equal(v.triage.tier, 'emergency');
  assert.equal(v.triage.ruleId, 'water-electric');
  assert.equal(v.triage.unit, '12');
  assert.equal(v.request.url, `https://acme.atlassian.net/browse/${key}`);
  assert.equal(v.applied, false);
  assert.ok(v.reply.includes(v.triage.safety));
  assert.match(v.workOrder, /Electrician/);
  assert.match(v.respondByText, /\d/);
});

test('panel and apply explain a missing request instead of throwing', async () => {
  assert.match((await call('panel', onIssue('MAINT-99'))).error, /not found/);
  assert.match((await call('panel', {})).error, /Open Fixday from a request/);
  assert.match((await call('apply', onIssue('MAINT-99'))).error, /not found/);
});

test('apply labels the tier, sets the due date and adds an internal note', async () => {
  const key = add('No hot water', 'Apartment 4.', 2);
  issues.get(key)!.labels.push('fixday-routine', 'tenant-portal');
  const r = await call('apply', onIssue(key));
  assert.equal(r.label, 'fixday-urgent');
  assert.equal(r.dueSet, true);
  const i = issues.get(key)!;
  assert.deepEqual(i.labels.sort(), ['fixday-urgent', 'tenant-portal']);
  assert.match(i.duedate!, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(i.comments.length, 1);
  assert.deepEqual(i.comments[0].properties, [{ key: 'sd.public.comment', value: { internal: true } }]);
  assert.match(adfToText(i.comments[0].body), /Fixday triage: URGENT/);
  assert.equal((await call('panel', onIssue(key))).applied, true);
});

test('apply still labels when the request type hides the due date, and puts the date in the note', async () => {
  hideDueDate = true;
  const key = add('Smell of gas in the kitchen', 'Unit 3B');
  const r = await call('apply', onIssue(key));
  assert.equal(r.dueSet, false);
  const i = issues.get(key)!;
  assert.deepEqual(i.labels, ['fixday-emergency']);
  assert.equal(i.duedate, undefined);
  const note = adfToText(i.comments[0].body);
  assert.match(note, /safety rule, cannot be lowered/);
  assert.match(note, /Due \d{4}-\d{2}-\d{2}/);
  assert.match(note, /Leave the unit now/);
});

test('apply reports a permission problem in plain words', async () => {
  readOnly = true;
  const key = add('Faucet drips', 'Unit 2C');
  assert.match((await call('apply', onIssue(key))).error, /cannot edit/);
});

test('queue sorts emergencies first, counts tiers, and skips closed requests', async () => {
  add('Kitchen faucet dripping', 'Unit 2C', 5);
  add('No hot water', 'Apartment 4', 1);
  add('Heat not working', 'It is freezing in here', 3);
  add('Smell of gas', 'Unit 3B', 0.5);
  add('Smell of gas', 'Old one', 100, true);
  const q = await call('queue', onProject);
  assert.match(lastJql, /project = "MAINT" AND statusCategory != Done/);
  assert.deepEqual(q.counts, { emergency: 2, urgent: 1, routine: 1 });
  assert.deepEqual(q.items.map((i: any) => i.summary), ['Heat not working', 'Smell of gas', 'No hot water', 'Kitchen faucet dripping']);
  assert.equal(q.items[1].unit, '3B');
});

test('create sample requests fills an empty project with every tier', async () => {
  const empty = await call('queue', onProject);
  assert.deepEqual(empty.items, []);
  const r = await call('createSamples', onProject);
  assert.equal(r.created.length, SAMPLE_REQUESTS.length);
  for (const k of r.created) assert.deepEqual(issues.get(k)!.labels, [SAMPLE_LABEL]);
  const q = await call('queue', onProject);
  assert.ok(q.counts.emergency >= 2 && q.counts.urgent >= 1 && q.counts.routine >= 2, JSON.stringify(q.counts));
  assert.equal(q.items[0].tier, 'emergency');
});

test('create samples on a missing project or without permission says why', async () => {
  assert.match((await call('createSamples', { extension: { project: { key: 'NOPE' } } })).error, /No Jira project/);
  readOnly = true;
  assert.match((await call('createSamples', onProject)).error, /cannot create/);
});

test('apply all labels every unapplied request once', async () => {
  const a = add('Smell of gas', 'Unit 3B');
  const b = add('Kitchen faucet dripping', 'Unit 2C');
  await call('apply', onIssue(a));
  const r = await call('applyAll', onProject);
  assert.deepEqual(r.done, [b]);
  assert.deepEqual(r.failed, []);
  assert.equal(issues.get(a)!.comments.length, 1);
  assert.deepEqual(issues.get(b)!.labels, ['fixday-routine']);
  const again = await call('applyAll', onProject);
  assert.deepEqual(again.done, []);
});

test('Rovo actions: triage, drafts, apply and queue', async () => {
  const key = add('Heat not working', 'Unit 7A. Furnace stopped, about 50F inside.');
  const tr = await app.actionTriage({ issueKey: key.toLowerCase() });
  assert.equal(tr.tier, 'Emergency');
  assert.equal(tr.safetyRule, true);
  assert.equal(tr.unit, '7A');
  assert.ok(tr.tellTenantNow);
  const fromContext = await app.actionTriage({ issueKey: '', context: { jira: { issueKey: key } } });
  assert.equal(fromContext.key, key);
  const reply = await app.actionDraftReply({ issueKey: key });
  assert.ok(reply.draft.includes(reply.safetyLineMustStay));
  const order = await app.actionDraftWorkOrder({ issueKey: key });
  assert.match(order.trade, /HVAC/);
  assert.match(order.draft, /7A/);
  const applied = await app.actionApplyTriage({ issueKey: key });
  assert.equal(applied.label, 'fixday-emergency');
  const q = await app.actionQueue({ projectKey: 'maint' });
  assert.equal(q.items[0].key, key);
  assert.match((await app.actionTriage({ issueKey: 'not a key' })).error, /give me its key/);
  assert.match((await app.actionQueue({ projectKey: 'bad key!' })).error, /project key/);
});

test('apply explains when the request type will not take labels', async () => {
  labelsLocked = true;
  const key = add('Faucet drips', 'Unit 2C');
  assert.match((await call('apply', onIssue(key))).error, /Add the Labels field/);
});

test('Rovo dates use the signed-in user\'s time zone', async () => {
  const key = add('No hot water', 'Apartment 4', 0);
  const pacific = await app.actionTriage({ issueKey: key });
  assert.match(pacific.respondBy, /Pacific time/);
  userZone = 'America/New_York';
  const eastern = await app.actionTriage({ issueKey: key });
  assert.match(eastern.respondBy, /America\/New_York/);
  assert.notEqual(eastern.respondBy.split(' (')[0], pacific.respondBy.split(' (')[0]);
  const q = await app.actionQueue({ context: { jira: { projectKey: 'MAINT' } } });
  assert.equal(q.items[0].key, key);
});

test('auto-triage labels new requests only after it is switched on', async () => {
  const first = add('Smell of gas in the kitchen', 'Unit 3B');
  const off = await app.onIssueCreated({ issue: { key: first, fields: { project: { key: 'MAINT' } } } });
  assert.equal(off.skipped, 'auto-triage is off');
  assert.deepEqual(issues.get(first)!.labels, []);
  assert.equal((await call('queue', onProject)).auto, false);
  assert.deepEqual(await call('setAuto', onProject, { on: true }), { auto: true });
  assert.equal((await call('queue', onProject)).auto, true);
  const second = add('No hot water', 'Apartment 4');
  const on = await app.onIssueCreated({ issue: { key: second, fields: { project: { key: 'MAINT' } } } });
  assert.equal(on.label, 'fixday-urgent');
  assert.deepEqual(issues.get(second)!.labels, ['fixday-urgent']);
  assert.equal(issues.get(second)!.comments.length, 1);
  assert.equal((await app.onIssueCreated({})).skipped, 'no issue');
  await call('setAuto', onProject, { on: false });
  const third = add('Faucet drips', 'Unit 2C');
  assert.equal((await app.onIssueCreated({ issue: { key: third, fields: { project: { key: 'MAINT' } } } })).skipped, 'auto-triage is off');
});

test('a tier a person set by hand is shown and kept, unless they ask to replace it', async () => {
  const key = add('Kitchen faucet dripping', 'Unit 2C');
  issues.get(key)!.labels.push('fixday-urgent');
  const v = await call('panel', onIssue(key));
  assert.equal(v.override, 'urgent');
  assert.equal(v.applied, false);
  const q = await call('queue', onProject);
  assert.equal(q.items[0].override, 'urgent');
  assert.equal(q.items[0].applied, false);
  assert.equal(q.handSet, 1);
  assert.deepEqual((await call('applyAll', onProject)).done, []);
  const kept = await app.actionApplyTriage({ issueKey: key });
  assert.equal(kept.override, 'urgent');
  assert.deepEqual(issues.get(key)!.labels, ['fixday-urgent']);
  const replaced = await app.actionApplyTriage({ issueKey: key, replaceManagerTier: true });
  assert.equal(replaced.label, 'fixday-routine');
  assert.deepEqual(issues.get(key)!.labels, ['fixday-routine']);
});

test('a hand-set label never holds a safety emergency below emergency', async () => {
  const key = add('I smell gas in the hallway', 'Unit 3B');
  issues.get(key)!.labels.push('fixday-routine');
  const v = await call('panel', onIssue(key));
  assert.equal(v.triage.tier, 'emergency');
  assert.equal(v.override, undefined);
  const applied = await app.actionApplyTriage({ issueKey: key });
  assert.equal(applied.label, 'fixday-emergency');
  assert.deepEqual(issues.get(key)!.labels, ['fixday-emergency']);
});

test('applying twice adds no second note', async () => {
  const key = add('No hot water', 'Apartment 4');
  await call('apply', onIssue(key));
  const again = await call('apply', onIssue(key));
  assert.equal(again.unchanged, true);
  assert.equal(issues.get(key)!.comments.length, 1);
});

test('check-reply catches a rewrite that dropped the safety line', async () => {
  const key = add('Smell of gas in the kitchen', 'Unit 3B');
  const { draft, safetyLineMustStay } = await app.actionDraftReply({ issueKey: key });
  assert.deepEqual((await app.actionCheckReply({ issueKey: key, reply: draft })).ok, true);
  const warm = `Hi Maria, so sorry about this! Please get out and stay safe. We will be there soon. ${key}`;
  const bad = await app.actionCheckReply({ issueKey: key, reply: warm });
  assert.equal(bad.ok, false);
  assert.ok(bad.missing.includes(safetyLineMustStay));
  assert.ok(bad.missing.some((m: string) => /911/.test(m)));
  const wrapped = draft.replace(/ /g, '\n');
  assert.equal((await app.actionCheckReply({ issueKey: key, reply: wrapped })).ok, true);
  assert.match((await app.actionCheckReply({ issueKey: key, reply: ' ' })).error, /reply text/);
});

test('auto-triage uses the time zone of the person who switched it on', async () => {
  await call('setAuto', { timezone: 'America/New_York', extension: { project: { key: 'MAINT' } } }, { on: true });
  const key = add('Smell of gas', 'Unit 3B');
  await app.onIssueCreated({ issue: { key, fields: { project: { key: 'MAINT' } } } });
  const note = adfToText(issues.get(key)!.comments[0].body);
  assert.match(note, /Respond by: /);
  const created = Date.parse(issues.get(key)!.created) + 4 * HOUR;
  const eastern = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(new Date(created));
  assert.ok(note.includes(eastern), `${note} should include ${eastern}`);
});

test('Fixday\'s own older label is not mistaken for a hand-set tier after the request changes', async () => {
  const key = add('Kitchen faucet dripping', 'Unit 2C');
  await call('apply', onIssue(key));
  assert.deepEqual(issues.get(key)!.labels, ['fixday-routine']);
  issues.get(key)!.description = 'Unit 2C. Now I smell gas near the stove too.';
  const v = await call('panel', onIssue(key));
  assert.equal(v.triage.tier, 'emergency');
  assert.equal(v.override, undefined);
  assert.equal(v.applied, false);
  const r = await app.actionApplyTriage({ issueKey: key });
  assert.equal(r.label, 'fixday-emergency');
  assert.deepEqual(issues.get(key)!.labels, ['fixday-emergency']);
});

test('a half-finished apply (label set, note failed) can be finished later', async () => {
  const key = add('No hot water', 'Apartment 4');
  issues.get(key)!.labels.push('fixday-urgent'); // as if the label went through and the note did not
  const v = await call('panel', onIssue(key));
  assert.equal(v.applied, false);
  assert.equal(v.override, undefined);
  const r = await call('apply', onIssue(key));
  assert.equal(r.unchanged, undefined);
  assert.equal(issues.get(key)!.comments.length, 1);
  assert.equal((await call('panel', onIssue(key))).applied, true);
});

test('auto-triage still works for a project switched on by an older version', async () => {
  (g.__kvs as Map<string, unknown>).set('auto:MAINT', true);
  assert.equal((await call('queue', onProject)).auto, true);
  const key = add('Smell of gas', 'Unit 3B');
  const r = await app.onIssueCreated({ issue: { key, fields: { project: { key: 'MAINT' } } } });
  assert.equal(r.label, 'fixday-emergency');
});

test('check-reply wants the exact key, the respond-by time and the 911 line on every reply', async () => {
  for (let i = 0; i < 11; i++) add('Kitchen faucet dripping', 'Unit 2C');
  const key = 'MAINT-1';
  const { draft } = await app.actionDraftReply({ issueKey: key });
  assert.equal((await app.actionCheckReply({ issueKey: key, reply: draft })).ok, true);
  const wrongKey = draft.replace(/MAINT-1\b/, 'MAINT-11');
  const r1 = await app.actionCheckReply({ issueKey: key, reply: wrongKey });
  assert.ok(r1.missing.some((m: string) => m.startsWith('Reference')), JSON.stringify(r1));
  const noTime = draft.replace(/by [A-Z][a-z]{2}, [A-Z][a-z]{2} \d+, \d+:\d{2} [AP]M/, 'soon');
  assert.ok((await app.actionCheckReply({ issueKey: key, reply: noTime })).missing.some((m: string) => /respond-by/.test(m)));
  const no911 = draft.replace(/ If anyone is in danger, call 911 first\./, '');
  assert.ok((await app.actionCheckReply({ issueKey: key, reply: no911 })).missing.some((m: string) => /911/.test(m)));
});
