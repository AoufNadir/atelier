import frappe
from atelier.partnership import portal

no_cache = 1

def get_context(context):
	if frappe.session.user=="Guest":
		frappe.local.flags.redirect_location="/login?redirect-to=/partner"
		raise frappe.Redirect
	context.data=portal()
	context.summary=frappe.as_json(context.data)
	context.today=frappe.utils.nowdate()
	frappe.local.response.setdefault("headers", {})["Cache-Control"]="private, no-store"
