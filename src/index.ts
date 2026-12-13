import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import { triage, byPriority, TIER_LABEL, type Triage } from './core/triage';
import { tenantReply, workOrder, when } from './core/drafts';
import { SAMPLE_LABEL, SAMPLE_REQUESTS } from './core/sample';
import { applyTriage, createRequests, getRequest, openRequests, type Request } from './atlassian';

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

function view(req: Request, t: Triage, timeZone?: string) {
  return {
    request: { key: req.key, summary: req.summary, reporter: req.reporter ?? '', createdAt: req.createdAt, url: req.url ?? '' },
    triage: t,
    respondByText: when(t.respondBy, timeZone),
    applied: req.labels.includes(`fixday-${t.tier}`),
    reply: tenantReply(req, t, timeZone),
    workOrder: workOrder(req, t, timeZone),
  };
}

async function doApply(key: string, timeZone?: string) {
  const req = await getRequest(key);
  const t = triageRequest(req);
  const { dueSet } = await applyTriage(key, `fixday-${t.tier}`, dueDate(t.respondBy, timeZone), triageNote(t, timeZone));
  await kvs.set(`applied:${key}`, { tier: t.tier, at: new Date().toISOString() });
  return { applied: true, key, tier: t.tier, label: `fixday-${t.tier}`, dueDate: dueDate(t.respondBy, timeZone), dueSet };
}

async function queue(projectKey: string, timeZone?: string) {
  const list = (await openRequests(projectKey)).map((req) => ({ req, triage: triageRequest(req) })).sort(byPriority);
  return {
    projectKey,
    counts: { emergency: list.filter((x) => x.triage.tier === 'emergency').length, urgent: list.filter((x) => x.triage.tier === 'urgent').length, routine: list.filter((x) => x.triage.tier === 'routine').length },
    items: list.map(({ req, triage: t }) => ({ key: req.key, summary: req.summary, url: req.url ?? '', tier: t.tier, reason: t.reason, safetyLine: t.safetyLine, trade: t.tradeName, respondBy: t.respondBy, respondByText: when(t.respondBy, timeZone), applied: req.labels.includes(`fixday-${t.tier}`), unit: t.unit ?? '' })),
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
    const req = await getRequest(key);
    return view(req, triageRequest(req), ctx(context).timezone);
  } catch (e) {
    return fail(e);
  }
});

resolver.define('apply', async ({ context }) => {
  const key = ctx(context).extension?.issue?.key;
  if (!key) return { error: 'Open Fixday from a request.' };
  try {
    return await doApply(key, ctx(context).timezone);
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
    const todo = q.items.filter((i) => !i.applied).slice(0, 20);
    const done: string[] = [];
    const failed: string[] = [];
    for (const item of todo) {
      try {
        await doApply(item.key, ctx(context).timezone);
        done.push(item.key);
      } catch {
        failed.push(item.key);
      }
    }
    return { done, failed };
  } catch (e) {
    return fail(e);
  }
});

export const handler = resolver.getDefinitions();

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
    const req = await getRequest(key);
    const t = triageRequest(req);
    return { key, summary: req.summary, tier: TIER_LABEL[t.tier], safetyRule: t.safetyLine, reason: t.reason, alsoMentioned: t.alsoMatched, send: t.tradeName, respondBy: when(t.respondBy), ...(t.safety ? { tellTenantNow: t.safety } : {}), ...(t.unit ? { unit: t.unit } : {}), url: req.url ?? '' };
  } catch (e) {
    return fail(e);
  }
}

export async function actionDraftReply(payload: any) {
  const key = keyFrom(payload);
  if (!key) return NEED_KEY;
  try {
    const req = await getRequest(key);
    const t = triageRequest(req);
    return { key, tier: TIER_LABEL[t.tier], draft: tenantReply(req, t), ...(t.safety ? { safetyLineMustStay: t.safety } : {}) };
  } catch (e) {
    return fail(e);
  }
}

export async function actionDraftWorkOrder(payload: any) {
  const key = keyFrom(payload);
  if (!key) return NEED_KEY;
  try {
    const req = await getRequest(key);
    const t = triageRequest(req);
    return { key, tier: TIER_LABEL[t.tier], trade: t.tradeName, draft: workOrder(req, t) };
  } catch (e) {
    return fail(e);
  }
}

export async function actionApplyTriage(payload: any) {
  const key = keyFrom(payload);
  if (!key) return NEED_KEY;
  try {
    return await doApply(key);
  } catch (e) {
    return fail(e);
  }
}

export async function actionQueue(payload: any) {
  const projectKey = String(payload?.projectKey ?? '').trim().toUpperCase();
  if (!PROJECT_KEY.test(projectKey)) return { error: 'Give me the project key, like MAINT.' };
  try {
    const q = await queue(projectKey);
    return { ...q, items: q.items.slice(0, 15).map(({ key, summary, tier, reason, trade, respondByText, safetyLine }) => ({ key, summary, tier: TIER_LABEL[tier], safetyRule: safetyLine, reason, send: trade, respondBy: respondByText })) };
  } catch (e) {
    return fail(e);
  }
}
