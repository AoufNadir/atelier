import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router';
import { Toaster, toast } from 'sonner';
import Montage from '@/pages/Montage';
import BookletMontage from '@/pages/BookletMontage';
import MachinesSection from '@/components/settings/MachinesSection';
import ErrorBoundary from '@/components/ds/ErrorBoundary';
import { initialStudioState, type MontageUIState } from '@/components/montage/montage-data';
import { consumeMontageCommit, makeMontageSessionId, saveMontageSession } from '@/lib/montage-session';
import { openLocalStore } from '@/lib/local-store';
import { db, ensureSeeded } from '@/lib/storage';
import { machineOrDefault, registerMachineSource } from '@/lib/machine-catalog';
import type { Machine, Unit } from '@/lib/types';
import '@/index.css';

const origin = window.location.origin;
const linked = new URLSearchParams(location.search).get('linked') === '1';
const send = (type: string, data = {}) => parent.postMessage({ type, ...data }, origin);

interface Job {
  item_code: string;
  width_mm?: number;
  height_mm?: number;
  qty?: number;
  side_mm?: number;
  lead_mm?: number;
  trail_mm?: number;
  gap_mm?: number;
  rotation?: "auto" | "fixed" | "rotated";
}
interface StudioContext {
  job: Job;
  roll: { item_name: string; width: number; length?: number };
  machine: { name: string; width_mm: number };
}

function initJob({ job, roll, machine }: StudioContext) {
  const margins = { left: job.side_mm || 0, right: job.side_mm || 0, top: job.lead_mm || 0, bottom: job.trail_mm || 0 };
  const width = Math.round(roll.width * 1000);
  const rollMachine: Machine = {
    ...machineOrDefault(undefined, 'roll'),
    id: 'raqmi-linked-roll',
    name: machine.name,
    mediaWidthMm: width,
    margins,
    maxRunLengthM: roll.length || 50,
    enabled: true,
    isDefault: false,
  };
  // This virtual machine represents the selected stock media for the current job.
  registerMachineSource(() => [...db.machines.list(), rollMachine]);
  const initial = initialStudioState();
  const zero = { left: 0, right: 0, top: 0, bottom: 0 };
  const horizontal = (job.width_mm || 0) >= (job.height_mm || 0);
  const orientation = !job.rotation || job.rotation === 'auto' ? 'auto'
    : (horizontal !== (job.rotation === 'rotated')) ? 'horizontal' : 'vertical';
  const state: MontageUIState = {
    ...initial, kind: 'roll', machineId: rollMachine.id, margins, sheetW: width,
    sheetH: (rollMachine.maxRunLengthM || 50) * 1000, autoSuggest: false,
    bleedShared: zero,
    stickers: [{ ...initial.stickers[0], widthMm: job.width_mm || 0, heightMm: job.height_mm || 0,
      quantity: job.qty || 1, bleed: zero, intraGapMm: job.gap_mm || 0, orientation }],
    rollBlocks: { ...initial.rollBlocks, enabled: false, widthMode: 'machine', widthMm: width },
  };
  const id = makeMontageSessionId();
  saveMontageSession({ id, state, source: 'devis', returnTo: '/raqmi-return', createdAt: new Date().toISOString(),
    payload: { source: 'raqmi', printKind: 'roll', itemCode: job.item_code } });
  // The original pages read the session from the browser URL on mount.
  const url = new URL(location.href);
  url.searchParams.set('session', id);
  history.replaceState(null, '', url);
}

function StudioLayout() {
  const [unit, setUnit] = useState<Unit>('mm');
  return <main className="w-full max-w-none px-4 py-4 sm:px-6 sm:py-6 md:px-8 md:py-8" dir="rtl">
    <Outlet context={{ unit, setUnit }} />
  </main>;
}

function ReturnToRaqmi() {
  const { search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const params = new URLSearchParams(search);
    const id = params.get('montageSession');
    if (!id) { send('raqmi-studio-close'); return; }
    const commit = consumeMontageCommit<MontageUIState, { itemCode?: string }>(id);
    if (!commit) { navigate('/montage', { replace: true }); return; }
    // Retain the linked editor if Raqmi needs the operator to adjust the layout.
    saveMontageSession({ ...commit.session, state: commit.state });
    const receive = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== parent || event.data?.type !== 'raqmi-studio-rejected') return;
      navigate('/montage', { replace: true });
      toast.error(event.data.message);
    };
    window.addEventListener('message', receive);
    const { kind, margins, stickers, rollBlocks, calcMode } = commit.state;
    const design = stickers[0];
    const blockedLength = commit.result.rollBlocks?.reduce((end, block) => Math.max(end, block.y + block.h), 0);
    const drawnLength = blockedLength || commit.placed.reduce((end, piece) => Math.max(end, piece.y + piece.h), 0) + margins.bottom;
    send('raqmi-studio-adopt', { job: {
      kind, designCount: stickers.length, calcMode, item_code: commit.session.payload?.itemCode,
      width_mm: design?.widthMm, height_mm: design?.heightMm, qty: design?.quantity,
      rollWidth: commit.result.sheetWidthMm, length: drawnLength, placedCount: commit.placed.length,
      blocked: rollBlocks.enabled, margins, gap: design?.intraGapMm ?? 0,
      bleed: design?.bleed, rotated: commit.placed[0]?.rotated,
    } });
    return () => window.removeEventListener('message', receive);
  }, [search, navigate]);
  return <p role="status">جارٍ اعتماد المونتاج في رقمي…</p>;
}

function Studio() {
  return <MemoryRouter initialEntries={['/montage']}>
    <ErrorBoundary>
      <Routes>
        <Route element={<StudioLayout />}>
          <Route path="/montage" element={<Montage />} />
          <Route path="/montage/booklet" element={<BookletMontage />} />
          <Route path="/settings" element={<><Link className="mb-5 inline-block text-[var(--cyan-700)]" to="/montage">الرجوع إلى المونتاج</Link><MachinesSection /></>} />
          <Route path="/raqmi-return" element={<ReturnToRaqmi />} />
        </Route>
      </Routes>
      <Toaster position="bottom-left" dir="rtl" richColors toastOptions={{ style: { fontFamily: 'Cairo, sans-serif' } }} />
    </ErrorBoundary>
  </MemoryRouter>;
}

async function start() {
  const root = createRoot(document.getElementById('root')!);
  try {
    await openLocalStore();
    ensureSeeded();
    if (linked) {
      const receive = (event: MessageEvent) => {
        if (event.origin !== origin || event.source !== parent || event.data?.type !== 'raqmi-studio-job') return;
        window.removeEventListener('message', receive);
        try { initJob(event.data.context); root.render(<Studio />); }
        catch { send('raqmi-studio-error'); }
      };
      window.addEventListener('message', receive);
      send('raqmi-studio-ready');
    } else root.render(<Studio />);
  } catch {
    send('raqmi-studio-error');
    root.render(<p role="alert">تعذّر فتح استوديو المونتاج.</p>);
  }
}
void start();
