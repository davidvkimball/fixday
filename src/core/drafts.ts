// The two messages a property manager sends after triage: the reply to the tenant and the
// work order for the vendor. Templates, so the safety wording is exact every time; the Rovo
// agent may make the tone warmer but is told never to change the safety lines.
import type { Tier, Triage } from './triage';

// Kept here (not imported) so the drafts load on their own in tests.
const TIER_LABEL: Record<Tier, string> = { emergency: 'Emergency', urgent: 'Urgent', routine: 'Routine' };

export interface RequestInfo {
  key: string;
  summary: string;
  description: string;
  reporter?: string;
  createdAt: string;
  url?: string;
}

/** "Sat, Dec 12, 4:30 PM" in the manager's time zone. */
export function when(iso: string, timeZone = 'America/Los_Angeles'): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

const firstName = (name?: string) => (name ? name.trim().split(/\s+/)[0] : '');

export function tenantReply(req: RequestInfo, t: Triage, timeZone?: string): string {
  const hello = firstName(req.reporter) ? `Hi ${firstName(req.reporter)},` : 'Hello,';
  const lines = [hello, ''];
  if (t.tier === 'emergency') {
    lines.push(`Thank you for reporting this. We are treating it as an emergency (${t.reason.toLowerCase()}).`);
    if (t.safety) lines.push('', `Right now: ${t.safety}`);
    lines.push('', `We are sending ${article(t.tradeName)} and aim to have someone with you by ${when(t.respondBy, timeZone)}.`);
  } else if (t.tier === 'urgent') {
    lines.push(`Thank you for letting us know about this (${t.reason.toLowerCase()}). We have marked it urgent.`, '', `We are booking ${article(t.tradeName)} and will confirm a visit by ${when(t.respondBy, timeZone)}.`);
  } else {
    lines.push(`Thank you for the request (${t.reason.toLowerCase()}). We have added it to our repair schedule.`, '', `We will contact you to arrange a time with ${article(t.tradeName)} by ${when(t.respondBy, timeZone)}.`);
  }
  lines.push('', 'If anything changes or gets worse, reply here. If anyone is in danger, call 911 first.', '', `Reference: ${req.key}`);
  return lines.join('\n');
}

export function workOrder(req: RequestInfo, t: Triage, timeZone?: string): string {
  const lines = [
    `WORK ORDER ${req.key}`,
    `Priority: ${TIER_LABEL[t.tier].toUpperCase()}${t.safetyLine ? ' (safety rule)' : ''}`,
    `Trade: ${t.tradeName}`,
    `Respond by: ${when(t.respondBy, timeZone)} (${t.respondWithinHours < 48 ? `${t.respondWithinHours} hours` : `${t.respondWithinHours / 24} days`} from report)`,
    `Location: ${t.unit ? `Unit ${t.unit}` : 'See request'}`,
    `Issue: ${t.reason}. ${req.summary}`,
  ];
  if (t.alsoMatched.length) lines.push(`Also mentioned: ${t.alsoMatched.join(', ')}`);
  lines.push('', 'Tenant report:', clip(req.description || req.summary, 600));
  if (t.safety) lines.push('', `Tenant was told: ${t.safety}`);
  lines.push('', 'Access: coordinate entry through the property manager. Reply on this ticket with arrival time, findings and photos.');
  if (req.url) lines.push(`Ticket: ${req.url}`);
  return lines.join('\n');
}

function article(name: string): string {
  return /^[aeiou]/i.test(name) ? `an ${name.toLowerCase()}` : `a ${name.charAt(0).toLowerCase()}${name.slice(1)}`;
}

function clip(text: string, n: number): string {
  const t = text.trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
}
