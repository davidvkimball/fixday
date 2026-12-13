import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { triage, byPriority, TIER_LABEL, type Triage } from './core/triage';
import { tenantReply, workOrder, when } from './core/drafts';
import { SAMPLE_LABEL, SAMPLE_REQUESTS } from './core/sample';
import { applyTriage, createRequests, getRequest, openRequests, type Caller, type Request, userTimeZone } from './atlassian';

const fail = (e: unknown) => ({ error: e instanceof Error ? e.message : 'Something went wrong. Try again.' });
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,19}-\d+$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,19}$/;

/** Triage a request from its own words; the date it came in sets the deadline. */
export function triageRequest(req: Request): Triage {
  return triage(`${req.summary}\n${req.description}`, { createdAt: req.createdAt });
}

/** The calendar date (in the manager's zone) the first response is due, for Jira's due date field. */
export function dueDate(iso: string, timeZone = 'America/Los_Angeles'): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

function triageNote(t: Triage, timeZone?: string): string {
  return [
    `Fixday triage: ${TIER_LABEL[t.tier].toUpperCase()}${t.safetyLine ? ' (safety rule, cannot be lowered)' : ''}`,
    `Reason: ${t.reason}${t.alsoMatched.length ? `. Also mentioned: ${t.alsoMatched.join(', ')}` : ''}`,
    `Send: ${t.tradeName}`,
    `Respond by: ${when(t.respondBy, timeZone)}`,
    ...(t.safety ? [`Tell the tenant now: ${t.safety}`] : []),
  ].join('\n');
}

const TIERS = ['emergency', 'urgent', 'routine'] as const;
type Tier = Triage['tier'];

/** The tier label on the request (set by Fixday or by a person), if any. */
function labelled(req: Request): Tier | undefined {
  return TIERS.find((tier) => req.labels.includes(`fixday-${tier}`));
}

/** What Fixday last applied to a request in full (label, due date and note). */
const appliedKey = (key: string) => `applied:${key}`;
async function lastApplied(key: string): Promise<Tier | undefined> {
  const v = (await kvs.get(appliedKey(key))) as { tier?: Tier } | undefined;
  return v?.tier;
}

/**
 * Where a request stands. applied: Fixday's current tier is on it and Fixday finished applying it.
 * override: a person put a different tier label on it (not one Fixday wrote), except on a safety emergency. Anything else can be applied.
 */
function standing(req: Request, t: Triage, last: Tier | undefined): { applied: boolean; override?: Tier } {
  const set = labelled(req);
  if (set === t.tier && last === t.tier) return { applied: true };
  // A safety emergency (gas, CO, trapped...) is never held below emergency by a label, whoever set it.
  if (set && set !== t.tier && set !== last && !(t.safetyLine && t.tier === 'emergency')) return { applied: false, override: set };
  return { applied: false };
}

function view(req: Request, t: Triage, last: Tier | undefined, timeZone?: string) {
  return {
    request: { key: req.key, summary: req.summary, reporter: req.reporter ?? '', createdAt: req.createdAt, url: req.url ?? '' },
    triage: t,
    respondByText: when(t.respondBy, timeZone),
    // A person changed the tier label by hand: show it, never undo it silently.
    ...standing(req, t, last),
    reply: tenantReply(req, t, timeZone),
    workOrder: workOrder(req, t, timeZone),
  };
}

async function doApply(key: string, timeZone?: string, as: Caller = 'user', opts: { replaceOverride?: boolean } = {}) {
  const [req, last] = await Promise.all([getRequest(key, as), lastApplied(key)]);
  const t = triageRequest(req);
  const label = `fixday-${t.tier}`;
  const due = dueDate(t.respondBy, timeZone);
  const st = standing(req, t, last);
  // Already applied in full with the same tier: nothing to write, so no second note.
  if (st.applied) return { applied: true, unchanged: true, key, tier: t.tier, label, dueDate: due };
  // A person set a different tier: keep it unless they explicitly asked Fixday to replace it.
  if (st.override && !opts.replaceOverride) return { applied: false, override: st.override, key, tier: t.tier, label, dueDate: due };
  const { dueSet } = await applyTriage(key, label, due, triageNote(t, timeZone), as);
  // Recorded only after the label, due date and note all went through, so a half-finished apply can be retried.
  await kvs.set(appliedKey(key), { tier: t.tier, at: new Date().toISOString() });
  return { applied: true, key, tier: t.tier, label, dueDate: due, dueSet };
}

const autoKey = (projectKey: string) => `auto:${projectKey}`;
/** The project's auto-triage switch, with the time zone of the person who turned it on. */
async function autoSetting(projectKey: string): Promise<{ on: boolean; timeZone?: string }> {
  const v = (await kvs.get(autoKey(projectKey))) as { on?: boolean; timeZone?: string } | boolean | undefined;
  // Older installs stored a bare true.
  if (typeof v === 'boolean') return { on: v };
  return { on: v?.on === true, ...(v?.timeZone ? { timeZone: v.timeZone } : {}) };
}

