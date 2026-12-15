"""Company-specific credentials. Never return the secret from a whitelisted method."""
import json
import re

import frappe
from frappe import _


def _scope():
	from atelier import api
	from atelier.simple import _cost_manager

	_cost_manager()
	company = api._company()
	if not company:
		frappe.throw(_("حدّد الشركة"))
	return company


def credentials():
	from frappe.utils.password import get_decrypted_password

	value = get_decrypted_password("Company", _scope(), "atelier_openai", raise_exception=False)
	if value:
		return json.loads(value)
	return {"key": frappe.conf.get("atelier_openai_key"), "model": frappe.conf.get("atelier_openai_model")}


@frappe.whitelist()
def ai_status():
	c = credentials()
	return {"configured": bool(c.get("key") and c.get("model")), "model": c.get("model") or "gpt-4.1-mini"}


@frappe.whitelist(methods=["POST"])
def save_ai_settings(password="", model="", disable=0):
	from frappe.utils.password import set_encrypted_password

	company = _scope()
	if str(disable) == "1":
		config = {"key": "", "model": ""}
	else:
		if not isinstance(model, str) or not re.fullmatch(r"[a-zA-Z0-9][\w.-]{0,90}", model) or model.startswith("sk-"):
			frappe.throw(_("راجع اسم النموذج"))
		key = password.strip() if isinstance(password, str) else ""
		key = key or credentials().get("key")
		if not key or not re.fullmatch(r"sk-[a-zA-Z0-9_-]{16,500}", key):
			frappe.throw(_("راجع صيغة مفتاح OpenAI"))
		config = {"key": key, "model": model}
	set_encrypted_password("Company", company, json.dumps(config), "atelier_openai")
	return {"configured": bool(config["key"]), "model": config["model"] or "gpt-4.1-mini"}
