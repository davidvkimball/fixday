// Fixday triage: sorts a tenant's maintenance request into emergency, urgent or routine,
// names the trade to send, and sets a respond-by deadline. Pure and deterministic.
//
// The safety line is fixed: if a request matches one of the SAFETY rules (gas, carbon
// monoxide, smoke or fire, water near electrics, sparking, flooding, sewage, no heat in
// freezing weather, someone trapped, no way to lock the door), it is an emergency, every
// time. Nothing downstream (the Rovo agent, a template, a setting) can lower it.

export type Tier = 'emergency' | 'urgent' | 'routine';

export type Trade = 'gas' | 'electrician' | 'plumber' | 'hvac' | 'locksmith' | 'appliance' | 'roofer' | 'pest' | 'elevator' | 'handyman';

export const TRADE_NAMES: Record<Trade, string> = {
  gas: 'Gas utility, then a licensed gas plumber',
  electrician: 'Electrician',
  plumber: 'Plumber',
  hvac: 'Heating and cooling (HVAC)',
  locksmith: 'Locksmith',
  appliance: 'Appliance repair',
  roofer: 'Roofer',
  pest: 'Pest control',
  elevator: 'Elevator service',
  handyman: 'Handyman',
};

/** Hours to respond (someone on site or a confirmed visit) by tier. */
export const RESPONSE_HOURS: Record<Tier, number> = { emergency: 4, urgent: 24, routine: 168 };

interface Rule {
  id: string;
  label: string;
  tier: Tier;
  trade: Trade;
  /** All of these groups must match (each group is any-of). */
  all: RegExp[];
  /** What the tenant should do right now, sent word for word in the reply. */
  safety?: string;
  /** Only when the weather is freezing. */
  needsCold?: boolean;
}

const r = (s: string) => new RegExp(s, 'i');

