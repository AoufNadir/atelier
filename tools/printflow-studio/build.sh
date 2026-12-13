#!/usr/bin/env bash
# Build only the original PrintFlow studio routes. Frappe serves the output as static files.
set -euo pipefail
bridge=$(cd "$(dirname "$0")" && pwd)
source_repo=$(cd "${1:?Path to your ARTeam-PrintFlow-Kimi checkout}" && pwd)
revision=ba1170c0e81ef40439001637d85e8d630db8c502
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT
git -C "$source_repo" archive "$revision" | tar -x -C "$build_dir"
cp "$bridge"/{index.html,vite.config.mts} "$build_dir/"
cp "$bridge"/{studio-entry.tsx,studio-production.tsx,theme.css} "$build_dir/src/"
cp "$bridge/studio-roll-feed.ts" "$build_dir/src/components/montage/"
cp "$bridge/../../atelier/public/atelier/studio-media.css" "$build_dir/src/"
cd "$build_dir"
if [[ -n "${PRINTFLOW_NODE_MODULES:-}" ]]; then
  ln -s "$PRINTFLOW_NODE_MODULES" node_modules
else
  npm ci --no-audit --no-fund
fi
python3 - <<'PY'
from pathlib import Path
prefix = '/assets/atelier/atelier/printflow-studio'
for f in [*Path('src/components/montage').glob('*.tsx'), Path('src/components/settings/MachinesSection.tsx'),
          Path('src/components/ds/ErrorState.tsx'), Path('src/components/ds/EmptyState.tsx')]:
    s = f.read_text()
    for asset in ('empty-montage.svg', 'machine-digital.svg', 'machine-offset.svg', 'texture-grid.svg', 'texture-halftone.svg'):
        s = s.replace(f'"/{asset}"', f'"{prefix}/{asset}"').replace(f"'/{asset}'", f"'{prefix}/{asset}'")
        s = s.replace(f'url(/{asset})', f'url({prefix}/{asset})')
    f.write_text(s)
# The original desktop breakpoints include its sidebar. Here the frame gets
# the content width after Raqmi has already reserved space for its sidebar.
p = Path('tailwind.config.js')
s = p.read_text()
assert s.count('    extend: {') == 1
p.write_text(s.replace('    extend: {', '    extend: {\n      screens: { xl: "1040px", "2xl": "1296px" },'))
p = Path('src/index.css')
s = p.read_text().splitlines()
s[0] = ''
p.write_text('\n'.join(s)+'\n')
p = Path('src/pages/Montage.tsx')
s = p.read_text()
anchor = 'function linkedReturnCopy(payload: unknown) {'
assert s.count(anchor) == 1
s = s.replace("تم اعتماد المخطط — سيُدرج في Devis الجديد", "حُفظ المخطط في الاستوديو")
s = s.replace(anchor, anchor+"""
  if (typeof payload === 'object' && payload !== null && (payload as { source?: unknown }).source === 'raqmi') {
    return {
      title: '',
      helper: '',
      adopt: (payload as { target?: string }).target === 'calculator' ? 'إضافة إلى حاسبة التكلفة'
        : (payload as { target?: string }).target ? 'اعتماد والعودة إلى البند' : 'اعتماد المخطط للمستند',
      back: 'العودة إلى البند',
      toast: 'أُرسل المونتاج إلى رقمي',
    };
  }""")
old = """        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border border-[var(--line)] bg-white p-4">
          <div><strong>مونتاج كتيّب أو كاتالوغ؟</strong><p className="mt-1 text-xs text-[var(--ink-500)]">ترتيب الصفحات للطباعة الرقمية والتدبيس في الوسط.</p></div>"""