async function queue(projectKey: string, timeZone?: string) {
  const auto = (await autoSetting(projectKey)).on;
  const reqs = await openRequests(projectKey);
  const lasts = await Promise.all(reqs.map((r) => lastApplied(r.key)));
  const list = reqs.map((req, i) => ({ req, triage: triageRequest(req), last: lasts[i] })).sort(byPriority);
  const items = list.map(({ req, triage: t, last }) => {
    const st = standing(req, t, last);
    return { key: req.key, summary: req.summary, url: req.url ?? '', tier: t.tier, reason: t.reason, safetyLine: t.safetyLine, trade: t.tradeName, respondBy: t.respondBy, respondByText: when(t.respondBy, timeZone), applied: st.applied, override: st.override, unit: t.unit ?? '' };
  });
  return {
    projectKey,
    auto,
    // Counts follow Fixday's rules; requests a person set by hand are counted separately.
    counts: { emergency: items.filter((x) => x.tier === 'emergency').length, urgent: items.filter((x) => x.tier === 'urgent').length, routine: items.filter((x) => x.tier === 'routine').length },
    handSet: items.filter((x) => x.override).length,
    items,
  };
}

async function samples(projectKey: string) {
  const keys = await createRequests(projectKey, SAMPLE_REQUESTS, SAMPLE_LABEL);
  return { created: keys };
}

// ---- UI resolver: issue panel and project page ----

const resolver = new Resolver();
const ctx = (context: unknown) => context as { timezone?: string; extension?: { issue?: { key?: string }; project?: { key?: string } } };

resolver.define('panel', async ({ context }) => {
  const key = ctx(context).extension?.issue?.key;
  if (!key) return { error: 'Open Fixday from a request.' };
  try {
    const [req, last] = await Promise.all([getRequest(key), lastApplied(key)]);
    return view(req, triageRequest(req), last, ctx(context).timezone);
  } catch (e) {
    return fail(e);
  }
});

resolver.define('apply', async ({ context }) => {
  const key = ctx(context).extension?.issue?.key;
  if (!key) return { error: 'Open Fixday from a request.' };
  try {
    return await doApply(key, ctx(context).timezone, 'user', { replaceOverride: true });
  } catch (e) {
    return fail(e);
  }
});

resolver.define('queue', async ({ context }) => {
  const key = ctx(context).extension?.project?.key;
  if (!key) return { error: 'Open Fixday from a project.' };
  try {
    return await queue(key, ctx(context).timezone);
  } catch (e) {
    return fail(e);
  }
});

resolver.define('createSamples', async ({ context }) => {
  const key = ctx(context).extension?.project?.key;
  if (!key) return { error: 'Open Fixday from a project.' };
  try {
    return await samples(key);
  } catch (e) {
    return fail(e);
  }
});

resolver.define('applyAll', async ({ context }) => {
  const key = ctx(context).extension?.project?.key;
  if (!key) return { error: 'Open Fixday from a project.' };
  try {
    const q = await queue(key, ctx(context).timezone);
    const todo = q.items.filter((i) => !i.applied && !i.override).slice(0, 20);
    const done: string[] = [];
    const failed: string[] = [];
    // Four at a time keeps 20 requests well inside Forge's 25 second limit.
    for (let i = 0; i < todo.length; i += 4) {
      const batch = todo.slice(i, i + 4);
      const results = await Promise.allSettled(batch.map((item) => doApply(item.key, ctx(context).timezone)));
      results.forEach((r, j) => (r.status === 'fulfilled' ? done : failed).push(batch[j].key));
    }
    return { done, failed };
  } catch (e) {
    return fail(e);
  }
});

resolver.define('setAuto', async ({ context, payload }) => {
  const key = ctx(context).extension?.project?.key;
  if (!key) return { error: 'Open Fixday from a project.' };
  const on = (payload as { on?: unknown })?.on === true;
  const timeZone = ctx(context).timezone;
  await kvs.set(autoKey(key), { on, ...(timeZone ? { timeZone } : {}) });
  return { auto: on };
});

export const handler = resolver.getDefinitions();

// ---- Auto-triage: new requests in projects that switched it on ----

/** Jira's issue created event. Runs as the app, so it needs no one signed in. */
export async function onIssueCreated(event: any) {
  const key = String(event?.issue?.key ?? '');
  const projectKey = String(event?.issue?.fields?.project?.key ?? key.split('-')[0] ?? '');
  if (!ISSUE_KEY.test(key) || !PROJECT_KEY.test(projectKey)) return { skipped: 'no issue' };
  const auto = await autoSetting(projectKey);
  if (!auto.on) return { skipped: 'auto-triage is off' };
  try {
    return await doApply(key, auto.timeZone, 'app');
  } catch (e) {
    console.error(`Fixday auto-triage failed for ${key}`, e);
    return fail(e);
  }
}