// Order matters: the first matching rule names the reason and the trade.
export const SAFETY: Rule[] = [
  { id: 'gas', label: 'Gas smell or leak', tier: 'emergency', trade: 'gas', all: [r('\\b(gas|propane)\\b.{0,25}\\b(smell\\w*|leak\\w*|odou?r|hiss\\w*)\\b|\\b(smell\\w*|odou?r)\\b.{0,25}\\b(gas|propane)\\b|\\brotten eggs?\\b')], safety: 'Leave the unit now without switching anything on or off, and call the gas company or 911 from outside.' },
  { id: 'co', label: 'Carbon monoxide alarm', tier: 'emergency', trade: 'hvac', all: [r('carbon monoxide|\\bco\\b (alarm|detector)|(alarm|detector).*\\bco\\b')], safety: 'Get everyone and any pets outside into fresh air now and call 911.' },
  { id: 'fire', label: 'Smoke, fire or burning smell', tier: 'emergency', trade: 'electrician', all: [r('\\bfire\\b(?!\\s*(alarm|detector|extinguisher|pit|escape|door|exit|drill))|\\b(flames?|scorch\\w*)\\b|\\bburn\\w*.{0,20}\\bsmell\\w*|\\bsmell\\w*.{0,20}\\bburn\\w*|(?<!(cigarette|cigar|weed|pot|vape|secondhand|second-hand) )\\bsmoke\\b(?!\\s*(alarm|detector)s?\\b)|\\b(outlet|plug|wire|wiring|panel|appliance|dryer|oven|stove|microwave|heater|furnace|switch|cord)\\b.{0,20}\\bsmoking\\b|\\b(smoke|fire) (alarm|detector)s? (is |are |keeps |kept |has been )?(going off|sounding|went off|blaring)')], safety: 'If there is fire or smoke, leave and call 911. Do not use the outlet or appliance.' },
  { id: 'water-electric', label: 'Water near electrics', tier: 'emergency', trade: 'electrician', all: [r('((?<!hot )\\bwater\\b(?! heater)|\\bleak\\w*|\\bdrip\\w*|\\bwet\\b|\\bflood(ing|ed)?\\b).{0,30}\\b(outlets?|sockets?|light fixture|ceiling light|(?<!pilot )lights?|breaker panel|electrical panel|breakers?|electrical|wiring|light switch)\\b|\\b(outlets?|sockets?|light fixture|ceiling light|(?<!pilot )lights?|electrical panel|breakers?|wiring|light switch)\\b.{0,30}((?<!hot )\\bwater\\b(?! heater)|\\bleak\\w*|\\bdrip\\w*|\\bwet\\b)')], safety: 'Stay away from the wet area. If you can reach the breaker panel safely, switch off that circuit. Do not touch switches or outlets near the water.' },
  { id: 'sparks', label: 'Sparking or exposed wiring', tier: 'emergency', trade: 'electrician', all: [r('\\b(sparks?|sparking|sparked|arcing|exposed wir\\w*|live wires?|electric shocks?|buzzing outlet)\\b|\\b(got|get|getting|gave me|gives me|giving) (an? )?(electric )?shocks?\\b')], safety: 'Do not touch it. Switch off that circuit at the breaker panel if you can do so safely.' },
  { id: 'flood', label: 'Flooding or burst pipe', tier: 'emergency', trade: 'plumber', all: [r('\\b(flood(ing|ed)?|burst|gushing|water everywhere)\\b|\\b(pouring|spraying)\\b(?! (for|rain))|\\bceiling (is )?(leaking|dripping|collapsing|caving)\\b|\\bwater (is )?(coming|pouring) (through|from|out of) the ceiling\\b')], safety: 'Turn off the water at the shut-off valve (usually under the sink or by the water heater) if you can, and move valuables away from the water.' },
  { id: 'sewage', label: 'Sewage backup', tier: 'emergency', trade: 'plumber', all: [r('\\b(sewage|sewer|raw waste|toilet water coming up|backing up into (the )?(tub|shower))')], safety: 'Keep away from the water and do not run taps or flush until a plumber has looked.' },
  { id: 'no-heat-cold', label: 'No heat in freezing weather', tier: 'emergency', trade: 'hvac', needsCold: true, all: [r('\\bno heat\\b|\\bfreezing in here\\b|\\b(heat|heater|heating|furnace|boiler)\\b.{0,20}\\b(isn.?t|not|doesn.?t|won.?t|stopped|broken|broke|dead|died|quit|failed)\\b|\\bheat (is |went |has gone |has been )?(out|off)\\b|\\bradiators? (are |is )?(cold|not warm|stone cold)\\b')], safety: 'Keep doors closed, layer up, and use only safe, approved heaters. Never use the oven or a grill for heat.' },
  { id: 'trapped', label: 'Someone trapped', tier: 'emergency', trade: 'elevator', all: [r('\\b(stuck|trapped)\\b.*\\b(elevator|lift)|\\b(elevator|lift)\\b.*\\b(stuck|trapped)')], safety: 'If someone is trapped, call 911 first, then the building.' },
  { id: 'no-lock', label: 'Unit cannot be locked', tier: 'emergency', trade: 'locksmith', all: [r('(?<!(fire|closet|cabinet|shower|garage|screen|oven|patio|sliding|storm) )\\bdoors?\\b.{0,20}\\b(won.?t|will not|can.?t|cannot|doesn.?t|does not|wont) (lock|latch)\\b|\\b(deadbolt|door lock|front lock)\\b.{0,20}\\b(broken|broke|snapped|jammed)\\b|\\bbreak[- ]?in\\b|\\bbroken into\\b|\\bbroke in\\b|\\bkicked in\\b')], safety: 'If you feel unsafe, stay with someone you trust tonight and call 911 if there is a break-in.' },
];

