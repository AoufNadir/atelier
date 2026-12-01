"""Managers added from «الإعدادات ← الفريق» before 2026-12 lacked the price-list role (Sales Master Manager): add it.
Only adds a missing role; nothing else on the user changes. Safe to run again."""

import frappe


def execute():
	if not frappe.db.exists("Role", "Sales Master Manager"):
		return
	for user in frappe.get_all("DefaultValue", filters={"defkey": "atelier_role", "defvalue": "manager"}, pluck="parent"):
		if not frappe.db.exists("User", user) or "Sales Master Manager" in frappe.get_roles(user):
			continue
		frappe.get_doc("User", user).add_roles("Sales Master Manager")
