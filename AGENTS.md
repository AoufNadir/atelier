# Atelier UI

Use `atelier/public/atelier/controls.css` as the reference for all existing and new pages, dialogs, login screens and embedded PrintFlow. Use `var(--ns-field-size)` for single-line fields, selects, search wrappers, number steppers and the minimum height of standard buttons. It is 38px on desktop and 44px with a coarse pointer. Avoid local height overrides. Keep numeric arrows inside the field. Multiline content, switches and drawing tools use their own dimensions.

Check computed heights, alignment and overflow in desktop and touch layouts when changing forms.
