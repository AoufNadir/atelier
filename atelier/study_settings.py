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


@frappe.whitelist(methods=["POST"])
def test_ai_connection():
	"""Check the saved model against the same structured schema using synthetic input."""
	from atelier.conversation import interpret, FIELDS

	config = credentials()
	if not config.get("key") or not config.get("model"):
		return dict(ok=False,message="احفظ المفتاح واسم النموذج أولاً.")
	try:
		plan = interpret("N0 stickers", config)
		if set(plan)==set(FIELDS) and plan["quantity"]=="N0" and plan["job"]=="sticker":
			return dict(ok=True,model=config["model"])
	except Exception as exc:
		code = getattr(getattr(exc,"response",None),"status_code",None)
		msg = {401:"راجع المفتاح المحفوظ.",403:"تحقق من صلاحيات المشروع والنموذج.",
			404:"راجع اسم النموذج وإتاحته لحسابك.",429:"راجع الرصيد وحدود الاستخدام ثم أعد المحاولة.",
			400:"تحقق من دعم النموذج للاستجابات المنظّمة."}
		return dict(ok=False,message=msg.get(code,"تعذّر الاتصال. تحقق من الشبكة ثم أعد المحاولة."))
	return dict(ok=False,message="وصل رد غير متوقع. راجع النموذج المحفوظ.")


@frappe.whitelist(methods=["POST"])
def ai_models():
	import requests

	config = credentials()
	if not config.get("key"):
		return []
	try:
		response = requests.get("https://api.openai.com/v1/models", timeout=12, allow_redirects=False,
			headers={"Authorization": "Bearer " + config["key"]})
		response.raise_for_status()
		return sorted({row["id"] for row in response.json()["data"]
			if re.fullmatch(r"gpt-\d+(?:\.\d+)?o?(?:-(?:mini|nano|astra|sol|pro))?", row["id"])}, reverse=True)
	except (requests.RequestException, ValueError, KeyError, TypeError):
		return []
