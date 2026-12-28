"""The artwork and the cutting lines kept with a montage: what may be sent, who may read it, and what survives a copy or a deletion."""
import json
import unittest
from unittest.mock import patch

import frappe

from atelier import montage_files as files
from atelier import montage_saved, studio, studio_production
from atelier.tests import rollback, test_montage_saved

SQUARE = [["M", 0, 0], ["L", 1, 0], ["L", 1, 1], ["Z"]]


def pdf(text="", script=False):
	from io import BytesIO

	from pypdf import PdfWriter
	made, out = PdfWriter(), BytesIO()
	made.add_blank_page(200, 100)
	made.add_metadata({"/Title": "montage files QA " + text})
	if script:
		made.add_js("app.alert(1)")
	made.write(out)
	return out.getvalue()


class TestMontageFiles(unittest.TestCase):
	setUp = test_montage_saved.TestSavedMontage.setUp
	tearDown = test_montage_saved.TestSavedMontage.tearDown
	rows, flat, info = (getattr(test_montage_saved.TestSavedMontage, k) for k in ("rows", "flat", "info"))

	def face(self, text="a", **more):
		sent = files.keep(f"بطاقة {text}.pdf", pdf(text))
		return {"h": sent["h"], "n": "بطاقة", "t": sent["t"], "p": 1, "np": 2, "w": 96, "l": 56, "box": [3, 3, 3, 3], "bl": 3, "fit": "real", **more}

	def state(self, *designs):
		return json.dumps({"s": {"kind": "sheet", "way": "رقمية", "ds": [{"w": 90, "h": 50, "q": 50, **d} for d in designs or ({},)]}})

	def draft(self, *designs):
		return montage_saved.save_montage(self.state(*designs), self.info(), "ملفات")

	def held(self, name):
		return set(frappe.get_all("File", filters={"attached_to_doctype": files.DOCTYPE, "attached_to_name": name}, pluck="content_hash"))

	def read(self, h):
		files.montage_file(h)
		return frappe.response.filecontent

	def test_only_real_print_files_are_kept_and_they_are_private(self):
		for bad in (b"<svg onload=alert(1)>", b"MZ....", b"", b"%PDF-1.4 cut short", pdf(script=True)):
			with self.assertRaises(frappe.ValidationError):
				files.keep("x.pdf", bad)
		sent = files.keep("../../a<b>.exe", pdf())
		row = frappe.get_all("File", filters={"attached_to_doctype": files.DOCTYPE, "content_hash": sent["h"]}, fields=["is_private", "file_url", "file_name"])[0]
		self.assertEqual((sent["t"], row.is_private), ("pdf", 1))
		self.assertTrue(row.file_url.startswith("/private/files/") and ".." not in row.file_url)
		self.assertEqual(self.read(sent["h"]), pdf())
		self.assertEqual(frappe.response.display_content_as, "attachment")

	def test_a_file_is_read_by_who_sent_it_or_can_see_its_montage(self):
		front = self.face("private")
		frappe.set_user("Guest")
		with patch.object(montage_saved.montage, "_company", return_value=self.company), self.assertRaises(frappe.DoesNotExistError):
			files.montage_file(front["h"])
		frappe.set_user("Administrator")
		made = self.draft({"file": front})
		self.assertEqual(self.read(front["h"]), pdf("private"))
		with patch.object(montage_saved, "_seen", return_value=False), self.assertRaises(frappe.DoesNotExistError):
			files.montage_file(front["h"])
		with patch.object(montage_saved.montage, "_company", return_value="Another"), self.assertRaises(frappe.DoesNotExistError):
			files.montage_file(front["h"])
		for bad in (None, 5, "x", "../" + front["h"], "0" * 32):
			with self.assertRaises(frappe.DoesNotExistError):
				files.montage_file(bad)
		self.assertEqual(self.held(made["name"]), {front["h"]})

	def test_each_montage_holds_its_files_through_copy_approval_and_deletion(self):
		front, back = self.face("front"), self.face("back", p=2)
		made = self.draft({"file": front, "back": back}, {"file": front})
		self.assertEqual(self.held(made["name"]), {front["h"], back["h"]})
		copy = montage_saved.copy_montage(made["name"])
		layout = self.flat()
		layout["state"]["stickers"] = [{"width": 90, "height": 50, "quantity": 50, "file": front, "back": back}]
		done = montage_saved.approve_montage(made["name"], json.dumps(layout), made["revision"])
		kept = montage_saved.open_montage(done["name"])["content"]["job"]["state"]["stickers"][0]
		self.assertEqual((kept["file"]["h"], kept["back"]["p"]), (front["h"], 2))
		frappe.delete_doc(montage_saved.DOCTYPE, made["name"], force=1, ignore_permissions=True)
		self.assertEqual(self.held(copy["name"]), {front["h"], back["h"]})
		self.assertEqual(self.read(front["h"]), pdf("front"))

	def test_files_that_no_montage_used_go_away_after_a_few_days(self):
		old, new, used = self.face("old"), self.face("new"), self.face("used")
		self.draft({"file": used})
		frappe.db.sql("update tabFile set creation=date_sub(now(), interval %s day) where content_hash in %s", (files.WAITING + 1, [old["h"], used["h"]]))
		files._sweep()
		self.assertEqual({h for h in (old["h"], new["h"], used["h"]) if files._find(h)}, {new["h"], used["h"]})

	def test_wrong_faces_and_cutting_lines_are_refused_in_a_draft_and_in_an_approval(self):
		front = self.face()
		bad = [{"file": {**front, **k}} for k in ({"h": "../x"}, {"p": 3}, {"p": True}, {"t": "svg"}, {"fit": "x"}, {"box": [1, 2]}, {"box": [1, 2, 3, 1e30]}, {"w": 0}, {"n": "x" * 200}, {"url": "http://x"}, {"e": "red"}, {"e": "12345<"}, {"e": 5}, {"c": 361}, {"c": "x"})]
		bad += [{"cut": c} for c in ("x", {"k": "star"}, {"k": "file"}, {"k": "file", "cut": []}, {"k": "file", "cut": [["L", 0, 0]]}, {"k": "file", "cut": [["M", 0]]}, {"k": "file", "cut": [["M", 0, "1"]]},
			{"k": "file", "cut": [["M", 0, 99]]}, {"k": "round", "r": -1}, {"k": "file", "cut": [["M", 0, 0]] * (files.LINES + 1)}, {"k": "rect", "html": "<b>"})]
		for design in bad:
			with self.subTest(design=str(design)[:80]):
				with self.assertRaises(frappe.ValidationError):
					self.draft(design)
				layout = self.flat()
				layout["state"]["stickers"] = [{"width": 90, "height": 50, "quantity": 50, **design}]
				with self.assertRaises(frappe.ValidationError):
					studio.plan(layout, self.company)
		good = self.draft({"file": {**front, "e": "131111", "c": 215}, "cut": {"k": "file", "n": "علبة", "cut": SQUARE, "fold": [["M", 0.5, 0], ["L", 0.5, 1]]}}, {"cut": {"k": "round", "r": 3}}, {"cut": {"k": "ellipse"}})
		self.assertEqual(montage_saved.open_montage(good["name"])["content"]["s"]["ds"][0]["cut"]["cut"], SQUARE)

	def test_a_card_game_has_many_designs(self):
		"""108 cards, each its own design, on the sheets of one job."""
		cards, per = 108, 2
		layout = self.flat()
		layout["pieces"] = []
		layout["runs"] = 10 * (cards // per)
		layout["designs"] = [[90, 50, 10]] * cards
		layout["forms"] = [{"runs": 10, "pieces": [[i + j, 5, 5 + 60 * j, 90, 50, 3, 3, False] for j in range(per)]} for i in range(0, cards, per)]
		plan = studio.plan(layout, self.company)
		self.assertEqual(plan["input"]["designs"][-1], [90, 50, 10])
		self.assertEqual(len(plan["input"]["forms"]), cards // per)
		layout["designs"] = [[90, 50, 10]] * (studio.DESIGNS + 1)
		with self.assertRaises(frappe.ValidationError):
			studio.plan(layout, self.company)

	def test_the_back_that_all_cards_share_needs_one_set_of_plates(self):
		back, other = self.face("back"), self.face("other")
		piece = lambda i, x, turned=False: [i, x, 5, 90, 50, 0, 0, turned]
		raw = {"kind": "sheet", "execution": {"tech": "offset"}, "designs": [[90, 50, 10]] * 3, "forms": [{"runs": 5, "pieces": [piece(0, 5), piece(1, 95)]}, {"runs": 5, "pieces": [piece(2, 5)]}],
			"state": {"method": "recto-verso", "stickers": [{"back": back}] * 3}}
		self.assertEqual(studio_production.job_sets(raw), 3)
		for change in ({"state": {"method": "recto-verso", "stickers": [{"back": back}, {"back": back}, {"back": other}]}}, {"state": {"method": "recto-verso", "stickers": [{}] * 3}},
				{"designs": [[90, 50, 10], [90, 50, 10], [80, 50, 10]]}, {"forms": [raw["forms"][0], {"runs": 5, "pieces": [piece(2, 40)]}]}, {"forms": [raw["forms"][0], {"runs": 5, "pieces": [piece(2, 5, True)]}]}):
			with self.subTest(change=str(change)[:80]):
				self.assertEqual(studio_production.job_sets({**raw, **change}), 4)
		self.assertEqual(studio_production.job_sets({**raw, "state": {**raw["state"], "method": "recto"}}), 2)
