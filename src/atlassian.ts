import api, { route } from '@forge/api';
import type { RequestInfo } from './core/drafts';

// ---- Reading requests ----

/** Plain text from Atlassian Document Format (descriptions and comments). */
export function adfText(node: unknown): string {
  if (!node || typeof node !== 'object') return typeof node === 'string' ? node : '';
  const n = node as { type?: string; text?: string; content?: unknown[] };
  if (n.type === 'text') return n.text ?? '';
  const inner = (n.content ?? []).map(adfText).join(n.type === 'doc' ? '\n' : '');
  return n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem' ? `${inner}\n` : inner;
}

interface IssueJson {
  key: string;
  fields: { summary?: string; description?: unknown; created?: string; reporter?: { displayName?: string }; labels?: string[]; project?: { key: string }; status?: { statusCategory?: { key?: string } } };
}

export interface Request extends RequestInfo {
  labels: string[];
  projectKey: string;
  done: boolean;
}

const FIELDS = 'summary,description,created,reporter,labels,project,status';

/** Who makes the call: the signed-in user (screens and agent), or the app itself (the auto-triage trigger). */
export type Caller = 'user' | 'app';
const jira = (as: Caller) => (as === 'app' ? api.asApp() : api.asUser());

function toRequest(j: IssueJson, site: string): Request {
  return {
    key: j.key,
    summary: j.fields.summary ?? '',
    description: adfText(j.fields.description).trim(),
    reporter: j.fields.reporter?.displayName,
    createdAt: j.fields.created ? new Date(j.fields.created).toISOString() : new Date().toISOString(),
    url: site ? `${site}/browse/${j.key}` : undefined,
    labels: j.fields.labels ?? [],
    projectKey: j.fields.project?.key ?? j.key.split('-')[0],
    done: j.fields.status?.statusCategory?.key === 'done',
  };
}

let siteCache = '';
/** The site root, like https://acme.atlassian.net, for links. */
export async function siteUrl(): Promise<string> {
  if (siteCache) return siteCache;
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } });
    if (res.ok) siteCache = (((await res.json()) as { baseUrl?: string }).baseUrl ?? '').replace(/\/$/, '');
  } catch {
    // Links are a nicety.
  }
  return siteCache;
}

