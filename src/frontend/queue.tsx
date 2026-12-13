import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, Button, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Strong, Text, Toggle, xcss } from '@forge/react';
import { invoke } from '@forge/bridge';
import type { Tier } from '../core/triage';

interface Item { key: string; summary: string; url: string; tier: Tier; reason: string; safetyLine: boolean; trade: string; respondBy: string; respondByText: string; applied: boolean; override?: Tier; unit: string }
interface QueueData { projectKey?: string; auto?: boolean; handSet?: number; counts?: Record<Tier, number>; items?: Item[]; error?: string }

const LOOK: Record<Tier, { label: string; appearance: 'removed' | 'moved' | 'default' }> = {
  emergency: { label: 'Emergency', appearance: 'removed' },
  urgent: { label: 'Urgent', appearance: 'moved' },
  routine: { label: 'Routine', appearance: 'default' },
};

const row = xcss({ paddingBlock: 'space.100', borderBottomColor: 'color.border', borderBottomStyle: 'solid', borderBottomWidth: 'border.width' });
const tile = xcss({ padding: 'space.150', backgroundColor: 'color.background.neutral.subtle', borderRadius: 'border.radius', minWidth: '120px' });

function dueIn(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now();
  const h = Math.round(Math.abs(ms) / 3_600_000);
  const span = h >= 48 ? `${Math.round(h / 24)} days` : `${Math.max(1, h)} h`;
  return ms < 0 ? `${span} overdue` : `in ${span}`;
}

function App() {
  const [data, setData] = useState<QueueData | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ appearance: 'success' | 'error'; text: string } | null>(null);

  const load = async () => setData((await invoke('queue')) as QueueData);
  useEffect(() => {
    load().catch(() => setData({ error: 'Fixday could not load. Reload the page.' }));
  }, []);

  const run = async (name: string, call: string, done: (r: any) => string) => {
    setBusy(name);
    setNotice(null);
    try {
      const r = (await invoke(call)) as { error?: string };
      if (r.error) setNotice({ appearance: 'error', text: r.error });
      else {
        setNotice({ appearance: 'success', text: done(r) });
        await load();
      }
    } catch {
      setNotice({ appearance: 'error', text: 'That did not work. Check your connection and try again.' });
    } finally {
      setBusy(null);
    }
  };

  const sample = () => run('sample', 'createSamples', (r) => `Created ${r.created.length} sample requests (${r.created[0]} to ${r.created.at(-1)}), labelled fixday-sample.`);
  const applyAll = () => run('all', 'applyAll', (r) => `Applied triage to ${r.done.length} request${r.done.length === 1 ? '' : 's'}${r.failed.length ? `; ${r.failed.length} could not be updated (${r.failed.join(', ')})` : ''}.`);

  if (!data) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" label="Loading" />
        <Text>Triaging open requests...</Text>
      </Inline>
    );
  }
  if (data.error || !data.items || !data.counts) return <SectionMessage appearance="error" title="Fixday could not read this project"><Text>{data.error ?? 'Unknown problem.'}</Text></SectionMessage>;

  const unapplied = data.items.filter((i) => !i.applied && !i.override).length;
  const setAuto = async (on: boolean) => {
    setBusy('auto');
    setNotice(null);
    try {
      const r = (await invoke('setAuto', { on })) as { auto?: boolean; error?: string };
      if (r.error) setNotice({ appearance: 'error', text: r.error });
      else setData({ ...data, auto: r.auto });
    } catch {
      setNotice({ appearance: 'error', text: 'That did not work. Check your connection and try again.' });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Stack space="space.250">
      <Stack space="space.100">
        <Heading size="large">Fixday</Heading>
        <Text>Every open request, triaged with fixed rules: emergencies first, then whatever is due soonest. Gas, carbon monoxide, smoke, water near electrics, sparking, flooding, sewage, no heat in freezing weather, someone trapped and a door that will not lock are always emergencies.</Text>
      </Stack>
      <Inline space="space.150" shouldWrap>
        {(['emergency', 'urgent', 'routine'] as Tier[]).map((t) => (
          <Box key={t} xcss={tile}>
            <Stack space="space.050">
              <Heading size="large">{String(data.counts![t])}</Heading>
              <Lozenge appearance={LOOK[t].appearance}>{LOOK[t].label}</Lozenge>
            </Stack>
          </Box>
        ))}
      </Inline>
      {notice && (
        <SectionMessage appearance={notice.appearance}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      )}
      <Inline space="space.100" shouldWrap>
        {unapplied > 0 && <Button appearance="primary" onClick={applyAll} isDisabled={busy !== null}>{busy === 'all' ? 'Applying...' : `Apply triage to ${Math.min(unapplied, 20)} request${unapplied === 1 ? '' : 's'}`}</Button>}
        <Button onClick={sample} isDisabled={busy !== null}>{busy === 'sample' ? 'Creating...' : 'Create sample requests'}</Button>
        <Button appearance="subtle" onClick={() => void load()} isDisabled={busy !== null}>Refresh</Button>
      </Inline>
      {!!data.handSet && <Text color="color.text.subtle">{`${data.handSet} request${data.handSet === 1 ? ' has' : 's have'} a tier set by hand. Fixday leaves ${data.handSet === 1 ? 'it' : 'them'} alone; open one to compare.`}</Text>}
      <Inline space="space.100" alignBlock="center">
        <Toggle id="fixday-auto" label="Auto-triage new requests" isChecked={!!data.auto} isDisabled={busy !== null} onChange={() => void setAuto(!data.auto)} />
        <Text>{data.auto ? 'Auto-triage is on: every new request in this project gets its label, due date and internal note as soon as it arrives.' : 'Auto-triage new requests: label each new request, set its due date and add the internal note as soon as it arrives.'}</Text>
      </Inline>
      {data.items.length === 0 ? (
        <SectionMessage appearance="information" title="No open requests">
          <Text>New tenant requests show up here, triaged. To try Fixday on an empty project, create the sample requests: six made-up tenant reports covering every tier.</Text>
        </SectionMessage>
      ) : (
        <Stack space="space.0">
          {data.items.map((i) => (
            <Box key={i.key} xcss={row}>
              <Stack space="space.050">
                <Inline space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance={LOOK[i.tier].appearance} isBold={i.tier === 'emergency'}>{LOOK[i.tier].label}</Lozenge>
                  {i.url ? <Link href={i.url}>{i.key}</Link> : <Strong>{i.key}</Strong>}
                  <Text>{i.summary}</Text>
                  {i.override ? <Lozenge appearance="moved">{`Set to ${LOOK[i.override].label} by hand`}</Lozenge> : i.applied && <Lozenge appearance="success">Applied</Lozenge>}
                </Inline>
                <Text color="color.text.subtle">{`${i.reason}${i.safetyLine ? ' (safety rule)' : ''} · ${i.trade}${i.unit ? ` · Unit ${i.unit}` : ''} · respond by ${i.respondByText} (${dueIn(i.respondBy)})`}</Text>
              </Stack>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