export const URGENT: Rule[] = [
  { id: 'no-water', label: 'No water', tier: 'urgent', trade: 'plumber', all: [r('\\bno (running )?water\\b|water (is )?(off|shut off)\\b')] },
  { id: 'no-hot-water', label: 'No hot water', tier: 'urgent', trade: 'plumber', all: [r('no hot water|water heater|hot water (is )?(not working|out|cold)')] },
  { id: 'no-heat', label: 'Heat not working', tier: 'urgent', trade: 'hvac', all: SAFETY.find((x) => x.id === 'no-heat-cold')!.all },
  { id: 'no-ac', label: 'Air conditioning out', tier: 'urgent', trade: 'hvac', all: [r('\\b(a/?c|air condition\\w*|cooling)\\b.*\\b(not working|broken|out|off|warm air)')] },
  { id: 'toilet', label: 'Toilet not working', tier: 'urgent', trade: 'plumber', all: [r('toilet.*\\b(clog|clogged|blocked|won.?t flush|not flushing|overflow|broken)|\\b(clog|clogged|blocked)\\b.*toilet')] },
  { id: 'leak', label: 'Active leak', tier: 'urgent', trade: 'plumber', all: [r('\\b(leak|leaking|dripping) (under|from|behind)|\\bpipe\\b.*\\b(leak|leaking)')] },
  { id: 'fridge', label: 'Fridge or freezer not cooling', tier: 'urgent', trade: 'appliance', all: [r('\\b(fridge|refrigerator|freezer)\\b.*\\b(not (cold|cooling|working)|warm|stopped|broken|died)')] },
  { id: 'power', label: 'Power out in part of the unit', tier: 'urgent', trade: 'electrician', all: [r('\\b(no power|power (is )?out|outlets? (are |is )?(dead|not working)|breaker keeps)')] },
  { id: 'roof', label: 'Roof leak', tier: 'urgent', trade: 'roofer', all: [r('\\broof\\b.*\\b(leak|leaking|hole|missing shingles)')] },
  { id: 'window', label: 'Broken window or exterior door', tier: 'urgent', trade: 'handyman', all: [r('\\b(window|glass|sliding door|patio door)\\b.*\\b(broken|smashed|cracked|shattered|won.?t (close|lock))')] },
  { id: 'elevator', label: 'Elevator out of service', tier: 'urgent', trade: 'elevator', all: [r('\\b(elevator|lift)\\b.{0,20}\\b(out of (service|order)|not working|broken|down|stopped)\\b')] },
  { id: 'standing-water', label: 'Standing water', tier: 'urgent', trade: 'plumber', all: [r('\\bstanding water\\b|\\bwater (on|all over) the floor\\b')] },
  { id: 'pests-urgent', label: 'Rodents or bed bugs', tier: 'urgent', trade: 'pest', all: [r('\\b(rats?|mice|mouse|rodents?|bed ?bugs)\\b')] },
];

export const ROUTINE: Rule[] = [
  { id: 'drip', label: 'Dripping tap or running toilet', tier: 'routine', trade: 'plumber', all: [r('\\b(drip|dripping|running toilet|faucet|tap|slow drain|drain is slow)')] },
  { id: 'appliance', label: 'Appliance problem', tier: 'routine', trade: 'appliance', all: [r('\\b(dishwasher|washer|dryer|washing machine|oven|stove|range|microwave|disposal|garbage disposal)')] },
  { id: 'pests', label: 'Insects', tier: 'routine', trade: 'pest', all: [r('\\b(ants|roaches|cockroach\\w*|spiders?|wasps?|silverfish|fruit flies)\\b')] },
  { id: 'alarm-battery', label: 'Alarm chirping or needs a battery', tier: 'routine', trade: 'handyman', all: [r('\\b(smoke|fire) (alarm|detector)s?\\b.*\\b(chirp\\w*|beep\\w*|battery|batteries)|\\b(chirp\\w*|beep\\w*)\\b.*\\b(smoke|fire) (alarm|detector)')] },
  { id: 'lights', label: 'Light or fixture', tier: 'routine', trade: 'electrician', all: [r('\\b(bulb|light fixture|light|fan|outlet cover|switch)\\b')] },
  { id: 'heating-noise', label: 'Heating or cooling noise', tier: 'routine', trade: 'hvac', all: [r('\\b(thermostat|vent|radiator|furnace|heater)\\b')] },
  { id: 'lock-sticky', label: 'Sticky lock or door', tier: 'routine', trade: 'locksmith', all: [r('\\b(lock|key|door)\\b')] },
];

export interface Triage {
  tier: Tier;
  /** The safety rule that set an emergency, or the rule that matched. */
  reason: string;
  ruleId: string;
  /** True when a fixed safety rule set the tier. */
  safetyLine: boolean;
  trade: Trade;
  tradeName: string;
  respondWithinHours: number;
  /** ISO instant the first response is due, from when the request came in. */
  respondBy: string;
  /** Tenant instructions for right now, emergencies only. */
  safety?: string;
  /** Every rule that matched, for the panel's "also mentioned" line. */
  alsoMatched: string[];
  /** Unit or apartment named in the request, if any. */
  unit?: string;
}