export async function getRequest(key: string, as: Caller = 'user'): Promise<Request> {
  const res = await jira(as).requestJira(route`/rest/api/3/issue/${key}?fields=${FIELDS}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404 || res.status === 403) throw new Error(`Request ${key} was not found, or you cannot see it.`);
  if (!res.ok) throw new Error(`Jira did not return ${key} (${res.status}).`);
  return toRequest((await res.json()) as IssueJson, await siteUrl());
}

/** Open requests in a project, newest first (up to 50). */
export async function openRequests(projectKey: string): Promise<Request[]> {
  const jql = `project = "${projectKey}" AND statusCategory != Done ORDER BY created DESC`;
  const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql, fields: FIELDS.split(','), maxResults: 50 }),
  });
  if (!res.ok) throw new Error(`Jira did not list the requests in ${projectKey} (${res.status}).`);
  const site = await siteUrl();
  return (((await res.json()) as { issues?: IssueJson[] }).issues ?? []).map((j) => toRequest(j, site));
}

// ---- Writing ----

/** The field names Jira complained about in a 400 response. */
async function fieldErrors(res: { json: () => Promise<unknown> }): Promise<string[]> {
  try {
    const body = (await res.json()) as { errors?: Record<string, string>; errorMessages?: string[] };
    return [...Object.keys(body.errors ?? {}), ...(body.errorMessages ?? [])];
  } catch {
    return [];
  }
}

/** The signed-in user's time zone from their Jira profile, for dates the agent writes. */
export async function userTimeZone(): Promise<string | undefined> {
  try {
    const res = await api.asUser().requestJira(route`/rest/api/3/myself`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return undefined;
    return ((await res.json()) as { timeZone?: string }).timeZone || undefined;
  } catch {
    return undefined;
  }
}

function adfDoc(text: string) {
  return { type: 'doc', version: 1, content: text.split('\n\n').map((para) => ({ type: 'paragraph', content: para.split('\n').flatMap((line, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : [])]) })) };
}

/** Label the request with its tier, set the due date, and add an internal note. */
export async function applyTriage(key: string, tierLabel: string, dueDate: string, note: string, as: Caller = 'user'): Promise<{ dueSet: boolean }> {
  const old = ['fixday-emergency', 'fixday-urgent', 'fixday-routine'].filter((l) => l !== tierLabel);
  const update = (withDue: boolean) =>
    jira(as).requestJira(route`/rest/api/3/issue/${key}`, {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ update: { labels: [...old.map((l) => ({ remove: l })), { add: tierLabel }] }, ...(withDue ? { fields: { duedate: dueDate } } : {}) }),
    });
  let res = await update(true);
  let dueSet = true;
  // Some request types hide the due date: label it anyway and put the date in the note.
  if (res.status === 400) {
    const errors = await fieldErrors(res);
    if (errors.includes('labels')) throw new Error(`Jira will not let Fixday label ${key}. Add the Labels field to this request type's screens, then try again.`);
    dueSet = false;
    res = await update(false);
    if (res.status === 400) throw new Error(`Jira refused the update to ${key}: ${(await fieldErrors(res)).join(', ') || 'no reason given'}.`);
  }
  if (res.status === 401 || res.status === 403) throw new Error(`You cannot edit ${key}.`);
  if (!res.ok) throw new Error(`Jira did not update ${key} (${res.status}).`);
  const comment = await jira(as).requestJira(route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    // Internal in Jira Service Management, so the tenant never sees the triage note.
    body: JSON.stringify({ body: adfDoc(dueSet ? note : `${note}\nDue ${dueDate}.`), properties: [{ key: 'sd.public.comment', value: { internal: true } }] }),
  });
  if (!comment.ok) throw new Error(`The labels were set, but Jira did not add the note (${comment.status}).`);
  return { dueSet };
}

/** Pick an issue type a sample request can use: a service request first, then Task. */
async function requestType(projectKey: string): Promise<{ id: string; name: string }> {
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) throw new Error(`No Jira project with key ${projectKey}, or you cannot see it.`);
  if (!res.ok) throw new Error(`Jira did not return project ${projectKey} (${res.status}).`);
  const types = (((await res.json()) as { issueTypes?: { id: string; name: string; subtask?: boolean }[] }).issueTypes ?? []).filter((t) => !t.subtask && !/epic/i.test(t.name));
  const type = types.find((t) => /service request/i.test(t.name)) ?? types.find((t) => /request|task/i.test(t.name)) ?? types[0];
  if (!type) throw new Error(`Project ${projectKey} has no issue type Fixday can create.`);
  return type;
}

export async function createRequests(projectKey: string, items: { summary: string; description: string }[], label: string): Promise<string[]> {
  const type = await requestType(projectKey);
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/bulk`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ issueUpdates: items.map((it) => ({ fields: { project: { key: projectKey }, issuetype: { id: type.id }, summary: it.summary, description: adfDoc(it.description), labels: [label] } })) }),
  });
  if (res.status === 401 || res.status === 403) throw new Error(`You cannot create requests in ${projectKey}.`);
  const out = (await res.json()) as { issues?: { key: string }[]; errors?: { elementErrors?: { errors?: Record<string, string>; errorMessages?: string[] } }[] };
  if (!out.issues?.length) {
    const first = out.errors?.[0]?.elementErrors;
    const why = first ? [...Object.entries(first.errors ?? {}).map(([f, m]) => `${f}: ${m}`), ...(first.errorMessages ?? [])].join('; ') : '';
    throw new Error(`Jira did not create the sample requests in ${projectKey}${why ? `: ${why}` : ` (${res.status})`}.`);
  }
  return out.issues.map((i) => i.key);
}