assert old in s
s = s.replace(old, '        <StudioPageAction>')
s = s.replace('>فتح مونتاج الكتيّبات</Link>\n        </div>', '>فتح مونتاج الكتيّبات</Link>\n        </StudioPageAction>')
s = """import { StudioProductionBridge } from '@/studio-production';
import { formatMeasure } from '@/lib/units';
import { createPortal } from 'react-dom';\n""" + s
s = s.replace('export default function Montage() {', """function StudioPageAction({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => setTarget(parent.document.querySelector<HTMLElement>('[data-studio-actions]') ?? document.getElementById('studio-page-actions')), []);
  return target ? createPortal(children, target) : null;
}

export default function Montage() {""")
s = s.replace('rounded-lg bg-[var(--cyan-600)] px-4 py-3 text-sm font-semibold text-white hover:bg-[var(--cyan-700)]', 'studio-booklet-link')
s = s.replace('فتح مونتاج الكتيّبات', 'مونتاج كتيّب')
s = s.replace('minmax(320px,0.85fr)_minmax(0,1.8fr)_minmax(340px,0.95fr)', 'minmax(290px,0.9fr)_minmax(0,1.8fr)_minmax(270px,0.85fr)')
s = s.replace('minmax(380px,0.9fr)_minmax(0,2fr)_minmax(420px,1fr)', 'minmax(310px,0.9fr)_minmax(0,2fr)_minmax(290px,0.85fr)')
s = s.replace("animate={{ scale: result ? [1, 1.04, 1] : 1 }}", "")
s = '\n'.join(line for line in s.split('\n') if 'animate={{ scale: result ?' not in line and "repeatDelay: 1.2" not in line)
s = s.replace('className="h-11 rounded-[10px] bg-[var(--cyan-600)]', 'className="studio-adopt h-11 rounded-[10px] bg-[var(--cyan-600)]')
start = s.index('        returnTarget && (\n        <div className="sticky top-3')
end = s.index('        )\n      )}', start)
s = s[:start] + '''        returnTarget && !studioReadOnly && (
          <StudioPageAction>
            <button type="button" className="studio-adopt studio-toolbar-button" onClick={onAdopt} disabled={computing || (!result && !hasStickerDrafts)}>
              {returnCopy.adopt}
            </button>
          </StudioPageAction>
''' + s[end:]
s = s.replace('  const returnTarget = returnSession?.returnTo;', '  const returnTarget = returnSession?.returnTo;\n  const studioReadOnly = (returnSession?.payload as { readOnly?: boolean } | undefined)?.readOnly;')
s = s.replace('{returnTarget && (', '{returnTarget && !studioReadOnly && (', 1)
s = s.replace('xl:top-[88px]', 'xl:top-0').replace('rollMachine?.mediaWidthMm', 'rollMachine?.loadedMediaWidthMm ?? rollMachine?.mediaWidthMm')
swaps = s.count('          <ControlsPanel')
assert swaps == 1
s = s.replace('          <ControlsPanel', '          <StudioProductionBridge state={state} />\n          <ControlsPanel', 1)
s = s.replace('          className="min-w-0"\n        >\n          <StudioProductionBridge', '          className="min-w-0 studio-controls"\n        >\n          <StudioProductionBridge')
s = s.replace("'h-[560px] min-w-0 xl:sticky", "'studio-canvas-slot h-[560px] min-w-0 xl:sticky")
s = s.replace('          className="min-w-0"\n        >\n          <ResultsPanel', '          className="min-w-0 studio-result-slot"\n        >\n          <ResultsPanel')
s = s.replace('        <SheetCanvas', '        {state.kind === "roll" && <div className="studio-roll-direction"><span>عرض اللفّة ↔ <bdi>{formatMeasure(state.sheetW, unit)} {unit}</bdi></span><span>اتجاه السحب ↓</span></div>}\n        <SheetCanvas', 1)
# Reopen the precise manual layout attached to the current document, even on another device.
s = s.replace('setManualPlaced(savedManualFor(JSON.stringify(buildEngineInput(effective)), calculation.result));',
"""const linked = getMontageSession<MontageUIState, { source?: string; placed?: PlacedPiece[] }>(sessionIdRef.current);
        const exact = linked?.payload?.source === 'raqmi' && JSON.stringify(linked.state) === sent ? linked.payload.placed : null;
        setManualPlaced(exact?.length ? exact : savedManualFor(JSON.stringify(buildEngineInput(effective)), calculation.result));""")