// ---- Rovo actions ----

function keyFrom(payload: any): string | undefined {
  // || not ??: Rovo can send an empty key, which means "the request the user is looking at".
  const raw = payload?.issueKey || payload?.context?.jira?.issueKey;
  const key = raw ? String(raw).trim().toUpperCase() : '';
  return ISSUE_KEY.test(key) ? key : undefined;
}

const NEED_KEY = { error: 'Open a request, or give me its key, like MAINT-12.' };

export async function actionTriage(payload: any) {
  const key = keyFrom(payload);
  if (!key) return NEED_KEY;
  try {
    const [req, tz] = await Promise.all([getRequest(key), userTimeZone()]);
    const t = triageRequest(req);
    return { key, summary: req.summary, tier: TIER_LABEL[t.tier], safetyRule: t.safetyLine, reason: t.reason, alsoMentioned: t.alsoMatched, send: t.tradeName, respondBy: `${when(t.respondBy, tz)}${tz ? ` (${tz})` : ' (Pacific time)'}`, ...(t.safety ? { tellTenantNow: t.safety } : {}), ...(t.unit ? { unit: t.unit } : {}), url: req.url ?? '' };
  } catch (e) {
    return fail(e);
  }
}

export async function actionDraftReply(payload: any) {
  const key = keyFrom(payload);
  if (!key) return NEED_KEY;
  try {
    const [req, tz] = await Promise.all([getRequest(key), userTimeZone()]);
    const t = triageRequest(req);
    return { key, tier: TIER_LABEL[t.tier], draft: tenantReply(req, t, tz), ...(t.safety ? { safetyLineMustStay: t.safety } : {}) };
  } catch (e) {
    return fail(e);
  }
}

export async function actionDraftWorkOrder(payload: any) {
  const key = keyFrom(payload);
  if (!key) return NEED_KEY;
  try {
    const [req, tz] = await Promise.all([getRequest(key), userTimeZone()]);
    const t = triageRequest(req);
    return { key, tier: TIER_LABEL[t.tier], trade: t.tradeName, draft: workOrder(req, t, tz) };
  } catch (e) {
    return fail(e);
  }
}

export async function actionApplyTriage(payload: any) {
  const key = keyFrom(payload);
  if (!key) return NEED_KEY;
  try {
    return await doApply(key, await userTimeZone(), 'user', { replaceOverride: payload?.replaceManagerTier === true || payload?.replaceManagerTier === 'true' });
  } catch (e) {
    return fail(e);
  }
}

export async function actionQueue(payload: any) {
  const projectKey = String(payload?.projectKey || payload?.context?.jira?.projectKey || '').trim().toUpperCase();
  if (!PROJECT_KEY.test(projectKey)) return { error: 'Give me the project key, like MAINT.' };
  try {
    const q = await queue(projectKey, await userTimeZone());
    return { ...q, items: q.items.slice(0, 15).map(({ key, summary, tier, reason, trade, respondByText, safetyLine }) => ({ key, summary, tier: TIER_LABEL[tier], safetyRule: safetyLine, reason, send: trade, respondBy: respondByText })) };
  } catch (e) {
    return fail(e);
  }
}

/** Checks a reply the agent rewrote: the safety sentence must be there word for word, plus the reference. */
export function checkReplyText(reply: string, t: Triage, key: string, timeZone?: string): { ok: boolean; missing: string[] } {
  const norm = (x: string) => x.replace(/\s+/g, ' ').trim();
  const text = norm(reply);
  const missing: string[] = [];
  if (t.safety && !text.includes(norm(t.safety))) missing.push(t.safety);
  const by = when(t.respondBy, timeZone);
  if (!text.includes(by)) missing.push(`The respond-by time: ${by}`);
  if (!new RegExp(`(^|[^A-Z0-9-])${key}(?![0-9])`).test(text)) missing.push(`Reference: ${key}`);
  if (!/\b911\b/.test(text)) missing.push('If anyone is in danger, call 911 first.');
  return { ok: missing.length === 0, missing };
}

export async function actionCheckReply(payload: any) {
  const key = keyFrom(payload);
  if (!key) return NEED_KEY;
  const reply = String(payload?.reply ?? '');
  if (!reply.trim()) return { error: 'Give me the reply text to check.' };
  try {
    const [req, tz] = await Promise.all([getRequest(key), userTimeZone()]);
    const t = triageRequest(req);
    const r = checkReplyText(reply, t, key, tz);
    return { key, tier: TIER_LABEL[t.tier], ...r, ...(r.ok ? {} : { fix: 'Put each missing line back exactly as written before showing the reply.' }) };
  } catch (e) {
    return fail(e);
  }
}
