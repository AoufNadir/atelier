"""Production folders on a throw-away drive: what is made, what moves, and that nothing stops an order or is lost."""
import json
import os
import re
import shutil
import tempfile
import unittest
from contextlib import contextmanager
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import frappe
from frappe.defaults import _clear_cache
from pypdf import PdfWriter

from atelier import api, folders, simple
from atelier import production_folders as tp

ORDER = ("01_RECU", "02_CREATION/Links", "03_BAT", "04_IMPRESSION", "05_LIVRAISON", "99_ANCIENNES_VERSIONS")
CLIENT = ("01_LOGOS", "02_CHARTE_GRAPHIQUE", "03_POLICES", "04_PHOTOS", "05_MODELES_VALIDES", "06_DOCUMENTS")


def drive(base):
	"""A workshop drive as the user prepared it: the two models, and an older order that must never change."""
	for kind, parts in (("COMMANDE", ORDER), ("CLIENT", CLIENT)):
		for p in parts:
			(base / tp.MODELS / kind / p).mkdir(parents=True)
	(base / tp.MODELS / "COMMANDE" / tp.SHEET).write_text("Commande: ____", encoding="utf-8")
	(base / tp.MODELS / "COMMANDE/02_CREATION/gabarit.ai").write_bytes(b"model")
	old = base / "01_COMMANDES/2025/Ancien client/Flyer"
	old.mkdir(parents=True)
	(old / "flyer.pdf").write_bytes(b"old")
	(base / "02_CLIENTS").mkdir()


def pdf(mark):
	out, writer = BytesIO(), PdfWriter()
	writer.add_blank_page(width=100, height=100)
	writer.add_metadata({"/Title": str(mark)})
	writer.write(out)
	return out.getvalue()


def snapshot(base):
	return {str(p.relative_to(base)): (p.stat().st_mtime_ns, p.read_bytes() if p.is_file() else None) for p in base.rglob("*")}