p.write_text(s)
p = Path('src/pages/BookletMontage.tsx')
s = p.read_text()
s = "import { useUnit } from '@/components/layout-context';\nimport { fromMm, toMm, formatMeasure } from '@/lib/units';\n" + s
s = s.replace('  const navigate = useNavigate();', '  const navigate = useNavigate();\n  const { unit } = useUnit();')
s = s.replace('    <label className="block space-y-2 text-[13px]', '    <label className="block space-y-2 text-[13px]', 1)
s = s.replace('min={min} step=', "min={key.endsWith('Mm') ? fromMm(min, unit) : min} step=")
s = s.replace("'' : values[key]}", "'' : key.endsWith('Mm') ? formatMeasure(values[key], unit) : values[key]}")
s = s.replace('NaN : Number(event.target.value)', "NaN : key.endsWith('Mm') ? toMm(Number(event.target.value), unit) : Number(event.target.value)")
s = s.replace("'عرض الصفحة النهائي (mm)'", '`عرض الصفحة النهائي (${unit})`').replace("'ارتفاع الصفحة النهائي (mm)'", '`ارتفاع الصفحة النهائي (${unit})`').replace("'Bleed خارجي (mm)'", '`Bleed خارجي (${unit})`')
s = s.replace('{s.widthMm} × {s.heightMm} mm', '{formatMeasure(s.widthMm, unit)} × {formatMeasure(s.heightMm, unit)} {unit}')
s = s.replace("'الرجوع إلى الدوفي'", "'الرجوع إلى البند'")
s = s.replace('يشمل عدد الصفحات الغلاف إذا كان من نفس الورق. الغلاف بورق منفصل والتجليد اللاصق وملازم الأوفست لها مسارات لاحقة.', 'أدخل عدد الصفحات شامل الغلاف. عند اختيار خامة غلاف مستقلة في رقمي، تُحسب الورقة الخارجية من تلك الخامة.')
s = s.replace('  return <div className="space-y-5" dir="rtl">', '  return <div className="space-y-5" dir="rtl">\n    <div data-studio-media-slot className="studio-booklet-media" />')
p.write_text(s)
# Keep the same precision when a measurement is viewed or edited in a different unit.
p = Path('src/lib/units.ts')
s = p.read_text()
s = s.replace("if (unit === 'm') return trimNumber(Math.round(v * 1000) / 1000);\n  return trimNumber(unit === 'cm' ? round2(v) : Math.round(v));", "return String(Number(v.toFixed(unit === 'm' ? 6 : unit === 'cm' ? 4 : 3)));")
p.write_text(s)
p = Path('src/components/ds/NumberField.tsx')
s = p.read_text().replace("import { parseDecimal, trimNumber }", "import { formatMeasure, parseDecimal, toMm, trimNumber }")
s = "import { useUnit } from '@/components/layout-context';\n" + s
s = s.replace('  const inputId = useId();', """  const inputId = useId();
  const activeUnit = useUnit()?.unit ?? 'mm';
  const measure = unitSuffix === 'mm';
  const display = (n: number) => measure ? formatMeasure(n, activeUnit) : trimNumber(n);""")
s = s.replace('let v = n;', 'let v = measure ? toMm(n, activeUnit) : n;')
s = s.replace('{label}', "{measure ? label.replace(/ \\(مم\\)$/, '') : label}")
s = s.replace('trimNumber(value)', 'display(value)').replace('{unitSuffix}', '{measure ? activeUnit : unitSuffix}').replace('{p}', '{display(p)}')
p.write_text(s)
p = Path('src/components/ds/DimensionGroup.tsx')
s = p.read_text().replace('aria-label="العرض"', "aria-label={label ? label + ' — العرض' : 'العرض'}")
s = s.replace('aria-label="الارتفاع"', "aria-label={label ? label + ' — الارتفاع' : 'الارتفاع'}")
p.write_text(s)
p = Path('src/lib/types.ts')
s = p.read_text()
start = s.index('export interface Machine {')
s = s[:start] + s[start:].replace('  mediaWidthMm?: number;', '  mediaWidthMm?: number;\n  loadedMediaWidthMm?: number;', 1)
s = s.replace('export interface RollBlockSettings {', 'export interface RollBlockSettings {\n  independentFeeds?: boolean;')
s = s.replace('  rollBlocks?: RollBlockSummary[];', '  rollBlocks?: RollBlockSummary[];\n  rollFeeds?: { start: number; end: number }[];')
p.write_text(s)
p = Path('src/components/montage/montage-compute.ts')
s = p.read_text()
assert s.count('const machine = machineOf(state);') == 1
s = s.replace('const machine = machineOf(state);', 'const machine = effectiveMachineOf(state);')
if s.count('machineOf') == 1:
    s = s.replace('  machineOf,\n', '').replace('machineOf, ', '').replace(', machineOf', '')
