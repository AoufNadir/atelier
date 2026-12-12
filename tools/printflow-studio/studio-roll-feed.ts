import type { MontageResult } from '@/lib/types';
import type { MontageUIState, Rect } from './montage-data';

export function internalFeedBands(state: MontageUIState, result: MontageResult | null | undefined): Rect[] {
  if (state.kind !== 'roll' || !result?.rollFeeds) return [];
  const blocks = result.rollBlocks ?? [];
  return blocks.slice(1).flatMap((block, i) => {
    const end = blocks[i].y + blocks[i].h;
    return block.y > end ? [{ x: 0, y: end, w: result.sheetWidthMm, h: block.y - end }] : [];
  });
}
