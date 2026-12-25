import frappe


def rollback(save_point):
	"""Undo a test, cached defaults included: set_default fills the cache, and a savepoint rollback leaves it there."""
	frappe.db.rollback(save_point=save_point)
	frappe.defaults.clear_defaults_cache()