p.write_text(s)
p = Path('src/lib/roll-pricing.ts')
s = p.read_text().replace('const mediaWidthMm = Number(machine.mediaWidthMm);', 'const mediaWidthMm = Number(machine.loadedMediaWidthMm ?? machine.mediaWidthMm);')
s = s.replace('    enabled: Boolean(source.enabled),', '    enabled: Boolean(source.enabled),\n    independentFeeds: source.independentFeeds === true,')
s = s.replace('  const block = sanitizeRollBlockSettings(blockSettings, mediaWidthMm);\n  const blockX = Math.max(0, (mediaWidthMm - block.widthMm) / 2);', '''  const margins = machine.margins;
  const availableWidth = mediaWidthMm - margins.left - margins.right;
  if (availableWidth <= 0 || (blockSettings.widthMode === 'custom' && blockSettings.widthMm > availableWidth)) {
    return { error: 'عرض البلوك يتجاوز المساحة المتاحة بعد الهوامش الجانبية.' };
  }
  const block = sanitizeRollBlockSettings(blockSettings, availableWidth);
  const blockX = margins.left + (availableWidth - block.widthMm) / 2;
  const interval = block.lengthMm + (block.independentFeeds ? margins.top + margins.bottom : block.gapMm);''')
s = s.replace('    const y = blockIndex * (block.lengthMm + block.gapMm);', '    const y = margins.top + blockIndex * interval;')
s = s.replace('  const consumedLengthMm = rollBlocks.length > 0\n    ? rollBlocks[rollBlocks.length - 1].y + rollBlocks[rollBlocks.length - 1].h\n    : block.lengthMm;', '''  const consumedLengthMm = rollBlocks.at(-1)!.y + block.lengthMm + margins.bottom;
  const rollFeeds = block.independentFeeds
    ? rollBlocks.map(({ y, h }) => ({ start: y - margins.top, end: y + h + margins.bottom }))
    : [{ start: 0, end: consumedLengthMm }];''')
s = s.replace('printableArea: { x: 0, y: 0, w: mediaWidthMm, h: consumedLengthMm },',
              'printableArea: { x: margins.left, y: margins.top, w: availableWidth, h: consumedLengthMm - margins.top - margins.bottom },')
s = s.replace("    rollBlocks,\n    alternatives:", "    rollBlocks,\n    rollFeeds,\n    alternatives:")
start = s.index('  // consumed = max(y+h)')
end = s.index('\n}', start)
s = s[:start] + '''  const contentEndMm = montage.placed.reduce((end, p) => Math.max(end, p.y + p.h + (p.bleed?.bottom ?? 0)), 0);
  const consumedLengthMm = contentEndMm + margins.bottom;
  const consumedM2 = (mediaWidthMm / 1000) * (consumedLengthMm / 1000);
  const printableArea = { ...montage.printableArea, h: contentEndMm - montage.printableArea.y };
  const wastePercent = Math.max(0, 100 * (1 - montage.placed.reduce((sum, p) => sum + p.w * p.h, 0) / (mediaWidthMm * consumedLengthMm)));
  const rollFeeds = [{ start: 0, end: consumedLengthMm }];
  return { montage: { ...montage, sheetHeightMm: consumedLengthMm, printableArea, wastePercent, rollFeeds },
    mediaWidthMm, consumedLengthMm, consumedM2, runs: 1, maxRunLengthM };''' + s[end:]