class TestProductionFolders(unittest.TestCase):
	@classmethod
	def setUpClass(cls):
		tp.setup()  # tables are made outside any savepoint
		frappe.db.commit()

	def setUp(self):
		frappe.set_user("Administrator")
		frappe.db.savepoint("production")
		self.base = Path(tempfile.mkdtemp(prefix="touche ")) / "Touche Print 2027"
		drive(self.base)
		self.addCleanup(self.rollback)
		self.conf = patch.dict(frappe.local.conf, {"atelier_production_root": str(self.base)})
		self.conf.start()
		self.options()
		self.uploads = []
		self.a = self.client("Chahia")

	def rollback(self):
		frappe.set_user("Administrator")
		self.conf.stop()
		for path in self.uploads:
			Path(path).unlink(missing_ok=True)
		frappe.db.rollback(save_point="production")
		frappe.flags.pop("atelier_tp_waiting", None)
		_clear_cache("__default")
		shutil.rmtree(self.base.parent)

	def options(self, **more):
		frappe.db.set_default(tp.KEY, json.dumps({**dict.fromkeys(tp.OPTIONS, 1), **more}))

	def client(self, name):
		return api._save_customer({"customer_name": name, "mobile_no": "05509%05d" % (abs(hash(name)) % 99999), "relation": "final"})

	def order(self, customer=None, title="Flyer A5", run=True, **more):
		name = simple.quick_order({"customer": customer or self.a, "subject": title,
			"lines": [{"text": "Flyer", "unit": "نسخة", "qty": 500, "rate": 10, "size": "A5"}], **more})["sales_order"]
		if run:
			tp.process(name)
		return name

	def upload(self, order, name, content=None, kind=None):
		content = content or frappe.generate_hash().encode()  # equal contents share one stored file
		f = frappe.get_doc({"doctype": "File", "file_name": name, "content": pdf(content) if name.endswith("pdf") else content, "is_private": 1,
			"attached_to_doctype": "Sales Order", "attached_to_name": order}).insert()
		self.uploads.append(os.path.abspath(f.get_full_path()))
		if kind:
			simple.set_file_kind(f.name, kind)
		tp.process(order)
		return f

	def job(self, order):
		return frappe.db.sql("select * from tp_jobs where id=%s", order, as_dict=True)[0]

	def path(self, order):
		return self.base / self.job(order).path

	def names(self, order, folder):
		"""Names as uploaded: Frappe adds six letters to one that an earlier run left on disk."""
		return sorted(re.sub(r"(?<=\w)[0-9a-f]{6}(?=\.\w+$)", "", p.name.split("_", 1)[1]) for p in (self.path(order) / folder).iterdir() if p.is_file() and p.suffix != ".ai")

	def final(self, order, f):
		simple.update_card(order, json.dumps({"final": f.file_url if f else ""}))
		tp.process(order)

	@contextmanager
	def unplugged(self):
		away = self.base.with_name("away")
		self.base.rename(away)
		try:
			yield
		finally:
			away.rename(self.base)

	# --- creation ---

	def test_new_order_makes_the_whole_tree_once(self):
		before = snapshot(self.base)
		name = self.order()
		year, path = str(frappe.db.get_value("Sales Order", name, "transaction_date"))[:4], self.path(name)
		self.assertEqual(self.job(name).state, "ready", self.job(name).error)
		parts = self.job(name).path.split("/")
		self.assertEqual(parts[:3], ["01_COMMANDES", year, "C"])
		self.assertRegex(parts[3], r"^C\d{4,}_Chahia$")
		self.assertRegex(parts[4], rf"^TP-{year}-.*_Flyer-A5$")
		for p in ORDER:
			self.assertTrue((path / p).is_dir(), p)
		for p in CLIENT:
			self.assertTrue((self.base / "02_CLIENTS" / parts[3] / p).is_dir(), p)
		self.assertEqual((path / "02_CREATION/gabarit.ai").read_bytes(), b"model")
		sheet = (path / tp.SHEET).read_text(encoding="utf-8-sig")
		for word in (name, "Chahia", "Flyer A5", "500", "A5"):
			self.assertIn(word, sheet)
		after = snapshot(self.base)
		self.assertEqual({k: after[k] for k in before if before[k][1] is not None}, {k: v for k, v in before.items() if v[1] is not None})
		tp.queue(name)
		tp.process(name)
		again = snapshot(self.base)
		self.assertEqual(sorted(again), sorted(after))

	def test_one_client_keeps_one_folder_and_equal_titles_stay_apart(self):
		one, two = self.order(), self.order()
		self.assertNotEqual(self.job(one).path, self.job(two).path)
		self.assertEqual(self.path(one).parent, self.path(two).parent)
		self.assertEqual(len(list((self.base / "02_CLIENTS").iterdir())), 1)

	def test_names_arabic_french_long_and_forbidden(self):
		arabic = self.order(self.client("مؤسسة الأفق الجديد للطباعة والنشر والتوزيع والإشهار الدولية"), 'لافتة: "واجهة" المحل <كبيرة> ' + "طويلة جدا " * 12)
		french = self.order(self.client("Éditions L'Été & Fils / Alger"), "Étiquette café|thé? N°3*")
		for name in (arabic, french):
			self.assertEqual(self.job(name).state, "ready", self.job(name).error)
			self.assertNotRegex(self.job(name).path, r'[<>:"\\|?*]')
			self.assertLess(len(tp.windows() + self.job(name).path), 190)
		self.assertIn("/00_AUTRES/", self.job(arabic).path)
		self.assertIn("/E/", self.job(french).path)
		self.assertIn("Étiquette-café-thé-N°3", self.job(french).path)
		for bad, good in (("con", "_con"), ("nom. ", "nom"), ("...", "Sans-nom"), ("a\u202eb", "ab")):
			self.assertEqual(tp.safe(bad), good)

	def test_a_title_written_just_after_saving_names_the_folder(self):
		name = self.order(run=False)
		doc = frappe.get_doc("Sales Order", name)
		frappe.db.sql("update tp_jobs set path=%s where id=%s", (self.job(name).path.rsplit("_", 1)[0] + "_" + tp.safe(name), name))
		tp.process(doc.name)
		self.assertTrue(self.job(name).path.endswith("_Flyer-A5"))

	def test_cash_and_inside_work(self):
		cash = self.order(simple._cash_customer())
		self.assertIn("/00_PASSAGE/", self.job(cash).path)
		self.assertEqual(list((self.base / "02_CLIENTS").iterdir()), [])
		self.assertIsNone(tp.info(cash)["client"])
		self.assertIn("/00_INTERNE/", self.job(self.order(self.client("أعمال داخلية"))).path)

	def test_year_of_the_order_and_letters_off(self):
		name = self.order()
		doc = frappe.get_doc("Sales Order", name)
		doc.transaction_date = "2025-12-31"
		self.assertIn("01_COMMANDES/2025/", tp.relative(doc, {}))
		self.assertNotIn("/C/", tp.relative(doc, {}))

	# --- attachments and approval ---

	def test_attachments_go_by_their_kind_and_follow_it(self):
		name = self.order()
		f = self.upload(name, "texte client.txt")
		self.upload(name, "maquette.psd")
		self.upload(name, "bat v1.pdf", kind="proof")
		self.upload(name, "photo livree.txt", kind="delivery")
		self.assertEqual(self.names(name, "01_RECU"), ["texte-client.txt"])
		self.assertEqual(self.names(name, "02_CREATION"), ["maquette.psd"])
		self.assertEqual(self.names(name, "03_BAT"), ["bat-v1.pdf"])
		self.assertEqual(self.names(name, "05_LIVRAISON"), ["photo-livree.txt"])
		simple.set_file_kind(f.name, "final")  # a class is not an approval
		tp.process(name)
		self.assertEqual(self.names(name, "04_IMPRESSION"), [])
		self.assertEqual(self.names(name, "01_RECU"), [])
		self.assertIn("texte-client.txt", self.names(name, "02_CREATION"))

	def test_approval_replaced_and_withdrawn(self):
		name = self.order()
		one, two = self.upload(name, "v1.pdf", b"one"), self.upload(name, "v2.pdf", b"two")
		self.final(name, one)
		self.assertEqual(self.names(name, "04_IMPRESSION"), ["v1.pdf"])
		self.final(name, two)
		self.assertEqual(self.names(name, "04_IMPRESSION"), ["v2.pdf"])
		self.assertEqual([n.rsplit("_", 1)[1] for n in self.names(name, tp.OLD)], ["v1.pdf"])
		self.final(name, None)
		self.assertEqual(self.names(name, "04_IMPRESSION"), [])
		self.assertEqual(len(self.names(name, tp.OLD)), 2)
		self.assertEqual(self.names(name, "01_RECU"), ["v1.pdf", "v2.pdf"])

	def test_withdrawn_print_leaves_even_when_copying_is_off_or_a_file_is_missing(self):
		name = self.order()
		f, lost = self.upload(name, "v1.pdf"), self.upload(name, "other.pdf")
		self.final(name, f)
		os.unlink(lost.get_full_path())
		shutil.rmtree(self.path(name) / "01_RECU")
		self.final(name, None)
		self.assertEqual(self.names(name, "04_IMPRESSION"), [])
		self.assertEqual(self.job(name).state, "error")
		self.assertIn("«other", self.job(name).error)
		self.final(name, f)
		self.options(attachments=0)
		self.final(name, None)
		self.assertEqual(self.names(name, "04_IMPRESSION"), [])

	def test_a_file_put_by_hand_for_print_is_told_and_kept(self):
		name = self.order()
		(self.path(name) / "04_IMPRESSION/main.pdf").write_bytes(b"hand")
		self.final(name, self.upload(name, "v1.pdf"))
		self.assertEqual(tp.info(name)["extra"], 1)
		self.assertTrue((self.path(name) / "04_IMPRESSION/main.pdf").exists())
		self.assertEqual(self.job(name).state, "ready")

	def test_deleted_approved_attachment_leaves_the_print_folder(self):
		name = self.order()
		f = self.upload(name, "v1.pdf")
		self.final(name, f)
		simple.delete_file(name, f.name)
		tp.process(name)
		self.assertEqual(self.names(name, "04_IMPRESSION"), [])
		self.assertEqual(len(self.names(name, tp.OLD)), 1)

	def test_files_changed_by_hand_are_not_overwritten(self):
		name = self.order()
		f = self.upload(name, "logo.ai")
		copy = next(p for p in (self.path(name) / "02_CREATION").iterdir() if "_logo" in p.name)
		copy.write_bytes(b"designer's work")
		sheet = self.path(name) / tp.SHEET
		simple.update_card(name, json.dumps({"title": "Nouveau titre"}))
		tp.process(name)
		self.assertIn("Nouveau titre", sheet.read_text(encoding="utf-8-sig"))
		sheet.write_text("ملاحظة بخط اليد", encoding="utf-8")
		simple.update_card(name, json.dumps({"title": "Encore"}))
		tp.process(name)
		self.assertEqual(sheet.read_text(encoding="utf-8"), "ملاحظة بخط اليد")
		self.assertEqual(copy.read_bytes(), b"designer's work")
		simple.set_file_kind(f.name, "proof")
		tp.process(name)
		self.assertEqual(next((self.path(name) / "03_BAT").iterdir()).read_bytes(), b"designer's work")

	# --- the order changes ---

	def test_title_change_keeps_the_path_and_customer_change_moves_it(self):
		name = simple.add_card(simple.get_config()["columns"][0]["id"], "Flyer A5")
		name = name if isinstance(name, str) else name["name"]
		simple.update_card(name, json.dumps({"customer": self.a}))
		tp.process(name)
		self.assertIn("/C/", self.job(name).path)
		self.assertFalse(any((self.base / "01_COMMANDES").rglob("00_PASSAGE")))
		f = self.upload(name, "a.pdf")
		first = self.path(name)
		simple.update_card(name, json.dumps({"title": "Autre"}))
		tp.process(name)
		self.assertEqual(self.path(name), first)
		other = self.client("Benali")
		kept = self.order()
		simple.update_card(name, json.dumps({"customer": other}))
		tp.process(name)
		self.assertEqual(self.job(name).state, "ready", self.job(name).error)
		self.assertIn("/B/", self.job(name).path)
		self.assertFalse(first.exists())
		self.assertEqual(self.names(name, "01_RECU"), ["a.pdf"])
		self.assertTrue(self.path(kept).is_dir())
		self.assertTrue((self.base / "02_CLIENTS" / first.parent.name).is_dir())
		self.assertNotEqual(tp.info(name)["client"], tp.info(kept)["client"])
		self.assertTrue(f.name)

	def test_cancel_and_delete_keep_the_folder(self):
		name, gone = self.order(), self.order()
		doc = frappe.get_doc("Sales Order", name)
		if doc.docstatus == 0:
			doc.submit()
		doc.cancel()
		tp.process(name)
		self.assertTrue(self.path(name).is_dir())
		path = self.path(gone)
		tp.removed(frappe.get_doc("Sales Order", gone))
		self.assertTrue(path.is_dir())
		self.assertEqual(tp.info(gone), {})
		tp._register(frappe.get_doc("Sales Order", gone), tp.config())  # the number comes back
		self.assertNotEqual(self.path(gone), path)

	def test_renamed_or_merged_customer_keeps_the_folder(self):
		name = self.order()
		path, b = self.job(name).path, self.client("Benali")
		self.order(b)
		tp._renamed("Customer", self.a, b)
		frappe.db.set_value("Sales Order", name, "customer", b, update_modified=False)
		tp.queue(name)
		tp.process(name)
		self.assertEqual(self.job(name).path, path)

	# --- trouble ---

	def test_absent_drive_never_stops_an_order_and_is_made_up_for(self):
		with self.unplugged():
			name = self.order()
			self.assertEqual((self.job(name).state, tp.info(name)["state"]), ("error", "error"))
			self.assertEqual(tp.info(name)["error"], "القرص غير متصل")
			self.assertFalse(self.base.exists())
			with patch.object(tp, "dispatch") as send:
				tp.retry()
				send.assert_not_called()
		frappe.db.sql("update tp_jobs set touched=now(6) - interval 5 minute where id=%s", name)
		with patch.object(tp, "dispatch", side_effect=tp.process):
			tp.retry()
		self.assertEqual(self.job(name).state, "ready")
		self.assertTrue(self.path(name).is_dir())

	def test_failure_while_registering_does_not_stop_the_order(self):
		with patch.object(tp, "relative", side_effect=RuntimeError("boom")):
			name = self.order(run=False)
		self.assertTrue(frappe.db.exists("Sales Order", name))
		self.assertEqual(tp.info(name), {})

	def test_stopped_half_way_goes_on_without_doubles(self):
		name = self.order(run=False)
		real, calls = tp.write, []

		def stop(dst, *a, **k):
			calls.append(dst)
			if len(calls) == 2:
				raise OSError(5, "I/O")
			return real(dst, *a, **k)
		with patch.object(tp, "write", side_effect=stop):
			tp.process(name)
		self.assertEqual(self.job(name).state, "error")
		tp.process(name)
		self.assertEqual(self.job(name).state, "ready")
		self.assertEqual(len(list(self.path(name).parent.iterdir())), 1)
		self.assertEqual([p for p in self.base.rglob("*.tmp")], [])

	def test_a_strange_folder_or_a_link_is_never_entered(self):
		name = self.order(run=False)
		path = self.path(name)
		path.mkdir(parents=True)
		(path / "mine.txt").write_text("x")
		tp.process(name)
		self.assertNotEqual(self.path(name), path)
		self.assertEqual([p.name for p in path.iterdir()], ["mine.txt"])
		linked, outside = self.order(run=False), self.base.parent / "outside"
		outside.mkdir()
		self.path(linked).symlink_to(outside)
		tp.process(linked)
		self.assertEqual(self.job(linked).state, "error")
		self.assertEqual(list(outside.iterdir()), [])

	def test_change_during_the_job_runs_again(self):
		name = self.order(run=False)
		real = tp.render

		def late(*a):
			out = real(*a)
			frappe.db.sql("update tp_jobs set state='pending', touched=now(6) where id=%s", name)
			return out
		with patch.object(tp, "render", side_effect=late), patch.object(tp, "dispatch") as send:
			tp.process(name)
		send.assert_called_once_with(name)
		self.assertEqual(self.job(name).state, "pending")

	# --- settings, rights, older orders ---

	def test_off_makes_nothing_and_older_orders_stay_untouched(self):
		self.options(enabled=0)
		old = self.order(run=False)
		self.options()
		before = snapshot(self.base)
		simple.update_card(old, json.dumps({"title": "Retouche"}))
		self.upload(old, "x.txt")
		tp.retry_production()
		tp.process(old)
		self.assertEqual(tp.info(old), {})
		self.assertEqual(snapshot(self.base), before)

	def test_changes_while_paused_are_made_up_for(self):
		name = self.order()
		f = self.upload(name, "v1.pdf")
		self.options(enabled=0)
		self.final(name, f)
		self.assertEqual(tp.info(name)["state"], "paused")
		self.options()
		tp.process(name)
		self.assertEqual(self.names(name, "04_IMPRESSION"), ["v1.pdf"])

	def test_only_the_manager_changes_the_settings(self):
		user = "production.seller@example.com"
		frappe.get_doc({"doctype": "User", "email": user, "first_name": "p", "send_welcome_email": 0, "roles": [{"role": "Sales User"}]}).insert(ignore_permissions=True)
		name = self.order()
		frappe.set_user(user)
		for act in (tp.retry_production, lambda: folders.save_settings(json.dumps({"production": 1}))):
			self.assertRaises(frappe.PermissionError, act)
		frappe.set_user("Guest")
		self.assertRaises(frappe.PermissionError, tp.production_state, name)
		frappe.set_user("Administrator")
		out = folders.save_settings(json.dumps({"production": 1, "enabled": 1, "letters": 0, "attachments": 1, "sheet": 0}))
		self.assertEqual((out["letters"], out["sheet"], out["health"]["problem"]), (0, 0, ""))

	def test_another_site_never_writes_on_the_real_drive(self):
		with patch.dict(frappe.local.conf):
			frappe.local.conf.pop("atelier_production_root")
			self.assertEqual(tp.config(), {})
			self.assertIsNone(tp.root())

	def test_words_in_the_model_sheet_are_filled(self):
		(self.base / tp.MODELS / "COMMANDE" / tp.SHEET).write_text("N° {numero} / {client}\n{inconnu}", encoding="utf-8")
		name = self.order()
		self.assertEqual((self.path(name) / tp.SHEET).read_text(encoding="utf-8-sig"), f"N° {name} / Chahia\n{{inconnu}}")
