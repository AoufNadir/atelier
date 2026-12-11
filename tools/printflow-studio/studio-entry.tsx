import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router';
import { Toaster, toast } from 'sonner';
import Montage from '@/pages/Montage';
import BookletMontage from '@/pages/BookletMontage';
import MachinesSection from '@/components/settings/MachinesSection';
import ErrorBoundary from '@/components/ds/ErrorBoundary';
import { GROUP_COLORS, initialStudioState, type MontageUIState } from '@/components/montage/montage-data';
import { consumeMontageCommit, makeMontageSessionId, saveMontageSession } from '@/lib/montage-session';
import { openLocalStore } from '@/lib/local-store';
import { db, ensureSeeded } from '@/lib/storage';
import { machineOrDefault, registerMachineSource } from '@/lib/machine-catalog';
import type { Machine, PlacedPiece, Unit } from '@/lib/types';
import '@/index.css';
import './theme.css';

const origin = window.location.origin;
const linked = new URLSearchParams(location.search).get('linked') === '1';
const send = (type: string, data = {}) => parent.postMessage({ type, ...data }, origin);
const units = ['mm', 'cm', 'm'] as const;
const unitKey = 'raqmi-studio-display-unit';
const draftKey = 'arteam-printflow:montage-state-draft';
const zero = { left: 0, right: 0, top: 0, bottom: 0 };
const mm = (n: number) => Number(n.toFixed(3));

interface StudioContext {
  job: {
    width_mm?: number;
    height_mm?: number;
    qty?: number;
    side_mm?: number;
    lead_mm?: number;
    trail_mm?: number;
    gap_mm?: number;
    rotation?: 'auto' | 'fixed' | 'rotated';
  };
  media: { item_code: string; kind: 'roll' | 'sheet'; width_mm: number; height_mm: number };
  machine: { name: string; width_mm: number };
  saved?: { state: MontageUIState; pieces?: Geometry[] };
  target?: 'offer' | 'order' | 'calculator';
  free: boolean;
}

type Geometry = [number, number, number, number, number, number, number, boolean, number, number];
type SessionData = { itemCode: string; placed?: PlacedPiece[]; target?: StudioContext['target'] };

function recentDraft() {
  try { return JSON.parse(localStorage.getItem(draftKey) || 'null') as MontageUIState | null; }
  catch { return null; }
}

function initJob({ job, media, machine, saved, target, free }: StudioContext) {
  const roll = media.kind === 'roll';
  const recent = free ? recentDraft() : null;
  const draft = recent && roll === (recent.kind === 'roll') ? recent : null;
  const initial = saved?.state ?? draft ?? initialStudioState();
  const legacyMargins = { left: job.side_mm || 0, right: job.side_mm || 0, top: job.lead_mm || 0, bottom: job.trail_mm || 0 };
  const margins = saved || draft ? initial.margins : roll ? legacyMargins : initial.margins;
  const width = media.width_mm;
  const height = media.height_mm || 50_000;
  const kind = roll ? 'roll' : initial.kind === 'offset' ? 'offset' : 'digital';
  let machineId = initial.machineId;
  if (roll) {
    const rollMachine: Machine = {
      ...machineOrDefault(undefined, 'roll'), id: 'raqmi-linked-roll', name: machine.name,
      mediaWidthMm: width, margins, maxRunLengthM: height / 1000, enabled: true, isDefault: false,
    };
    registerMachineSource(() => [...db.machines.list(), rollMachine]);
    machineId = rollMachine.id;
  }
  const horizontal = (job.width_mm || 0) >= (job.height_mm || 0);
  const orientation = !job.rotation || job.rotation === 'auto' ? 'auto'
    : (horizontal !== (job.rotation === 'rotated')) ? 'horizontal' : 'vertical';
  const state: MontageUIState = {
    ...initial, kind, machineId, margins, sheetW: width, sheetH: height, autoSuggest: false,
    customSheet: !roll && !saved?.state.booklet,
    ...(roll && !saved && !draft ? { bleedShared: zero } : {}),
    stickers: saved || draft ? initial.stickers : [{
      ...initialStudioState().stickers[0], widthMm: job.width_mm || 0, heightMm: job.height_mm || 0,
      quantity: job.qty || 1, ...(roll ? { bleed: zero, intraGapMm: job.gap_mm || 0, orientation } : {}),
    }],
    rollBlocks: { ...initial.rollBlocks, ...(!saved && !draft ? { enabled: false } : {}), widthMm: width },
  };
  const placed = saved?.pieces?.map(([i, x, y, w, h, right, bottom, rotated, left, top]) => ({
    x, y, w, h, rotated, groupId: state.stickers[i].id, color: GROUP_COLORS[i % GROUP_COLORS.length],
    bleed: { left, top, right, bottom },
  }));
  const id = makeMontageSessionId();
  saveMontageSession({ id, state, source: 'devis', returnTo: '/raqmi-return', createdAt: new Date().toISOString(),
    payload: { source: 'raqmi', printKind: kind, itemCode: media.item_code, placed, target } });
  const url = new URL(location.href);
  url.searchParams.set('session', id);
  history.replaceState(null, '', url);
  return state.booklet ? '/montage/booklet' : '/montage';
}