s = s.replace('  const runs = Math.max(1, Math.ceil(consumedLengthMm / (maxRunLengthM * 1000)));', '  const runs = rollFeeds.length;')
p.write_text(s)
# Reserve the machine margins first, then the gripper on the long edge.
p = Path('src/lib/montage-engine.ts')
s = p.read_text()
start = s.index('  // نموذج الأوفست:', s.index('export function printableArea('))
end = s.index('  const left = m.left;', start)
s = s[:start] + """  const m = machine.margins;
  const pince = machine.kind === 'offset' ? machine.priseDePince ?? 0 : 0;
  const top = m.top;
  const bottom = m.bottom + (sheetW >= sheetH ? pince : 0);
""" + s[end:]
s = s.replace('  const right = m.right;', '  const right = m.right + (sheetW < sheetH ? pince : 0);', 1)
p.write_text(s)
p = Path('src/components/montage/montage-data.ts')
s = p.read_text().replace('رول ${trimNumber((Number(machine.mediaWidthMm) || 0) / 10)}سم — جريمة حتى ${trimNumber(Number(machine.maxRunLengthM) || 0)}م', 'أقصى عرض ${trimNumber((Number(machine.mediaWidthMm) || 0) / 10)} سم')
s = s.replace("state.kind === 'offset' ? offsetBase.margins : { ...state.margins }", "{ ...state.margins }")
p.write_text(s)
p = Path('src/components/montage/StageCard.tsx')
s = p.read_text().replace('className="font-latin grid h-6', 'className="studio-stage-letter font-latin grid h-6', 1)
p.write_text(s)
p = Path('src/components/montage/ControlsPanel.tsx')
s = "import { useUnit } from '@/components/layout-context';\n" + p.read_text()
start = s.index("            {state.kind === 'digital' || state.kind === 'roll' ? (")
end = s.index('              <div>', start)
s = s[:start] + """            <MarginInputs value={state.margins} onChange={(margins) => patch({ margins })} />
            {state.kind === 'offset' && (
""" + s[end:]
s = s.replace('تُطبَّق دائمًا على الحافة الأكبر للورقة.', 'تُضاف مسكة الورق إلى الهامش على الحافة الأطول.')
s = s.replace('formatMeasure, formatPercent, trimNumber', 'formatMeasure, formatPercent, parseDecimal, toMm, trimNumber')
s = s.replace('  const [linked, setLinked] = useState(true);', "  const { unit } = useUnit();\n  const [linked, setLinked] = useState(false);", 1)
s = s.replace("          title={linked ? 'فك الارتباط' : 'ربط الجهات'}", "          aria-pressed={linked}\n          title={linked ? 'فك الارتباط' : 'ربط الجهات'}", 1)
start = s.index('        <div className="relative mb-3 grid grid-cols-3')
end = s.index('        <AnimatePresence mode="wait">', start)
s = s[:start] + '        {!production && (' + s[start:end] + ')}\n' + s[end:]
s = s.replace('            <MachinePicker kind={state.kind} value={state.machineId} onChange={onMachineChange} />', '            {!production && <MachinePicker kind={state.kind} value={state.machineId} onChange={onMachineChange} />}')
s = s.replace('title="نوع الطباعة" summary=', 'title={production ? "هوامش الطباعة" : "نوع الطباعة"} summary=')
s = s.replace('<div className="flex flex-col gap-3">\n      {/* Stage A', '<div className="studio-advanced-controls flex flex-col gap-3">\n      {/* Stage A')
s = s.replace('  const sheetSummary = state.kind', "  const production = new URLSearchParams(location.search).has('linked');\n  const sheetSummary = state.kind")
start = s.index('    ? `رول ${formatMeasure')
end = s.index('\n    : state.customSheet', start)
s = s[:start] + "    ? `عرض اللفّة ${formatMeasure(state.sheetW, 'cm')} سم`" + s[end:]
s = s.replace('Number(machine.mediaWidthMm) || state.sheetW || 1600', 'Number(machine.loadedMediaWidthMm ?? machine.mediaWidthMm) || state.sheetW')
s = s.replace('عرض الرول ثابت حسب الماكينة، ويحسب النظام الطول المستهلك وعدد الجرائم تلقائيًا.', 'يُحسب طول السحب على عرض اللفّة المختارة.')
s = s.replace("{state.kind !== 'roll' && <label", "{!production && state.kind !== 'roll' && <label", 1)
s = s.replace("{state.kind !== 'roll' && state.customSheet &&", "{!production && state.kind !== 'roll' && state.customSheet &&")
start = s.index('      {/* Stage B — sheet */}')
end = s.index('      </StageCard>', start) + len('      </StageCard>')
s = s[:start] + '      {!production && (<>\n' + s[start:end] + '\n      </>)}' + s[end:]
s = s.replace('هوامش الماكينة (مم)', 'هوامش الماكينة ({unit})')
s = s.replace('raw[key] ?? trimNumber(value[key])', 'raw[key] ?? formatMeasure(value[key], unit)')
s = s.replace("Number(e.target.value.replace(',', '.'))", 'toMm(parseDecimal(e.target.value), unit)', 1)
s = s.replace('sticky bottom-0 -mx-1 bg-gradient-to-t from-[var(--paper-50)] via-[var(--paper-50)] to-transparent px-1 pb-1 pt-4', 'mt-3')
s = s.replace('الحساب يعمل تلقائيًا بعد تثبيت البيانات. استخدم الزر فقط عند الحاجة للتحديث الفوري.', 'يُحدّث المخطط تلقائيًا.')
s = s.replace('{state.rollBlocks.enabled && (', '''{state.rollBlocks.enabled && (
                <label className="mb-2 flex items-center gap-2">
                  <input type="checkbox" checked={!!state.rollBlocks.independentFeeds}
                    onChange={(event) => updateRollBlocks({ independentFeeds: event.target.checked })} />
                  سحب مستقل لكل بلوك
                </label>
              )}
              {state.rollBlocks.enabled && (''', 1)
