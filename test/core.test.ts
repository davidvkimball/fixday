import { test } from 'node:test';
import assert from 'node:assert/strict';
import { triage, isFreezing, findUnit, byPriority, dueText, SAFETY } from '../src/core/triage.ts';
import { tenantReply, workOrder } from '../src/core/drafts.ts';
import { SAMPLE_REQUESTS } from '../src/core/sample.ts';

const SUMMER = '2026-07-01T17:00:00Z';
const WINTER = '2026-01-10T17:00:00Z';
const t = (text: string, createdAt = SUMMER) => triage(text, { createdAt });

test('every safety rule is an emergency and carries tenant instructions', () => {
  const cases: Record<string, string> = {
    gas: 'Smells like gas in the hallway',
    co: 'The carbon monoxide alarm is going off',
    fire: 'There is smoke coming from the outlet',
    'water-electric': 'Water dripping from the ceiling light',
    sparks: 'The outlet is sparking when I plug in',
    flood: 'A pipe burst and water is everywhere',
    sewage: 'Sewage backing up into the tub',
    'no-heat-cold': 'No heat and it is snowing',
    trapped: 'My neighbor is stuck in the elevator',
    'no-lock': 'The front door will not lock after the break-in',
  };
  assert.equal(Object.keys(cases).length, SAFETY.length);
  for (const [id, text] of Object.entries(cases)) {
    const r = t(text);
    assert.equal(r.ruleId, id, text);
    assert.equal(r.tier, 'emergency', text);
    assert.equal(r.safetyLine, true, text);
    assert.ok(r.safety && r.safety.length > 20, text);
    assert.equal(r.respondWithinHours, 4);
  }
});

test('a safety rule wins over anything else in the same request', () => {
  const r = t('Kitchen faucet dripping, also I smell gas near the stove');
  assert.equal(r.tier, 'emergency');
  assert.equal(r.ruleId, 'gas');
  assert.ok(r.alsoMatched.includes('Dripping tap or running toilet'));
});

test('no heat is an emergency in freezing weather and urgent in summer', () => {
  assert.equal(t('No heat in the bedroom', WINTER).tier, 'emergency');
  assert.equal(t('No heat in the bedroom', SUMMER).tier, 'urgent');
  assert.equal(t('Heater not working, it is 48F inside', SUMMER).tier, 'emergency');
  assert.equal(triage('No heat', { createdAt: WINTER, freezing: false }).tier, 'urgent');
  assert.equal(isFreezing('it is 70F', new Date(SUMMER)), false);
  assert.equal(isFreezing('icy roads', new Date(SUMMER)), true);
});

test('urgent and routine requests', () => {
  assert.equal(t('No hot water since this morning').tier, 'urgent');
  assert.equal(t('Toilet is clogged and will not flush').tier, 'urgent');
  assert.equal(t('Fridge is warm and stopped cooling').tier, 'urgent');
  assert.equal(t('Kitchen faucet dripping').tier, 'routine');
  assert.equal(t('Dishwasher makes a noise').tier, 'routine');
  assert.equal(t('Please repaint the closet').reason, 'General repair');
  assert.equal(t('Please repaint the closet').trade, 'handyman');
});

test('common words do not set off a safety rule', () => {
  for (const text of ['The fireplace damper is stuck', 'Can I get firewood for the shared pit?', 'Smoke detector keeps chirping, needs a battery', 'Gas stove burner will not light', 'Light bulb out in the hallway', 'Bathroom fan is noisy', 'Fire extinguisher in the hall is expired']) {
    assert.notEqual(t(text).tier, 'emergency', text);
  }
  assert.equal(t('Fire alarm going off in the hall').tier, 'emergency');
});

test('everyday ways tenants describe an emergency', () => {
  const winter: [string, string][] = [
    ["The heat isn't working and the kids are cold", 'no-heat-cold'],
    ["Heater doesn't work, it's 40 degrees inside", 'no-heat-cold'],
    ['Furnace stopped working last night', 'no-heat-cold'],
    ['Heating stopped', 'no-heat-cold'],
    ['Boiler is broken, radiators not warm', 'no-heat-cold'],
    ['Burning plastic smell from the outlet', 'fire'],
    ["My door won't lock", 'no-lock'],
    ['Someone broke in last night', 'no-lock'],
    ['The outlet sparked and I got a shock', 'sparks'],
  ];
  for (const [text, id] of winter) assert.equal(t(text, WINTER).ruleId, id, text);
  assert.equal(t('No heat, it is 5°C in the flat', SUMMER).tier, 'emergency');
  assert.equal(t('Heater not working, about 50F', SUMMER).tier, 'emergency');
});

