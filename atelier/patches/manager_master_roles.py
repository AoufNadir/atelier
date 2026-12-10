"""Managers added from «الإعدادات ← الفريق» lacked the ERPNext roles behind two of their actions: creating a
supplier (Purchase Master Manager) and counting stock (Stock Manager). Give every workshop manager the roles of the
manager role that they miss. Only adds missing roles; safe to run again."""

import frappe


def execute():
	from atelier.simple import MANAGER_ROLES

	wanted = [r for r in MANAGER_ROLES if frappe.db.exists("Role", r)]
	for user in frappe.get_all("DefaultValue", filters={"defkey": "atelier_role", "defvalue": "manager"}, pluck="parent"):
		if not frappe.db.exists("User", user):
			continue
		have = set(frappe.get_roles(user))
		missing = [r for r in wanted if r not in have]
		if missing:
			frappe.get_doc("User", user).add_roles(*missing)