p.write_text(s)
p = Path('src/components/montage/SheetCanvas.tsx')
s = p.read_text()
s = s.replace('  const pad = 56;', '  const pad = Math.max(14, Math.min(56, Math.min(size.w, size.h) * 0.08));')
s = s.replace('{trimNumber(g.w)}×{trimNumber(g.h)}', '{formatMeasure(g.w, unit)} × {formatMeasure(g.h, unit)} {unit}')
s = s.replace('{trimNumber(placed[hovered].w)}×{trimNumber(placed[hovered].h)}mm', '{formatMeasure(placed[hovered].w, unit)} × {formatMeasure(placed[hovered].h, unit)} {unit}')
s = s.replace('            {trimNumber(p.w)}×{trimNumber(p.h)}', '            {formatMeasure(p.w, props.unit)} × {formatMeasure(p.h, props.unit)}')
s = s.replace('            textAnchor="middle"\n            fontSize={Math.min(10, w / 5)}', '            textAnchor="middle"\n            direction="ltr"\n            fontSize={Math.min(10, w / 5)}')
a = s.index('interface PieceProps')
s = s[:a].replace('showLabel={', 'unit={unit} showLabel={') + s[a:].replace('  showLabel: boolean;', '  unit: Unit;\n  showLabel: boolean;', 1)
p.write_text(s)
p = Path('src/components/montage/SheetCanvas.tsx')
s = "import { internalFeedBands } from './studio-roll-feed';\n" + p.read_text()
s = s.replace('() => forbiddenBands(state, area, result),',
              '() => [...forbiddenBands(state, area, result), ...internalFeedBands(state, result)],')
s = s.replace('{bands.map((b, bi) => (', '''{state.kind === 'roll' && bands.map((b, bi) => (
                <rect key={bi} x={b.x} y={b.y} width={b.w} height={b.h} fill="url(#mg-hatch-gutter)" pointerEvents="none" />
              ))}
              {state.kind !== 'roll' && bands.map((b, bi) => (''')
p.write_text(s)
p = Path('src/components/montage/pdf-export.ts')
s = "import { internalFeedBands } from './studio-roll-feed';\n" + p.read_text()
s = s.replace("    doc.rect(a.x, a.y, a.w, a.h, 'F');",
              "    doc.rect(a.x, a.y, a.w, a.h, 'F');\n    for (const band of internalFeedBands(state, result)) {\n      hatchRect(doc, band.x, band.y, band.w, band.h, PAPER_200, LINE_STRONG, 1);\n    }")
p.write_text(s)
p = Path('src/components/montage/manual-layout.ts')
s = p.read_text()
s = s.replace('  const counts = new Map<string, number>();', '''  if (state.kind === 'roll') {
    const contentEnd = placed.reduce((end, p) => Math.max(end, p.y + p.h + (p.bleed?.bottom ?? 0)), state.margins.top);
    const height = result.rollBlocks?.length || !placed.length ? result.sheetHeightMm : contentEnd + state.margins.bottom;
    const waste = 1 - placed.reduce((sum, p) => sum + p.w * p.h, 0) / (result.sheetWidthMm * height);
    return { ...result, placed, copiesPerSheet: placed.length,
      sheetHeightMm: height, wastePercent: Math.max(0, waste * 100),
      printableArea: { ...result.printableArea, h: height - state.margins.top - state.margins.bottom },
      rollFeeds: result.rollBlocks?.length ? result.rollFeeds : [{ start: 0, end: height }] };
  }
  const counts = new Map<string, number>();''')
