"""Sign-in page helpers, open to guests."""

import frappe


@frappe.whitelist(allow_guest=True)
def mail_ready():
	"""Whether a password-reset email can leave this site at all (an enabled outgoing mailbox). Reveals nothing about users."""
	return bool(frappe.db.exists("Email Account", {"enable_outgoing": 1, "default_outgoing": 1}))
