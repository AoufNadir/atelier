"""Saved montages: drafts, approvals and their versions, and the order or offer line that uses each."""
import copy
import json
import unittest
from unittest.mock import patch

import frappe

from atelier import api, materials, montage, montage_saved, offers, simple, studio_production
from atelier.tests import rollback


class TestSavedMontage(unittest.TestCase):
	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("montage_saved")
		self.company = api._company()
		self.customer = api.save_customer({"customer_name": "Saved montage QA", "mobile_no": "0555123477", "customer_type": "Individual"})
		self.paper = materials.add_material("Saved SRA3", "ورقة", family="count", packs={"size": "SRA3"})
		materials.stock_count(self.paper, 500, 10)
		self.start = {r["name"] for r in self.rows()}

	def tearDown(self):
		frappe.set_user("Administrator")
		rollback("montage_saved")
		frappe.local.message_log = []

	def rows(self, **more):
		return montage_saved.saved_montages(limit=500, **more)["rows"]

	def new(self, **more):
		return [r for r in self.rows(**more) if r["name"] not in self.start]

	def flat(self, runs=25):
		return {"studio": 1, "kind": "digital", "item_code": self.paper, "sheet_width": 320, "sheet_height": 450,
			"runs": runs, "designs": [[90, 50, 2 * runs]], "state": {"raqmi": {"way": "رقمية"}},
			"pieces": [[0, 5, 5, 90, 50, 3, 3, False], [0, 5, 65, 90, 50, 3, 3, False]]}

	def state(self, **more):
		return json.dumps({"s": {"kind": "sheet", "way": "رقمية", "ds": [{"w": 90, "h": 50, "q": 50}], **more}})

	def info(self, **more):
		return json.dumps({"kind": "sheet", "way": "رقمية", "item": "SRA3", "width": 320, "height": 450, "waste": 41.5,
			"pieces": [[0, 5 + 95 * i, 5, 90, 50] for i in range(3)], **more})

	def draft(self, title="بطاقات", **more):
		return montage_saved.save_montage(self.state(), self.info(**more), title)

	def approved(self, layout=None):
		made = self.draft()
		return montage_saved.approve_montage(made["name"], json.dumps(layout or self.flat()), made["revision"])

	def line(self, layout, text="بطاقات زيارة"):
		qty = layout["designs"][0][2]
		return {"text": text, "qty": qty, "pieces": qty, "unit": "قطعة", "rate": 40, "material": layout["item_code"], "montage": layout}

	def order(self, *lines):
		return simple.quick_order({"customer": self.customer, "lines": list(lines)})["sales_order"]

	def test_a_draft_is_saved_as_it_is_typed_and_two_people_do_not_erase_each_other(self):
		first = self.draft()
		self.assertEqual((first["status"], first["version"], first["revision"]), ("draft", 0, 1))
		row, = self.new()
		self.assertEqual((row["title"], row["waste"], row["linked"], row["used"]), ("بطاقات", 41.5, False, None))
		self.assertEqual(row["info"]["look"]["p"], [[0, 5, 5, 90, 50, 3, 95, 0]])  # equal neighbours are one run
		second = montage_saved.save_montage(self.state(faces=2), self.info(), "بطاقات 2", first["name"], first["revision"])
		self.assertEqual(second["revision"], 2)
		with self.assertRaises(frappe.TimestampMismatchError):
			montage_saved.save_montage(self.state(), self.info(), "قديم", first["name"], first["revision"])
		self.assertEqual(montage_saved.open_montage(first["name"])["content"]["s"]["faces"], 2)
		self.assertEqual(len(self.new()), 1)

	def test_broken_or_heavy_drafts_are_refused(self):
		for bad in ("{}", '{"s": {"kind": "x", "ds": [{}]}}', '{"s": {"kind": "sheet", "ds": []}}', '{"s": {"kind": "sheet", "ds": [{}], "hand": 5}}',
				json.dumps({"s": {"kind": "sheet", "ds": [{"raw": {"printImage": "data:text/html,x"}}]}})):
			with self.assertRaises(frappe.ValidationError):
				montage_saved.save_montage(bad)
		with patch.object(montage_saved, "LIMIT", 10), self.assertRaises(frappe.ValidationError):
			self.draft()
		# figures from the page are only shown, so whatever comes is reduced to numbers and short text
		made = montage_saved.save_montage(self.state(), json.dumps({"kind": "<b>", "waste": "x", "item": "a" * 900, "width": 1e30, "pieces": [1, [1], None]}))
		row, = self.new()
		self.assertEqual((row["kind"], row["waste"], len(row["info"]["item"]), row["name"]), ("sheet", 0, 140, made["name"]))

	def test_an_approval_is_the_servers_and_a_change_asks_for_a_new_one(self):
		one = self.approved()
		self.assertEqual((one["status"], one["version"], one["dirty"]), ("approved", 1, 0))
		opened = montage_saved.open_montage(one["name"])
		self.assertEqual(opened["content"]["job"], self.flat())
		row, = self.new()
		self.assertEqual((row["info"]["per"], row["info"]["use"], row["info"]["got"], row["info"]["item"]), (2, 25, 50, "Saved SRA3"))
		self.assertAlmostEqual(row["waste"], round(100 - 100 * 2 * 90 * 50 / (320 * 450), 1))
		same = montage_saved.approve_montage(one["name"], json.dumps(self.flat()), one["revision"])
		self.assertEqual(same["version"], 1)  # nothing changed
		dirty = montage_saved.save_montage(self.state(), self.info(), "بطاقات", one["name"], same["revision"])
		self.assertEqual((dirty["status"], dirty["dirty"], dirty["version"]), ("approved", 1, 1))
		self.assertEqual([r["name"] for r in self.new(figure="draft")], [one["name"]])
		with self.assertRaises(frappe.ValidationError):
			montage_saved.mark_montage_printed(one["name"])
		bad = self.flat()
		bad["pieces"][1][1] = 300  # outside the sheet
		with self.assertRaises(frappe.ValidationError):
			montage_saved.approve_montage(one["name"], json.dumps(bad), dirty["revision"])
		two = montage_saved.approve_montage(one["name"], json.dumps(self.flat(30)), dirty["revision"])
		self.assertEqual((two["version"], two["dirty"]), (2, 0))
		self.assertEqual([v["version"] for v in montage_saved.montage_versions(one["name"])["versions"]], [2, 1])

	def test_an_earlier_approval_comes_back_and_only_the_last_ones_are_kept(self):
		row = self.approved()
		row = montage_saved.approve_montage(row["name"], json.dumps(self.flat(30)), row["revision"])
		back = montage_saved.restore_montage_version(row["name"], 1, row["revision"])
		self.assertEqual((back["dirty"], back["version"]), (1, 2))
		self.assertEqual(montage_saved.open_montage(row["name"])["content"]["job"]["runs"], 25)
		now = montage_saved.restore_montage_version(row["name"], 2, back["revision"])
		self.assertEqual(now["dirty"], 0)
		self.assertEqual(montage_saved.open_montage(row["name"])["content"]["job"]["runs"], 30)
		for runs in range(31, 31 + montage_saved.KEEP):
			now = montage_saved.approve_montage(row["name"], json.dumps(self.flat(runs)), now["revision"])
		versions = montage_saved.montage_versions(row["name"])["versions"]
		self.assertEqual((len(versions), versions[0]["version"]), (montage_saved.KEEP, now["version"]))

	def test_a_line_carries_its_montage_from_the_offer_to_the_order(self):
		layout = self.flat()
		made = self.approved()
		layout["state"]["raqmi"]["saved"] = made["name"]
		made = montage_saved.approve_montage(made["name"], json.dumps(layout), made["revision"])
		offer = offers.save_sales_offer({"customer": self.customer, "lines": [self.line(self.flat(10), "ملصق"), self.line(layout)]})
		rows = {r["name"]: r for r in self.new()}
		self.assertEqual(len(rows), 2)
		self.assertEqual((rows[made["name"]]["used"]["type"], rows[made["name"]]["used"]["line"], rows[made["name"]]["linked"]), ("offer", 2, True))
		self.assertEqual(rows[made["name"]]["version"], made["version"])  # the same layout is not approved twice
		self.assertEqual(self.new(figure="approved"), [])  # it waits for the customer first
		order = offers.convert_sales_offer(offer["name"], offer["modified"])
		rows = {r["name"]: r for r in self.new()}
		self.assertEqual((len(rows), {r["used"]["name"] for r in rows.values()}), (2, {order}))
		self.assertEqual(len(self.new(figure="approved")), 2)
		self.assertEqual(rows[made["name"]]["used"]["customer"], "Saved montage QA")
		self.assertEqual(sorted(r["name"] for r in self.new(q="Saved montage")), sorted(rows))

	def test_the_order_is_the_only_place_to_change_a_linked_montage(self):
		order = self.order(self.line(self.flat()))
		row, = self.new()
		self.assertEqual((row["title"], row["status"], row["version"], row["used"]["line"]), ("بطاقات زيارة", "approved", 1, 1))
		with self.assertRaises(frappe.ValidationError):
			montage_saved.save_montage(self.state(), self.info(), "x", row["name"], row["revision"])
		with self.assertRaises(frappe.ValidationError):
			montage_saved.approve_montage(row["name"], json.dumps(self.flat(30)), row["revision"])
		with self.assertRaises(frappe.ValidationError):
			montage_saved.delete_montage(row["name"])
		card = simple.card(order)
		lines = [{**l, "montage": self.flat(30), "qty": 60, "pieces": 60} for l in card["lines"]]
		simple.update_lines(order, json.dumps(lines, default=str), card.get("revision"))
		again, = self.new()
		self.assertEqual((again["name"], again["version"], again["info"]["use"]), (row["name"], 2, 30))
		copied = montage_saved.copy_montage(row["name"])
		self.assertEqual((copied["status"], copied["title"]), ("draft", "بطاقات زيارة (نسخة)"))
		self.assertEqual(montage_saved.open_montage(copied["name"])["content"]["job"]["runs"], 30)

	def test_a_repeat_order_has_its_own_montage_and_a_removed_line_frees_or_drops_it(self):
		made = self.approved()
		layout = self.flat()
		layout["state"]["raqmi"]["saved"] = made["name"]
		first = self.order(self.line(layout), self.line(self.flat(10), "ملصق"))
		self.assertEqual({r["used"]["name"] for r in self.new()}, {first})
		second = simple.copy_card(first)
		by = lambda order: sorted(r["used"]["line"] for r in self.new() if r["used"] and r["used"]["name"] == order)
		self.assertEqual((by(first), by(second)), ([1, 2], [1, 2]))
		self.assertEqual(next(r for r in self.new() if r["name"] == made["name"])["used"]["name"], first)
		simple.delete_card(first)
		rows = self.new()
		self.assertEqual(len(rows), 3)  # made on the page: kept and free again; born with the line: gone with it
		self.assertIsNone(next(r for r in rows if r["name"] == made["name"])["used"])
		montage_saved.delete_montage(made["name"])
		self.assertFalse(frappe.db.exists("Atelier Montage Version", {"montage": made["name"]}))

	def test_printed_and_copied(self):
		row = self.approved()
		self.assertEqual(montage_saved.mark_montage_printed(row["name"])["status"], "printed")
		self.assertEqual(self.new(figure="approved"), [])
		self.assertEqual(montage_saved.mark_montage_printed(row["name"], 0)["status"], "approved")
		self.assertEqual(len(self.new(figure="approved")), 1)

	def test_who_sees_what(self):
		outside = {"kind": "sheet", "ds": [{"w": 90, "h": 50, "q": 50}], "where": "out", "sup": "S", "b": "job", "src": "supplier", "r": 900}
		made = montage_saved.save_montage(json.dumps({"s": outside}), self.info(), "عند مورد")
		order = self.order(self.line(self.flat()))
		linked = next(r for r in self.new() if r["used"])
		with patch.object(montage, "can_view_cost", return_value=False):
			seen = montage_saved.open_montage(made["name"])
			self.assertEqual(seen["content"]["s"]["r"], 0)
			made = montage_saved.save_montage(json.dumps(seen["content"]), self.info(), "عند مورد", made["name"], made["revision"])
		self.assertEqual(montage_saved.open_montage(made["name"])["content"]["s"]["r"], 900)  # saved by someone who cannot see it: kept
		user = frappe.get_doc({"doctype": "User", "email": "montage-designer@example.test", "first_name": "D", "send_welcome_email": 0,
			"user_type": "System User", "roles": [{"role": "Desk User"}]}).insert(ignore_permissions=True).name
		frappe.db.set_default("atelier_role", "designer", parent=user)
		self.assertTrue(simple.is_worker(user))
		frappe.set_user(user)
		self.assertEqual([r["name"] for r in self.new()], [made["name"]])  # not the order of someone else
		with self.assertRaises(frappe.DoesNotExistError):
			montage_saved.open_montage(linked["name"])
		with self.assertRaises(frappe.PermissionError):
			montage_saved.delete_montage(made["name"])
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			montage_saved.saved_montages()
		self.assertTrue(order)

	def test_a_machine_in_use_is_stopped_not_deleted_and_a_method_keeps_its_montages(self):
		press = studio_production.save_studio_press("Saved press", "digital", 330, 488)[-1]["id"]
		self.draft(press=press, way="Saved way")
		with self.assertRaises(frappe.ValidationError):
			studio_production.manage_studio_option("remove", press_id=press)
		self.assertTrue(studio_production.manage_studio_option("archive", press_id=press))
		montage_saved.way_renamed("Saved way", "Saved way 2")
		self.assertEqual(self.new()[0]["way"], "Saved way 2")

	def test_orders_are_saved_whatever_happens_here_and_the_first_list_is_built_once(self):
		with patch.object(montage_saved, "ready", return_value=False):
			order = self.order(self.line(self.flat()))
			self.assertTrue(montage_saved.saved_montages()["missing"])
		self.assertEqual(self.new(), [])
		with patch.object(montage_saved, "_plan_info", side_effect=KeyError("x")):
			simple.quick_order({"customer": self.customer, "lines": [self.line(self.flat())]})
		self.assertEqual(self.new(), [])
		from atelier.patches import saved_montages
		saved_montages.execute()
		found = self.new()
		self.assertIn(order, [r["used"]["name"] for r in found])
		saved_montages.execute()
		self.assertEqual(copy.copy(self.new()), found)

	def test_figures_of_rolls_and_booklets(self):
		roll = {"kind": "roll", "input": {"sheet_width": 1000, "sheet_height": 5000, "designs": [[100, 100, 8]], "block_count": 0,
			"pieces": [[0, 100 * (i % 4), 120 * (i // 4), 100, 100] for i in range(8)]}, "width_mm": 100, "height_mm": 100, "length_mm": 5000, "stock": [], "item_name": "R"}
		info = montage_saved._plan_info(roll)
		self.assertEqual((info["per"], info["use"], info["length"], info["waste"], info["look"]["h"], info["look"]["cut"]), (8, 5, 5000, 98.4, 2400, 1))
		self.assertEqual(info["look"]["p"], [[0, 0, 0, 100, 100, 4, 100, 0], [0, 0, 120, 100, 100, 4, 100, 0]])
		book = {"kind": "booklet", "input": {"sheet_width": 320, "sheet_height": 450, "cover_code": "C", "book": {"pageCount": 18, "copies": 10, "bleedMm": 3}},
			"width_mm": 148, "height_mm": 210, "item_name": "P"}
		info = montage_saved._plan_info(book)
		self.assertEqual((info["pages"], info["blank"], info["use"], info["cov"], info["area"]), (20, 2, 40, 10, 7.2))
		self.assertEqual(info["look"]["p"], [[0, 12, 120, 148, 210, 2, 148, 0]])
