import json
import unittest
from unittest.mock import patch

import frappe

from atelier import api, materials, returns, simple


class TestSupplierMaterials(unittest.TestCase):
	"""Materials bought from the supplier's page enter the stock: an order enters nothing, receiving it does (in part)."""

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("sm_t")
		# Fund payments inside the savepoint without relying on other tests.
		from atelier.tests.test_finance_paths import _order
		_order(11000, advance=11000)
		self.sup = simple.save_supplier(json.dumps({"supplier_name": "SM Supplier ZZ"}))
		self.code = materials.add_material("SM Vinyle ZZ", "م²", family="roll", packs=json.dumps({"width": 1, "length": 50, "pack": "لفّة", "pack_qty": 50}))

	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.db.rollback(save_point="sm_t")
		frappe.local.message_log = []

	def stock(self):
		return frappe.db.sql("select ifnull(sum(actual_qty), 0) from tabBin where item_code=%s", self.code)[0][0]

	def test_precision_blocks_loss_before_posting(self):
		default = frappe.db.get_default
		def two_places(key, *args, **kwargs):
			return "2" if key == "float_precision" else default(key, *args, **kwargs)

		line = {"item_code": self.code, "qty": 2.173, "rate": 100}
		with patch.object(frappe.db, "get_default", side_effect=two_places):
			with self.assertRaises(frappe.ValidationError):
				materials.stock_count(self.code, 2.173, 100)
			with self.assertRaises(frappe.ValidationError):
				materials.purchase_bill(self.sup, [line], paid=0)
			with self.assertRaises(frappe.ValidationError):
				materials.stock_purchase(self.code, 2.173, 100, self.sup)
		self.assertFalse(frappe.db.exists("Purchase Invoice", {"supplier": self.sup}))
		self.assertFalse(frappe.db.exists("Stock Ledger Entry", {"item_code": self.code}))

	def test_manual_issue_cannot_consume_closed_roll(self):
		materials.stock_count(self.code, 51, 100, closed_packs=1)
		for args in ({"qty": 2}, {"printer_test": 1, "test_length_m": 2}):
			with self.assertRaises(frappe.ValidationError):
				materials.stock_issue(self.code, **args)
		self.assertEqual(self.stock(), 51)
		materials.stock_issue(self.code, 1)
		self.assertEqual(materials._cfg_of(self.code)["closed"], 1)
		materials.open_pack(self.code)
		issue = materials.stock_issue(self.code, 1)
		self.assertEqual(self.stock(), 49)
		self.assertEqual(materials._cfg_of(self.code)["closed"], 0)
		frappe.get_doc("Stock Entry", issue).cancel()
		self.assertEqual(self.stock(), 50)

	def test_stock_purchase_requires_every_line_date_tax_and_payment_before_creating_invoice(self):
		line = {"item_code": self.code, "qty": 1, "rate": 4500, "uom": "لفّة"}
		valid = {"supplier": self.sup, "lines": [line], "posting_date": frappe.utils.nowdate(), "tva_rate": 0, "paid": 0}
		for changes in ({"supplier": ""}, {"posting_date": ""}, {"tva_rate": None}, {"paid": ""},
			{"paid": 500, "mode": ""}, {"lines": []}, {"lines": [line, {}]},
			{"lines": [line, {**line, "qty": ""}]}, {"lines": [line, {**line, "rate": ""}]}):
			with self.subTest(changes=changes), self.assertRaises(frappe.ValidationError):
				api.purchase_bill(**{**valid, **changes})
		self.assertEqual(frappe.db.count("Purchase Invoice", {"supplier": self.sup}), 0)
		self.assertEqual(self.stock(), 0)

		result = api.purchase_bill(**valid, bill_no="")
		self.assertFalse(frappe.db.get_value("Purchase Invoice", result["invoice"], "bill_no"))
		self.assertEqual((result["owed"], result["paid"], self.stock()), (4500, 0, 50))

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
		self.assertEqual(materials._cfg_of(self.code)["closed"], 0)

	def test_correct_and_cancel_service_order(self):
		name = simple.create_purchase_order(self.sup, "Pose ZZ", 1000)
		form = returns.supplier_purchase_for_edit("po", name)
		self.assertEqual((form["mode"], form["description"], form["amount"]), ("svc", "Pose ZZ", 1000))
		new = returns.correct_supplier_purchase("po", name, form["modified"], {"description": "Pose corrigée", "amount": 1200}, "تصحيح")
		order = frappe.get_doc("Purchase Order", new)
		self.assertEqual((order.amended_from, order.grand_total, order.items[0].description), (name, 1200, "Pose corrigée"))
		self.assertEqual(frappe.db.get_value("Purchase Order", name, "docstatus"), 2)
		returns.cancel_supplier_order(new, "أُلغي الطلب")
		self.assertEqual(frappe.db.get_value("Purchase Order", new, "docstatus"), 2)

	def test_correct_stock_invoice_keeps_receipt_link_and_pack_count(self):
		line = {"item_code": self.code, "qty": 3, "rate": 4500, "uom": "لفّة"}
		po = materials.create_material_po(self.sup, [line])
		detail = frappe.get_doc("Purchase Order", po).items[0].name
		line.update(qty=2, po_detail=detail)
		inv = materials.purchase_bill(self.sup, [line], paid=0, purchase_order=po)["invoice"]
		with self.assertRaises(frappe.ValidationError):
			returns.cancel_supplier_order(po, "طلب مرتبط بفاتورة")
		form = returns.supplier_purchase_for_edit("inv", inv)
		self.assertEqual((form["receive"], form["lines"][0]["left"]), (po, 3))
		line["qty"] = 1
		new = returns.correct_supplier_purchase("inv", inv, form["modified"], {"lines": [line], "bill_no": "SM-11", "paid": 0}, "تصحيح الكمية")
		corrected = frappe.get_doc("Purchase Invoice", new)
		self.assertEqual((corrected.amended_from, corrected.items[0].po_detail, corrected.bill_no), (inv, detail, "SM-11"))
		self.assertEqual(frappe.db.get_value("Purchase Invoice", inv, "docstatus"), 2)
		self.assertEqual(self.stock(), 50)
		self.assertEqual(materials._cfg_of(self.code)["closed"], 1)
		self.assertEqual(frappe.db.get_value("Purchase Order Item", detail, "received_qty"), 1)

	def test_correct_service_invoice_linked_to_order(self):
		po = simple.create_purchase_order(self.sup, "Pose ZZ", 1000)
		inv = simple.create_supplier_invoice(self.sup, "Pose ZZ", 1000, purchase_order=po, paid=0)
		form = returns.supplier_purchase_for_edit("inv", inv)
		self.assertEqual(form["purchase_order"], po)
		new = returns.correct_supplier_purchase("inv", inv, form["modified"], {"amount": 1000, "bill_no": "SM-12", "paid": 0}, "تصحيح السعر")
		corrected = frappe.get_doc("Purchase Invoice", new)
		self.assertEqual((corrected.amended_from, corrected.grand_total, corrected.items[0].purchase_order), (inv, 1000, po))

	def test_supplier_payment_rejects_a_stale_invoice_balance(self):
		from erpnext.accounts.utils import get_balance_on

		cash = api._cash_account("Cash", api._company())
		balance = get_balance_on(cash)
		line = {"item_code": self.code, "qty": 1, "rate": 4500, "uom": "لفّة"}
		invoice = materials.purchase_bill(self.sup, [line], paid=0)["invoice"]
		simple.pay_supplier(invoice, "Cash", 1000, expected_outstanding=4500)
		with self.assertRaises(frappe.ValidationError):
			simple.pay_supplier(invoice, "Cash", 1000, expected_outstanding=4500)
		self.assertEqual(frappe.db.get_value("Purchase Invoice", invoice, "outstanding_amount"), 3500)
		self.assertEqual(get_balance_on(cash), balance - 1000)
		self.assertEqual(frappe.db.count("Payment Entry Reference", {
			"reference_doctype": "Purchase Invoice", "reference_name": invoice, "docstatus": 1,
		}), 1)

		simple.pay_supplier(invoice, "Cash", 3500, expected_outstanding=3500)
		with self.assertRaises(frappe.ValidationError):
			simple.pay_supplier(invoice, "Cash")
		self.assertEqual(frappe.db.get_value("Purchase Invoice", invoice, "outstanding_amount"), 0)
		self.assertEqual(get_balance_on(cash), balance - 4500)
		self.assertEqual(self.stock(), 50)

	def test_supplier_payment_cannot_post_unallocated_when_invoice_is_on_hold(self):
		from erpnext.accounts.utils import get_balance_on

		cash = api._cash_account("Cash", api._company())
		balance = get_balance_on(cash)
		line = {"item_code": self.code, "qty": 1, "rate": 4500, "uom": "لفّة"}
		invoice = materials.purchase_bill(self.sup, [line], paid=0)["invoice"]
		frappe.db.set_value("Purchase Invoice", invoice, "on_hold", 1)
		with self.assertRaisesRegex(frappe.ValidationError, "تعذّر تخصيص كامل الدفعة"):
			simple.pay_supplier(invoice, "Cash", 1000, expected_outstanding=4500)
		self.assertEqual(frappe.db.get_value("Purchase Invoice", invoice, "outstanding_amount"), 4500)
		self.assertEqual(get_balance_on(cash), balance)

	def test_reverse_purchase_and_its_mistaken_zero_count_together(self):
		from erpnext.accounts.utils import get_balance_on

		item = materials.add_material("SM Unit ZZ", "قطعة", family="count")
		line = {"item_code": item, "qty": 1, "rate": 10500, "uom": "قطعة"}
		warehouse = materials.store_for(api._company())
		cash = api._cash_account("Cash", api._company())
		balance = get_balance_on(cash)
		bill = materials.purchase_bill(self.sup, [line], paid=10500, mode="Cash")
		invoice = bill["invoice"]
		count = materials.stock_count(item, 0)
		review = api.correction_preview("purchase", invoice)
		self.assertEqual(review["can"]["zero_count"], count)
		self.assertIsNone(review["token"])
		with self.assertRaises(frappe.ValidationError):
			api.reverse_mistaken_record("purchase", invoice, None, "جرد بالخطأ")

		options = {"zero_count": count}
		review = api.correction_preview("purchase", invoice, options)
		self.assertIn((0, 0), [(r["before"], r["after"]) for r in review["rows"] if r.get("unit") == "قطعة"])
		with patch.object(returns, "_cancel_supplier_purchase", side_effect=frappe.ValidationError("فشل إلغاء الفاتورة")):
			with self.assertRaises(frappe.ValidationError):
				api.reverse_mistaken_record("purchase", invoice, review["token"], "جرد بالخطأ", options)
		self.assertEqual(frappe.db.get_value("Stock Reconciliation", count, "docstatus"), 1)
		self.assertEqual(frappe.db.get_value("Payment Entry", bill["payment"], "docstatus"), 1)
		self.assertEqual(materials._on_hand(item, warehouse), 0)

		review = api.correction_preview("purchase", invoice, options)
		out = api.reverse_mistaken_record("purchase", invoice, review["token"], "جرد بالخطأ", options)
		self.assertEqual(out["cancelled"], [bill["payment"], count, invoice])
		self.assertEqual(frappe.db.get_value("Stock Reconciliation", count, "docstatus"), 2)
		self.assertEqual(frappe.db.get_value("Purchase Invoice", invoice, "docstatus"), 2)
		self.assertEqual(materials._on_hand(item, warehouse), 0)
		self.assertEqual(get_balance_on(cash), balance)

	def test_zero_count_cannot_be_reversed_with_an_earlier_purchase_after_new_stock(self):
		item = materials.add_material("SM Another Unit ZZ", "قطعة", family="count")
		line = {"item_code": item, "qty": 1, "rate": 1200, "uom": "قطعة"}
		invoice = materials.purchase_bill(self.sup, [line], paid=0)["invoice"]
		count = materials.stock_count(item, 0)
		options = {"zero_count": count}
		review = api.correction_preview("purchase", invoice, options)
		materials.purchase_bill(self.sup, [line], paid=0)
		with self.assertRaises(frappe.ValidationError):
			api.reverse_mistaken_record("purchase", invoice, review["token"], "جرد بالخطأ", options)
		self.assertEqual(frappe.db.get_value("Stock Reconciliation", count, "docstatus"), 1)
		self.assertEqual(frappe.db.get_value("Purchase Invoice", invoice, "docstatus"), 1)

	def test_pack_count_requires_a_quantity_and_can_be_reversed_with_its_only_purchase(self):
		line = {"item_code": self.code, "qty": 1, "rate": 10500, "uom": "لفّة"}
		invoice = materials.purchase_bill(self.sup, [line], paid=0)["invoice"]
		for qty, closed in [("", 0), ("invalid", 0), (0, 1)]:
			with self.subTest(qty=qty, closed=closed), self.assertRaises(frappe.ValidationError):
				materials.stock_count(self.code, qty, closed_packs=closed)
		self.assertEqual(self.stock(), 50)
		self.assertEqual(materials._cfg_of(self.code)["closed"], 1)

		count = materials.stock_count(self.code, 0, closed_packs=0)
		self.assertEqual(materials._cfg_of(self.code)["closed"], 0)
		self.assertEqual(simple.supplier2(self.sup)["owe"], 10500)
		options = {"zero_count": count}
		review = api.correction_preview("purchase", invoice, options)
		self.assertEqual(api.reverse_mistaken_record("purchase", invoice, review["token"], "جرد بالخطأ", options)["cancelled"], [count, invoice])
		self.assertEqual(self.stock(), 0)
		self.assertEqual(materials._cfg_of(self.code)["closed"], 0)
		self.assertEqual(simple.supplier2(self.sup)["owe"], 0)

	def test_reverse_paid_purchase_as_one_operation(self):
		from erpnext.accounts.utils import get_balance_on

		cash = api._cash_account("Cash", api._company())
		balance = get_balance_on(cash)
		line = {"item_code": self.code, "qty": 1, "rate": 1200, "uom": "لفّة"}
		po = materials.create_material_po(self.sup, [line])
		line["po_detail"] = frappe.get_doc("Purchase Order", po).items[0].name
		bill = materials.purchase_bill(self.sup, [line], bill_no="SM-ROLL", paid=1200, mode="Cash", purchase_order=po)
		payment = next(p for p in simple.supplier2(self.sup)["payments"] if p.name == bill["payment"])
		self.assertEqual(payment.invoices, [{"name": bill["invoice"], "bill_no": "SM-ROLL"}])
		options = {"item": self.code, "purchase_order": True}
		review = api.correction_preview("purchase", bill["invoice"], options)
		self.assertIn((50, 0), [(row["before"], row["after"]) for row in review["rows"]])
		with self.assertRaises(frappe.ValidationError):
			api.reverse_mistaken_record("purchase", bill["invoice"], "obsolete", "تصحيح", options)
		self.assertEqual(frappe.db.get_value("Payment Entry", bill["payment"], "docstatus"), 1)
		with patch.object(returns, "_cancel_supplier_purchase", side_effect=frappe.ValidationError("فشل إلغاء الفاتورة")):
			with self.assertRaises(frappe.ValidationError):
				api.reverse_mistaken_record("purchase", bill["invoice"], review["token"], "تصحيح", options)
		self.assertEqual(frappe.db.get_value("Payment Entry", bill["payment"], "docstatus"), 1)
		self.assertEqual(frappe.db.get_value("Purchase Invoice", bill["invoice"], "docstatus"), 1)
		self.assertEqual(self.stock(), 50)
		review = api.correction_preview("purchase", bill["invoice"], options)

		out = api.reverse_mistaken_record("purchase", bill["invoice"], review["token"], "تصحيح", options)
		self.assertEqual(out["cancelled"], [bill["payment"], bill["invoice"], po])
		self.assertEqual(frappe.db.get_value("Payment Entry", bill["payment"], "docstatus"), 2)
		self.assertEqual(frappe.db.get_value("Purchase Invoice", bill["invoice"], "docstatus"), 2)
		self.assertEqual(frappe.db.get_value("Purchase Order", po, "docstatus"), 2)
		self.assertEqual(frappe.db.get_value("Item", self.code, "disabled"), 1)
		self.assertEqual(self.stock(), 0)
		self.assertEqual(get_balance_on(cash), balance)