export interface TriageOptions {
  /** When the request came in (ISO). Defaults to now. */
  createdAt?: string;
  /** Whether it is freezing outside. Defaults to a guess from the month (Nov to Mar in the northern hemisphere) or the words in the request. */
  freezing?: boolean;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Freezing weather, and why: said in the request, a low temperature, or the cold months. */
export function weather(text: string, createdAt: Date, override?: boolean, timeZone = 'America/Los_Angeles'): { cold: boolean; why: string } {
  if (typeof override === 'boolean') return { cold: override, why: override ? 'freezing weather set by the caller' : 'not freezing, set by the caller' };
  const word = /\b(freezing|below zero|snow|snowing|icy|ice storm|frost|cold snap)\b/i.exec(text);
  if (word) return { cold: true, why: `the tenant says "${word[1].toLowerCase()}"` };
  // A temperature this low, inside or out, counts as freezing weather for a heating failure.
  // "50F", "50°F", "40 degrees", "5°C". A unit number like "Unit 2F" does not count.
  const deg = /(?<!\b(?:unit|apt|apartment|suite|room|no|number)\.?\s?|#\s?|\d)(-?\d{1,3})\s*(°\s*([fc])?|degrees?\s*([fc]\b|fahrenheit|celsius)?|([fc])\b)/i.exec(text);
  if (deg) {
    const n = Number(deg[1]);
    const unit = (deg[3] ?? deg[4] ?? deg[5] ?? 'f').toLowerCase().startsWith('c') ? 'C' : 'F';
    if (unit === 'C' ? n <= 13 : n <= 55) return { cold: true, why: `the tenant says it is ${n}${unit}` };
  }
  // The month where the manager is (Pacific by default), not UTC, so a request on the night of March 31 is still March.
  let m = createdAt.getUTCMonth();
  try {
    m = Number(new Intl.DateTimeFormat('en-US', { timeZone, month: 'numeric' }).format(createdAt)) - 1;
  } catch {
    // Unknown zone: UTC month.
  }
  return m >= 10 || m <= 2 ? { cold: true, why: `it is ${MONTHS[m]}` } : { cold: false, why: `no cold mentioned and it is ${MONTHS[m]}` };
}

export function isFreezing(text: string, createdAt: Date, override?: boolean): boolean {
  return weather(text, createdAt, override).cold;
}

const matchRule = (rule: Rule, text: string, cold: boolean) => (!rule.needsCold || cold) && rule.all.every((re) => re.test(text));

export function findUnit(text: string): string | undefined {
  const m = /\b(?:unit|apt\.?|apartment|suite|#)\s*([A-Z]?\d{1,4}[A-Z]?)\b/i.exec(text);
  return m ? m[1].toUpperCase() : undefined;
}

export function triage(text: string, options: TriageOptions = {}): Triage {
  const created = options.createdAt ? new Date(options.createdAt) : new Date();
  const w = weather(text, created, options.freezing);
  const cold = w.cold;
  const all = [...SAFETY, ...URGENT, ...ROUTINE];
  const matched = all.filter((rule) => matchRule(rule, text, cold));
  // Tier order: any safety rule wins, then urgent, then routine. Nothing can lower a safety match.
  const top = matched.find((x) => SAFETY.includes(x)) ?? matched.find((x) => x.tier === 'urgent') ?? matched[0];
  const tier: Tier = top?.tier ?? 'routine';
  const trade: Trade = top?.trade ?? 'handyman';
  const hours = RESPONSE_HOURS[tier];
  const respondBy = new Date(created.getTime() + hours * 3_600_000).toISOString();
  const unit = findUnit(text);
  return {
    tier,
    // Heating failures say why the weather did or did not make them an emergency.
    reason: top && (top.id === 'no-heat-cold' || top.id === 'no-heat') ? `${top.label}: ${w.why}` : top?.label ?? 'General repair',
    ruleId: top?.id ?? 'general',
    safetyLine: !!top && SAFETY.includes(top),
    trade,
    tradeName: TRADE_NAMES[trade],
    respondWithinHours: hours,
    respondBy,
    ...(top?.safety ? { safety: top.safety } : {}),
    alsoMatched: matched.filter((x) => x !== top).map((x) => x.label),
    ...(unit ? { unit } : {}),
  };
}

export const TIER_LABEL: Record<Tier, string> = { emergency: 'Emergency', urgent: 'Urgent', routine: 'Routine' };

const TIER_RANK: Record<Tier, number> = { emergency: 0, urgent: 1, routine: 2 };

/** Queue order: emergencies first, then whatever is due soonest. */
export function byPriority<T extends { triage: Triage }>(a: T, b: T): number {
  return TIER_RANK[a.triage.tier] - TIER_RANK[b.triage.tier] || a.triage.respondBy.localeCompare(b.triage.respondBy);
}

/** "in 3 h", "2 h overdue", "in 2 days". */
export function dueText(respondBy: string, now = new Date()): string {
  const ms = new Date(respondBy).getTime() - now.getTime();
  const h = Math.round(Math.abs(ms) / 3_600_000);
  const span = h >= 48 ? `${Math.round(h / 24)} days` : `${Math.max(1, h)} h`;
  return ms < 0 ? `${span} overdue` : `in ${span}`;
}
