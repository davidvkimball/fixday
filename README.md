# Fixday

**Gas leak or dripping tap? Know first.** Fixday is a Forge app and Rovo agent for property managers who take tenant maintenance requests in Jira Service Management. It sorts every request into emergency, urgent or routine with fixed safety rules, names the trade to send, sets a respond-by deadline, and drafts the reply to the tenant and the work order for the vendor.

![Fixday cover](docs/cover.png)

*The cover is a mock-up drawn in HTML. The tiers, reasons, trades, units and deadlines in it are the real output of Fixday's triage on the six sample requests. Inside Jira the screens use Atlassian's UI Kit.*

Built for Codegeist 2026, Apps for Specialized Industries.

## Judges: try it in five minutes

1. Install Fixday on your Jira site (one with Jira Service Management and Rovo) with the installation link on the Devpost page.
2. Open any service project and click **Fixday** in the project sidebar (under Apps). An empty project shows **Create sample requests**: click it. Six made-up tenant requests appear, labelled `fixday-sample`.
3. The queue now shows **3 Emergency, 1 Urgent, 2 Routine**, emergencies first: the gas smell in 3B, water dripping from a ceiling light in Apt 12, and no heat at 50F in 7A. Each row says why, who to send, and when you need to respond.
4. Open the gas request. The **Fixday** panel shows the tier, the safety rule that set it, what to tell the tenant right now, the trade and the deadline. Click **Tenant reply** and **Work order** to see the drafts.
5. Click **Apply triage**. Fixday labels the request `fixday-emergency`, sets the due date and adds an internal note (tenants do not see it). Back on the queue, **Apply triage to 5 requests** does the rest in one click. Switch on **Auto-triage new requests** and every request created from then on gets its label, due date and note as it arrives (create one by hand to see it).
6. Open Rovo chat, pick the **Fixday** agent and ask "What should I handle first in MAINT?" (use your project key), then "Draft the tenant reply for MAINT-1 and make it warmer". The agent rewrites the tone but keeps the safety instruction word for word, and it applies triage only after you say yes.

## Why

A property manager with a few hundred units gets the gas leak and the squeaky cabinet in the same inbox, written the same way. Missing the one that matters is a safety problem and a legal one; overreacting to the rest burns the vendor budget. Fixday reads every open request and puts the dangerous ones on top, with the words to tell the tenant while help is on the way. With auto-triage on, a gas leak reported at 2 AM is already labelled `fixday-emergency` with a due date by the time anyone looks, so your existing Jira filters, queues and notifications can pick it up.

## The safety line

These are always an emergency, respond within 4 hours, and nothing (a setting, a template or the Rovo agent) can lower them:

| Rule | Send | The tenant is told |
|---|---|---|
| Gas smell or leak | Gas utility, then a licensed gas plumber | Leave without switching anything, call from outside |
| Carbon monoxide alarm | HVAC | Get everyone outside, call 911 |
| Smoke, fire or burning smell | Electrician | Leave and call 911 if there is fire or smoke |
| Water near electrics | Electrician | Stay away, switch off the circuit if safe |
| Sparking or exposed wiring | Electrician | Do not touch, switch off the circuit if safe |
| Flooding or burst pipe | Plumber | Turn off the water at the shut-off valve |
| Sewage backup | Plumber | Keep away, do not run taps or flush |
| No heat in freezing weather | HVAC | Layer up, safe heaters only, never the oven |
| Someone trapped in a lift | Elevator service | Call 911 first |
| Unit cannot be locked | Locksmith | Stay somewhere safe, call 911 after a break-in |

"Freezing weather" means the request says so (freezing, snow, a temperature of 55F or below) or it came in between November and March. Outside those, no heat is urgent.

Urgent (respond within 24 hours): no water, no hot water, heat out in mild weather, AC out, toilet blocked, active leak, fridge not cooling, power out in part of the unit, roof leak, broken window or exterior door, rodents or bed bugs. Routine (within 7 days): dripping taps, appliance trouble, insects, lights, noisy heating, sticky locks, a smoke alarm that only needs a battery. Anything else is routine for the maintenance team. Ordinary words do not trip the safety line: a fireplace, a fire extinguisher, a chirping smoke detector or a gas stove that will not light stay where they belong (the tests check these).

## Rovo agent

| Action | What it does |
|---|---|
| triage-request | Tier, reason, whether a safety rule set it, who to send, respond-by, unit and what to tell the tenant now |
| draft-tenant-reply | The reply template, plus the safety line the agent must keep word for word |
| draft-work-order | The work order for the vendor: priority, trade, deadline, unit, the tenant's own words |
| apply-triage | Labels the request, sets the due date and adds an internal note. Only after the user agrees |
| triage-queue | The project's open requests, emergencies first, then whatever is due soonest |

The agent works on the request you are looking at, or any key you give it. Times it writes are in your Jira profile's time zone.

## Auto-triage

A switch on the Fixday page, off by default and set per project. When it is on, a Forge trigger on Jira's issue created event triages each new request as the app (no one needs to be signed in), adds the tier label, sets the due date and writes the internal note. Pair it with a Jira filter on `labels = fixday-emergency` or an automation rule to page whoever is on call.

## Run it yourself

Requirements: Node 22 or 24, pnpm, the Forge CLI, an Atlassian developer site with Jira Service Management (Rovo enabled for the agent).

```sh
pnpm install
pnpm check          # typecheck, manifest validation, 25 tests
forge register      # once, gives the app your own id
forge deploy
forge install --product jira --site <your-site>.atlassian.net
```

## How it is built

- `src/core/triage.ts`: the rules, tiers, trades and deadlines. Pure, deterministic functions.
- `src/core/drafts.ts`: the tenant reply and work order templates, so the safety wording is exact every time.
- `src/core/sample.ts`: the six sample requests.
- `src/atlassian.ts`: Jira REST calls as the user (read, search, bulk create, label, due date, internal comment).
- `src/index.ts`: the UI resolver, the five Rovo actions and the auto-triage trigger.
- `src/frontend/panel.tsx` (issue panel) and `src/frontend/queue.tsx` (project page), in UI Kit.
- `test/`: unit tests for the rules and drafts, plus an integration test that bundles the real backend with esbuild and runs every resolver and action against an in-memory Jira.

Runs on Atlassian: no outside servers, no AI keys, and tenant data never leaves your site.

## License

MIT
