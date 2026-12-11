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
cp "$bridge"/{studio-entry.tsx,theme.css} "$build_dir/src/"
cd "$build_dir"
if [[ -n "${PRINTFLOW_NODE_MODULES:-}" ]]; then
  ln -s "$PRINTFLOW_NODE_MODULES" node_modules
else
  npm ci --no-audit --no-fund
fi
python3 - <<'PY'
from pathlib import Path
prefix = '/assets/atelier/atelier/printflow-studio'
for f in [*Path('src/components/montage').glob('*.tsx'), Path('src/components/settings/MachinesSection.tsx')]:
    s = f.read_text()
    for asset in ('empty-montage.svg', 'machine-digital.svg', 'machine-offset.svg', 'texture-grid.svg'):
        s = s.replace(f'"/{asset}"', f'"{prefix}/{asset}"').replace(f"'/{asset}'", f"'{prefix}/{asset}'")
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
s = """import { createPortal } from 'react-dom';\n""" + s
s = s.replace('export default function Montage() {', """function StudioPageAction({ children }: { children: React.ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useEffect(() => setTarget(document.getElementById('studio-page-actions')), []);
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
s = s[:start] + '''        returnTarget && (
          <StudioPageAction>
            <button type="button" className="studio-adopt studio-toolbar-button" onClick={onAdopt} disabled={computing || (!result && !hasStickerDrafts)}>
              {returnCopy.adopt}
            </button>
          </StudioPageAction>
''' + s[end:]
s = s.replace('        <SheetCanvas', '        {state.kind === "roll" && <div className="studio-roll-direction"><span>عرض اللفّة ↔</span><span>اتجاه السحب ↓</span></div>}\n        <SheetCanvas', 1)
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
p = Path('src/components/montage/ControlsPanel.tsx')
s = "import { useUnit } from '@/components/layout-context';\n" + p.read_text()
s = s.replace('formatMeasure, formatPercent, trimNumber', 'formatMeasure, formatPercent, parseDecimal, toMm, trimNumber')
s = s.replace('  const [linked, setLinked] = useState(true);', "  const { unit } = useUnit();\n  const [linked, setLinked] = useState(true);", 1)
s = s.replace('هوامش الماكينة (مم)', 'هوامش الماكينة ({unit})')
s = s.replace('raw[key] ?? trimNumber(value[key])', 'raw[key] ?? formatMeasure(value[key], unit)')
s = s.replace("Number(e.target.value.replace(',', '.'))", 'toMm(parseDecimal(e.target.value), unit)', 1)
s = s.replace('sticky bottom-0 -mx-1 bg-gradient-to-t from-[var(--paper-50)] via-[var(--paper-50)] to-transparent px-1 pb-1 pt-4', 'mt-3')
s = s.replace('الحساب يعمل تلقائيًا بعد تثبيت البيانات. استخدم الزر فقط عند الحاجة للتحديث الفوري.', 'يُحدّث المخطط تلقائيًا.')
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
s = s.replace('className="rounded-[14px] border border-[var(--cyan-100)] bg-[var(--cyan-50)] p-4 shadow-[var(--shadow-card)]"', 'className="studio-recommendation rounded-[14px] border p-4"')
p.write_text(s)
PY
# The original public folder includes assets for other PrintFlow pages. Only carry the studio's.
mkdir studio-public
cp public/{empty-montage,machine-digital,machine-offset,texture-grid}.svg studio-public/
./node_modules/.bin/tsc -b
./node_modules/.bin/vite build --config vite.config.mts --outDir dist-studio
# Build output is replaced only after a successful compile.
target="$bridge/../../atelier/public/atelier/printflow-studio"
mkdir -p "$target"
find "$target" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
cp -R dist-studio/. "$target/"