function StudioLayout() {
  const { pathname } = useLocation();
  const [unit, setUnitValue] = useState<Unit>(() => {
    const saved = localStorage.getItem(unitKey);
    return units.find((u) => u === saved) ?? 'mm';
  });
  const setUnit = (value: Unit) => {
    setUnitValue(value);
    localStorage.setItem(unitKey, value);
  };
  useEffect(() => { send('raqmi-studio-view', { booklet: pathname === '/montage/booklet' }); }, [pathname]);
  return <main className="studio-shell" dir="rtl">
    <div className="studio-toolbar">
      <div className="studio-units" role="group" aria-label="وحدة القياس">
        {units.map((value) => <button key={value} type="button" aria-pressed={unit === value} onClick={() => setUnit(value)}>{value}</button>)}
      </div>
      <div id="studio-page-actions" className="studio-page-actions" />
    </div>
    <Outlet context={{ unit, setUnit }} />
  </main>;
}

function ReturnToRaqmi() {
  const { search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const id = new URLSearchParams(search).get('montageSession');
    if (!id) { send('raqmi-studio-close'); return; }
    const commit = consumeMontageCommit<MontageUIState, SessionData>(id);
    if (!commit) { navigate('/montage', { replace: true }); return; }
    const { state, result, placed, session } = commit;
    const path = result.book ? '/montage/booklet' : '/montage';
    const receive = (event: MessageEvent) => {
      if (event.origin !== origin || event.source !== parent) return;
      if (event.data?.type === 'raqmi-studio-rejected' || event.data?.type === 'raqmi-studio-accepted') {
        navigate(path, { replace: true });
        if (event.data.message) toast.error(event.data.message);
      }
    };
    window.addEventListener('message', receive);
    saveMontageSession({ ...session, state, payload: session.payload && { ...session.payload, placed } });
    const design = state.stickers[0];
    const drawings = state.stickers.map(({ asset: _asset, cutContour: _cutContour, ...sticker }) => sticker);
    const pieces = placed.map((p): Geometry => [
      drawings.findIndex((s) => s.id === p.groupId), mm(p.x), mm(p.y), mm(p.w), mm(p.h),
      mm(p.bleed?.right ?? 0), mm(p.bleed?.bottom ?? 0), p.rotated,
      mm(p.bleed?.left ?? 0), mm(p.bleed?.top ?? 0),
    ]);
    if (session.payload?.target === 'calculator') {
      send('raqmi-studio-adopt', { legacy: {
        kind: state.kind, designCount: drawings.length, calcMode: state.calcMode, item_code: session.payload.itemCode,
        width_mm: design?.widthMm, height_mm: design?.heightMm, qty: design?.quantity,
        rollWidth: result.sheetWidthMm,
        length: placed.reduce((end, piece) => Math.max(end, piece.y + piece.h), 0) + state.margins.bottom,
        placedCount: placed.length, blocked: state.rollBlocks.enabled, margins: state.margins,
        gap: design?.intraGapMm ?? 0, bleed: design?.bleed, rotated: placed[0]?.rotated,
      } });
    } else {
      const blockEnd = result.rollBlocks?.reduce((end, block) => Math.max(end, block.y + block.h), 0);
      send('raqmi-studio-adopt', { job: {
        studio: 1, kind: result.book ? 'booklet' : state.kind, item_code: session.payload?.itemCode,
        machine: machineOrDefault(state.machineId, state.kind).name,
        sheet_width: mm(result.sheetWidthMm), sheet_height: mm(result.sheetHeightMm),
        designs: drawings.map((s) => [mm(s.widthMm), mm(s.heightMm), s.quantity]),
        pieces, runs: result.sheetsNeeded, tail: state.margins.bottom, block_end: blockEnd,
        book: result.book?.input, state: { ...state, stickers: drawings },
        mode: state.calcMode,
      } });
    }
    return () => window.removeEventListener('message', receive);
  }, [search, navigate]);
  return <p role="status">جارٍ التحقق من المخطط والخامة…</p>;
}

function Studio({ path = '/montage' }) {
  return <MemoryRouter initialEntries={[path]}>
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
        try { root.render(<Studio path={initJob(event.data.context)} />); }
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