test('loose words do not make an emergency', () => {
  const cases = [
    'Water heater pilot light is out',
    'No hot water. Also the hallway light bulb is out',
    'Please schedule spraying for roaches',
    'Floodlight over the parking lot is out',
    'Kitchen is sparkling clean, just need the oven fixed',
    'Dryer keeps breaking down',
    'Mailbox lock is broken',
    'Neighbor keeps smoking in the hallway',
    'Smells like cigarette smoke from next door',
    'Fire door on floor 2 does not close',
    'The gas stove works fine but the bathroom sink is leaking',
  ];
  for (const text of cases) assert.notEqual(t(text).tier, 'emergency', text);
  assert.equal(t('Unit 2F: heater not working', SUMMER).tier, 'urgent');
  assert.equal(t('Elevator out of service').tier, 'urgent');
  assert.equal(t('Standing water in the basement').tier, 'urgent');
});

test('respond-by follows the tier from when the request came in', () => {
  const r = t('No hot water');
  assert.equal(r.respondBy, new Date(Date.parse(SUMMER) + 24 * 3_600_000).toISOString());
  assert.equal(dueText(r.respondBy, new Date(SUMMER)), 'in 24 h');
  assert.equal(dueText(r.respondBy, new Date(Date.parse(SUMMER) + 30 * 3_600_000)), '6 h overdue');
  assert.equal(dueText(t('Faucet drips').respondBy, new Date(SUMMER)), 'in 7 days');
});

test('units are found', () => {
  assert.equal(findUnit('Unit 3B. gas'), '3B');
  assert.equal(findUnit('apt. 12 ceiling'), '12');
  assert.equal(findUnit('Apartment 4, no hot water'), '4');
  assert.equal(findUnit('the hallway'), undefined);
});

test('queue order: emergencies first, then soonest due', () => {
  const items = [
    { k: 'a', triage: t('Faucet drips', '2026-07-01T00:00:00Z') },
    { k: 'b', triage: t('No hot water', '2026-07-02T00:00:00Z') },
    { k: 'c', triage: t('Smell gas', '2026-07-03T00:00:00Z') },
    { k: 'd', triage: t('No hot water', '2026-07-01T00:00:00Z') },
  ].sort(byPriority);
  assert.deepEqual(items.map((i) => i.k), ['c', 'd', 'b', 'a']);
});

test('the sample requests cover every tier, with three safety cases', () => {
  const tiers = SAMPLE_REQUESTS.map((s) => triage(`${s.summary}\n${s.description}`, { createdAt: SUMMER }).tier);
  assert.deepEqual(tiers, ['emergency', 'emergency', 'emergency', 'urgent', 'routine', 'routine']);
});

test('drafts keep the safety line word for word and name the trade', () => {
  const req = { key: 'MAINT-1', summary: 'Smell of gas', description: 'Unit 3B rotten egg smell', reporter: 'Maria Lopez', createdAt: SUMMER };
  const r = triage(`${req.summary}\n${req.description}`, { createdAt: SUMMER });
  const reply = tenantReply(req, r);
  assert.ok(reply.includes(r.safety!));
  assert.match(reply, /Maria/);
  const order = workOrder(req, r);
  assert.match(order, /MAINT-1/);
  assert.match(order, /3B/);
  assert.ok(order.includes(r.tradeName) || order.toLowerCase().includes('gas'));
  for (const text of [reply, order]) assert.ok(!text.includes('—'), 'no em dashes');
  const routine = tenantReply({ ...req, summary: 'Faucet drips', description: 'kitchen' }, t('Faucet drips'));
  assert.ok(!routine.includes('Right now'));
});

test('heating failures say why the weather did or did not make them an emergency', () => {
  assert.match(t('No heat in the bedroom', WINTER).reason, /it is January/);
  assert.match(t('No heat in the bedroom', SUMMER).reason, /no cold mentioned and it is July/);
  assert.match(t('Heater not working, about 50F', SUMMER).reason, /says it is 50F/);
  assert.match(t('No heat and it is snowing', SUMMER).reason, /says "snowing"/);
  const r = t('No heat in the bedroom', WINTER);
  const reply = tenantReply({ key: 'M-1', summary: 'No heat', description: '', createdAt: WINTER }, r);
  assert.match(reply, /emergency \(no heat in freezing weather\)/);
});

test('the weather month is the manager\'s month, not UTC', () => {
  // 6 PM Pacific on March 31 is already April 1 in UTC: still March (cold) for a Pacific manager.
  assert.match(t('No heat in the bedroom', '2026-04-01T01:00:00Z').reason, /it is March/);
  assert.equal(t('No heat in the bedroom', '2026-04-01T01:00:00Z').tier, 'emergency');
});
