import json
import unittest

import frappe

from atelier import api, materials, simple  # noqa: F401  (api first: it imports materials)


class TestSupplierMaterials(unittest.TestCase):
	"""Materials bought from the supplier's page enter the stock: an order enters nothing, receiving it does (in part)."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("sm_t")
		self.sup = simple.save_supplier(json.dumps({"supplier_name": "SM Supplier ZZ"}))
		self.code = materials.add_material("SM Vinyle ZZ", "م²", family="roll", packs=json.dumps({"width": 1, "length": 50, "pack": "لفّة", "pack_qty": 50}))

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback(save_point="sm_t")
		frappe.local.message_log = []

	def stock(self):
		return frappe.db.sql("select ifnull(sum(actual_qty), 0) from tabBin where item_code=%s", self.code)[0][0]

	def test_quantity_cannot_be_used_as_a_material_unit(self):
		for unit in ("1", "١", "1.5"):
			with self.subTest(unit=unit), self.assertRaises(frappe.ValidationError):
				materials.add_material("SM Invalid Unit ZZ", unit, family="count")
		with self.assertRaises(frappe.ValidationError):
			materials.update_material(self.code, "SM Vinyle ZZ", family="count", uom="١")
		self.assertEqual(frappe.db.get_value("Item", self.code, "stock_uom"), "م²")

	def test_order_then_receive_part(self):
		po = materials.create_material_po(self.sup, json.dumps([{"item_code": self.code, "qty": 3, "rate": 4500, "uom": "لفّة"}]))
		self.assertEqual(self.stock(), 0)
		o = next(x for x in simple.supplier2(self.sup)["orders"] if x.name == po)
		self.assertTrue(o.stock)
		line = o.lines[0]
		self.assertEqual(line["left"], 3)
		r = materials.purchase_bill(self.sup, json.dumps([{"item_code": self.code, "qty": 2, "rate": 4500, "uom": "لفّة", "po_detail": line["po_detail"]}]),
			paid="5000", mode="Cash", posting_date="2000-01-01", purchase_order=po)
		self.assertEqual(self.stock(), 100)
		self.assertAlmostEqual(r["owed"], 4000)
		o = next(x for x in simple.supplier2(self.sup)["orders"] if x.name == po)
		self.assertEqual(o.lines[0]["left"], 1)
		self.assertEqual(simple.supplier2(self.sup)["last_kind"], "mat")
		m = materials.supplier_materials(self.sup)[0]
		self.assertEqual((m["item_code"], m["last"]["rate"], m["last"]["uom"]), (self.code, 4500, "لفّة"))

	def test_service_invoice_pays_now_and_keeps_its_type(self):
		accounts = api.expense_options()["accounts"]
		acc = accounts[-1].name if accounts else None
		inv = simple.create_supplier_invoice(self.sup, "Pose ZZ", 1000, account=acc, paid=400, mode="Cash")
		self.assertEqual(frappe.db.get_value("Purchase Invoice", inv, "outstanding_amount"), 600)
		self.assertEqual(self.stock(), 0)
		d = simple.supplier2(self.sup)
		self.assertEqual(d["last_kind"], "svc")
		if acc:
			self.assertEqual(d["last_account"], acc)
			self.assertEqual(simple.supplier_buys(self.sup)[0]["account"], acc)

	def test_cancel_supplier_invoice(self):
		from atelier import returns

		r = materials.purchase_bill(self.sup, json.dumps([{"item_code": self.code, "qty": 1, "rate": 4500, "uom": "لفّة"}]), paid="1000", mode="Cash")
		self.assertEqual(self.stock(), 50)
		with self.assertRaises(frappe.ValidationError):  # a payment is still on it
			returns.cancel_supplier_invoice(r["invoice"], "خطأ")
		frappe.get_doc("Payment Entry", r["payment"]).cancel()
		with self.assertRaises(frappe.ValidationError):  # a reason is required
			returns.cancel_supplier_invoice(r["invoice"], " ")
		returns.cancel_supplier_invoice(r["invoice"], "خطأ في التسجيل")
		self.assertEqual(frappe.db.get_value("Purchase Invoice", r["invoice"], "docstatus"), 2)
		self.assertEqual(self.stock(), 0)