p.write_text(s)
p = Path('src/components/montage/ResultsPanel.tsx')
s = p.read_text()
assert s.count('اعتماد وإدراج في Devis') == 1
s = s.replace('اعتماد وإدراج في Devis', 'حفظ المخطط').replace('عدد الجرائم', 'مرات السحب').replace('</span> جريمة', '</span> سحب')
s = s.replace('import { useEffect, useRef, useState }', 'import { useState }')
start = s.index('/** Animated count-up number')
end = s.index('function AdvisorPanel', start)
s = s[:start] + '''function ProductionNumber({ value }: { value: number }) {
  return <span dir="ltr" className="font-latin tabular-nums">{value.toLocaleString('en-US')}</span>;
}

''' + s[end:]
s = s.replace('<CountUp ', '<ProductionNumber ')
start = s.index('  const sheetLabel = isRoll')
end = s.index('  const verdictWords', start)
s = s[:start] + '  const sheetLabel = `${formatMeasure(result.sheetWidthMm, unit)} × ${formatMeasure(result.sheetHeightMm, unit)} ${unit}`;\n' + s[end:]
a = s.index('          {verdictWords.map(')
b = s.index('        </p>', a)
s = s[:a] + '          <bdi className="studio-dimensions">{sheetLabel}</bdi>\n' + s[b:]
s = s.replace("  const verdictWords = [isRoll ? 'رول' : 'ورقة', sheetLabel];\n", '')
s = s.replace("  const isRoll = state.kind === 'roll';", "  const isRoll = state.kind === 'roll';\n  const linkedProduction = new URLSearchParams(location.search).has('linked');")
s = s.replace('Math.max(1, Math.ceil(result.sheetHeightMm / ((Number(machine.maxRunLengthM) || 10) * 1000)))', '(result.rollFeeds?.length ?? 1)')
s = s.replace('        {/* why note */}', '''        {isRoll && result.rollFeeds && (
          <p className="mb-2 text-[13px] text-[var(--ink-500)]">
            الترتيب والتباعد <bdi>{formatMeasure(result.sheetHeightMm - runCount * (state.margins.top + state.margins.bottom), unit)} {unit}</bdi>
            {' · '}البداية <bdi>{formatMeasure(state.margins.top, unit)} {unit}</bdi>
            {' · '}النهاية <bdi>{formatMeasure(state.margins.bottom, unit)} {unit}</bdi>
            {runCount > 1 ? ' لكل سحب' : ''}
          </p>
        )}
        {/* why note */}''')
s = s.replace('>التوصية الذكية</h3>', '>{linkedProduction ? "نتيجة المونتاج" : "التوصية الذكية"}</h3>')
a = s.index('        {/* why note */}')
b = s.index('        {/* CTAs */}', a)
note = s[a:b].replace('        <p className=', '        {!linkedProduction && <p className=', 1).replace('        </p>', '        </p>}', 1)
s = s[:a] + note + s[b:]
s = s.replace('العرض ثابت والطول محسوب من الاستهلاك الفعلي.', 'حُسب طول السحب على عرض اللفّة المختارة.')
s = s.replace('جريمة', 'سحب').replace('جرائم', 'مرات السحب')

s = s.replace('className="rounded-[14px] border border-[var(--cyan-100)] bg-[var(--cyan-50)] p-4 shadow-[var(--shadow-card)]"', 'className="studio-recommendation rounded-[14px] border p-4"')
p.write_text(s)
PY
# The original public folder includes assets for other PrintFlow pages. Only carry the studio's.
mkdir studio-public
cp public/{empty-montage,machine-digital,machine-offset,texture-grid,texture-halftone}.svg studio-public/
./node_modules/.bin/tsc -b
./node_modules/.bin/vite build --config vite.config.mts --outDir dist-studio
# Build output is replaced only after a successful compile.
target="$bridge/../../atelier/public/atelier/printflow-studio"
mkdir -p "$target"
find "$target" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
cp -R dist-studio/. "$target/"
