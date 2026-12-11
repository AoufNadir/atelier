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
cp "$bridge/studio-entry.tsx" "$build_dir/src/"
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
p.write_text(s.replace(anchor, anchor+"""
  if (typeof payload === 'object' && payload !== null && (payload as { source?: unknown }).source === 'raqmi') {
    return {
      title: 'مونتاج مرتبط ببند في رقمي',
      helper: 'اعتمد التوزيع لإعادته إلى البند، أو ارجع للاحتفاظ بالمسودة.',
      adopt: 'اعتماد والعودة إلى البند',
      back: 'العودة إلى البند',
      toast: 'أُرسل المونتاج إلى رقمي',
    };
  }"""))
p = Path('src/components/montage/ResultsPanel.tsx')
s = p.read_text()
assert s.count('اعتماد وإدراج في Devis') == 1
p.write_text(s.replace('اعتماد وإدراج في Devis', 'حفظ المخطط'))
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
