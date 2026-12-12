import { useEffect } from 'react';
import {
  stickerBleed, type MontageUIState,
} from '@/components/montage/montage-data';

const origin = window.location.origin;
const linked = new URLSearchParams(location.search).has('linked');
const round = (n: number) => +n.toFixed(3);

/** Report dimensions in millimetres. The parent owns the live stock catalog. */
function comparisonSpec(state: MontageUIState) {
  const [design] = state.stickers;
  if (state.stickers.length !== 1 || !design || state.rollBlocks.enabled || state.calcMode !== 'quantity') return null;
  const bleed = stickerBleed(state, design);
  const width = design.widthMm + bleed.left + bleed.right;
  const height = design.heightMm + bleed.top + bleed.bottom;
  const rotation = !design.orientation || design.orientation === 'auto' ? 'auto' :
    (width >= height) === (design.orientation === 'horizontal') ? 'fixed' : 'rotated';
  return {
    width_mm: round(width), height_mm: round(height), qty: design.quantity,
    side_mm: state.kind === 'offset' ? 0 : (state.margins.left + state.margins.right) / 2,
    lead_mm: state.kind === 'offset' ? 0 : state.margins.top,
    trail_mm: state.kind === 'offset' ? 0 : state.margins.bottom,
    gap_mm: Math.max(design.intraGapMm ?? 0, state.defaultGapMm ?? 0, state.doubleCut ? state.gutterMm : 0),
    pince_mm: state.pinceMm, rotation,
    method: state.method, gutter_mm: state.gutterMm, grip_mm: state.gripMm,
  };
}

export function StudioProductionBridge({ state }: { state: MontageUIState }) {
  const spec = JSON.stringify(comparisonSpec(state));
  useEffect(() => {
    if (linked) parent.postMessage({ type: 'raqmi-studio-comparison', spec: JSON.parse(spec) }, origin);
  }, [spec]);
  useEffect(() => {
    if (!linked) return;
    const handle = (event: MessageEvent) => {
      if (event.source === parent && event.origin === origin && event.data?.type === 'raqmi-studio-request-state') {
        // Keep the artwork and production settings, and recalculate its coordinates for the new media.
        parent.postMessage({ type: 'raqmi-studio-keep-state', state }, origin);
      }
    };
    window.addEventListener('message', handle);
    return () => window.removeEventListener('message', handle);
  }, [state]);
  return linked ? <div data-studio-media-slot className="studio-material-slot" /> : null;
}
