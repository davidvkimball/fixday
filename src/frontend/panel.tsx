import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, Button, Heading, Inline, Label, Lozenge, SectionMessage, Spinner, Stack, Strong, Text, TextArea, xcss } from '@forge/react';
import { invoke, view } from '@forge/bridge';
import type { Tier, Triage } from '../core/triage';

interface PanelData {
  request?: { key: string; summary: string; reporter: string; createdAt: string; url: string };
  triage?: Triage;
  respondByText?: string;
  applied?: boolean;
  override?: Tier;
  reply?: string;
  workOrder?: string;
  error?: string;
}

export const TIER_LOOK: Record<Tier, { label: string; appearance: 'removed' | 'moved' | 'default'; message: 'error' | 'warning' | 'information' }> = {
  emergency: { label: 'Emergency', appearance: 'removed', message: 'error' },
  urgent: { label: 'Urgent', appearance: 'moved', message: 'warning' },
  routine: { label: 'Routine', appearance: 'default', message: 'information' },
};

const card = xcss({ padding: 'space.150', backgroundColor: 'color.background.neutral.subtle', borderRadius: 'border.radius' });

function App() {
  const [data, setData] = useState<PanelData | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ appearance: 'success' | 'error'; text: string } | null>(null);
  const [show, setShow] = useState<'reply' | 'order' | null>(null);

  const load = async () => setData((await invoke('panel')) as PanelData);
  useEffect(() => {
    load().catch(() => setData({ error: 'Fixday could not load. Reload the request.' }));
  }, []);

  const apply = async () => {
    setBusy(true);
    setNotice(null);
    try {
      const r = (await invoke('apply')) as { error?: string; label?: string; dueDate?: string; dueSet?: boolean; unchanged?: boolean };
      if (r.error) setNotice({ appearance: 'error', text: r.error });
      else if (r.unchanged) setNotice({ appearance: 'success', text: 'Already applied: nothing changed.' });
      else {
        setNotice({ appearance: 'success', text: `Labelled ${r.label}${r.dueSet ? `, due ${r.dueDate}` : ` (this request type has no due date, so the date is in the note)`}, and added an internal note.` });
        await load();
        // Ask Jira to redraw the request so the label, due date and note show without a reload.
        view.refresh().catch(() => undefined);
      }
    } catch {
      setNotice({ appearance: 'error', text: 'That did not work. Check your connection and try again.' });
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" label="Loading" />
        <Text>Reading the request...</Text>
      </Inline>
    );
  }
  if (data.error || !data.triage) return <SectionMessage appearance="error" title="Fixday could not read this request"><Text>{data.error ?? 'Unknown problem.'}</Text></SectionMessage>;

  const t = data.triage;
  const look = TIER_LOOK[t.tier];
  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center" spread="space-between">
        <Heading size="medium">{look.label}</Heading>
        <Inline space="space.050">
          {t.safetyLine && <Lozenge appearance="removed" isBold>Safety rule</Lozenge>}
          {data.applied && <Lozenge appearance="success">Applied</Lozenge>}
        </Inline>
      </Inline>
      <SectionMessage appearance={look.message}>
        <Stack space="space.050">
          <Text>
            <Strong>{t.reason}</Strong>
            {t.safetyLine ? '. A fixed safety rule set this tier, so it cannot be lowered.' : '.'}
          </Text>
          {t.safety && <Text>{`Tell the tenant now: ${t.safety}`}</Text>}
        </Stack>
      </SectionMessage>
      <Box xcss={card}>
        <Stack space="space.075">
          <Text>
            <Strong>Send: </Strong>
            {t.tradeName}
          </Text>
          <Text>
            <Strong>Respond by: </Strong>
            {`${data.respondByText} (${t.respondWithinHours < 48 ? `${t.respondWithinHours} hours` : `${t.respondWithinHours / 24} days`} from the report)`}
          </Text>
          {t.unit && (
            <Text>
              <Strong>Unit: </Strong>
              {t.unit}
            </Text>
          )}
          {t.alsoMatched.length > 0 && <Text color="color.text.subtle">{`Also mentioned: ${t.alsoMatched.join(', ')}`}</Text>}
        </Stack>
      </Box>
      {data.override && (
        <SectionMessage appearance="warning" title={`Someone set this to ${TIER_LOOK[data.override].label}`}>
          <Text>{`The request is labelled fixday-${data.override}, and Fixday's rules say ${look.label}. Fixday leaves a person's choice alone; Apply Fixday's tier replaces it.`}</Text>
        </SectionMessage>
      )}
      {notice && (
        <SectionMessage appearance={notice.appearance}>
          <Text>{notice.text}</Text>
        </SectionMessage>
      )}
      <Inline space="space.100" shouldWrap>
        {!data.applied && <Button appearance="primary" onClick={apply} isDisabled={busy}>{busy ? 'Applying...' : data.override ? "Apply Fixday's tier" : 'Apply triage'}</Button>}
        <Button onClick={() => setShow(show === 'reply' ? null : 'reply')}>{show === 'reply' ? 'Hide tenant reply' : 'Tenant reply'}</Button>
        <Button onClick={() => setShow(show === 'order' ? null : 'order')}>{show === 'order' ? 'Hide work order' : 'Work order'}</Button>
      </Inline>
      {show && (
        <Stack space="space.050">
          <Text color="color.text.subtle">{show === 'reply' ? 'Draft reply to the tenant. Copy it into a public reply; Fixday sends nothing.' : 'Draft work order for the vendor. Copy it into your email or vendor portal.'}</Text>
          <Label labelFor="fixday-draft">{show === 'reply' ? 'Tenant reply' : 'Work order'}</Label>
          <TextArea id="fixday-draft" isReadOnly resize="vertical" minimumRows={10} value={show === 'reply' ? data.reply ?? '' : data.workOrder ?? ''} />
        </Stack>
      )}
      <Text color="color.text.subtle">Ask the Fixday agent in Rovo to rewrite the reply in your voice; the safety lines stay word for word.</Text>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
