/* The page around this editor may already hold a layout: one of its own, or one approved before.
   The editor's first question to its worker is then answered with that layout instead of a new one,
   and asked for real as soon as something that changes the layout is edited. */
(() => {
  const Native = window.Worker;
  let given = null, asked = null;
  addEventListener("message", (e) => { if (e.origin === location.origin && e.source === parent && e.data?.type === "raqmi-studio-job") { given = e.data.context?.given || null; asked = null; } }, true);
  const mark = ({ state: s }) => JSON.stringify([s.kind, s.sheetW, s.margins, s.pinceMm, s.calcMode, s.method, s.gutterMm, s.gripMm, s.bleedLayoutMode, s.cutMethod, s.sharedCut, s.doubleCut, s.defaultGapMm, s.pairGaps, s.rollBlocks?.enabled,
    s.stickers.map((d) => [d.id, d.widthMm, d.heightMm, d.quantity, d.copiesPerSheet, d.orientation, d.bleed, d.bleedLayoutMode, d.intraGapMm, d.groupGapMm])]);
  function answer(m) {
    if (!given || !m?.state?.stickers || m.drag != null || m.space) return null;
    asked ??= mark(m);
    if (asked !== mark(m)) return null;
    const { state } = m, roll = state.kind === "roll";
    return { id: m.id, kind: "layout", calculation: { state: roll ? { ...state, sheetH: given.sheetHeightMm } : state, result: { facesPerSheet: state.method === "recto" ? 1 : 2, method: state.method, alternatives: [], ...given },
      variants: [], failure: null, sheetWaste: new Map(), recommendedSheetId: null, suggestion: null, sharedCut: null, fixedFill: null } };
  }
  window.Worker = class extends Native {
    constructor(url, options) { super(url, options); this.lays = /montage\.worker.*[?&]grid=/.test(String(url)); }
    postMessage(m, transfer) {
      const ready = this.lays && answer(m);
      if (!ready) return super.postMessage(m, transfer);
      setTimeout(() => { this.onmessage?.({ data: ready }); this.onmessage?.({ data: { id: m.id, kind: "advisor", advisor: { choices: [], rejected: [], evaluated: 0, feasible: 0 } } }); });
    }
  };
})();
