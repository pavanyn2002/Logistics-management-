import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { ApiClient, ApiError, errorMessage } from '../lib/api';
import { isNewRead, isScanned, normaliseCode, ParcelList, ScanStage } from '../lib/parcels';
import { actionQueue } from '../services';
import { useApp } from '../state';
import { Button, Card, colors, Field, Note, s } from '../ui';

interface ScanAnswer extends ParcelList {
  code: string;
  already: boolean;
  missing: string[];
}

const CAMERA_HEIGHT = 240;
const BARCODES = { barcodeTypes: ['code128' as const, 'qr' as const] };

/** The label codes of a trip's scans still waiting for signal at a stage. */
export function queuedScans(tripId: string, stage: ScanStage): string[] {
  return actionQueue().pending(tripId).flatMap((a) => (a.kind === 'scan' && a.body.stage === stage ? [a.body.code] : []));
}

/**
 * Scanning parcel labels onto the vehicle or off it (PRD RTS-3; task L31): with the camera, or by typing the code
 * (a damaged label, or a Bluetooth scanner that types). With no signal a scan is kept on the phone and sent later;
 * scanning twice is harmless, so a resend is safe.
 */
export function ScanPanel({ api, tripId, stage, parcels, onChange }: { api: ApiClient; tripId: string; stage: ScanStage; parcels: ParcelList; onChange: (p: ParcelList) => void }) {
  const { t } = useApp();
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraOpen, setCameraOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState<{ text: string; kind: 'info' | 'error' | 'ok' } | null>(null);
  const [, setQueuedCount] = useState(0);
  const lastRead = useRef<{ code: string; at: number } | null>(null);

  const waiting = new Set(queuedScans(tripId, stage));
  const done = parcels.items.filter((p) => isScanned(p, stage) || waiting.has(p.code)).length;

  /** Keeps a scan on the phone until there is signal. */
  function keep(code: string) {
    const kept = actionQueue().add({ id: `${tripId}:scan:${stage}:${code}`, kind: 'scan', tripId, body: { code, stage }, createdAt: new Date().toISOString() });
    setNote(kept ? { text: t('scan.saved', { code }), kind: 'info' } : { text: t('error.queueFull'), kind: 'error' });
    setQueuedCount(actionQueue().size);
  }

  async function submit(raw: string) {
    const code = normaliseCode(raw);
    if (!code) {
      setNote({ text: t('scan.badCode'), kind: 'error' });
      return;
    }
    try {
      const r = await api.post<ScanAnswer>(`/trips/${tripId}/scans`, { code, stage });
      onChange({ items: r.items, progress: r.progress });
      setNote({ text: t(r.already ? 'scan.already' : 'scan.ok', { code: r.code || code }), kind: 'ok' });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NETWORK') {
        keep(code);
        return;
      }
      // A wrong parcel (the server names the order it belongs to) or the trip not at the right place.
      setNote({ text: errorMessage(e), kind: 'error' });
    }
  }

  function handleRead({ data }: { data: string }) {
    const code = normaliseCode(data);
    const now = Date.now();
    if (!code || !isNewRead(lastRead.current, code, now)) return;
    lastRead.current = { code, at: now };
    submit(code);
  }

  async function handleOpenCamera() {
    const granted = permission?.granted || (await requestPermission()).granted;
    if (granted) setCameraOpen(true);
    else setNote({ text: t('scan.cameraDenied'), kind: 'error' });
  }

  async function handleTyped() {
    const code = typed;
    setTyped('');
    await submit(code);
  }

  return (
    <Card>
      <Text style={s.strong}>{t(stage === 'LOAD' ? 'scan.titleLoad' : 'scan.titleDrop')}</Text>
      <Text style={s.muted}>{t('scan.progress', { done, of: parcels.items.length })}</Text>
      {[...parcels.items].sort((a, b) => a.seq - b.seq).map((p) => {
        const scanned = isScanned(p, stage);
        const queued = !scanned && waiting.has(p.code);
        return (
          <Text key={p.id} style={[s.text, scanned && { color: colors.ok }]}>
            {scanned ? '✓' : queued ? '…' : '○'} {p.code}{queued ? ` (${t('scan.waiting')})` : ''}
          </Text>
        );
      })}
      <Note text={note?.text ?? null} kind={note?.kind} />
      {cameraOpen ? (
        <View style={{ gap: 8 }}>
          <View style={{ height: CAMERA_HEIGHT, borderRadius: 10, overflow: 'hidden' }}>
            <CameraView style={{ flex: 1 }} facing="back" barcodeScannerSettings={BARCODES} onBarcodeScanned={handleRead} />
          </View>
          <Button kind="secondary" label={t('scan.closeCamera')} onPress={() => setCameraOpen(false)} />
        </View>
      ) : (
        <Button kind="secondary" label={t('scan.camera')} onPress={handleOpenCamera} />
      )}
      <Field label={t('scan.code')} autoCapitalize="characters" autoCorrect={false} value={typed} onChangeText={setTyped} onSubmitEditing={handleTyped} returnKeyType="done" />
      <Button kind="secondary" label={t('scan.add')} onPress={handleTyped} disabled={!typed.trim()} />
    </Card>
  );
}
