"""Customer file listings recover from unreadable cached DocType metadata."""

import pickle
import unittest
from unittest.mock import patch

import frappe

from atelier import api


class TestCustomerFiles(unittest.TestCase):
	def _broken_metadata(self):
		# A serialized Unicode value with an invalid UTF-8 payload.
		with self.assertRaises(UnicodeDecodeError) as error:
			pickle.loads(b"\x80\x04\x8c\x03ab\xe5.")
		return error.exception

	def test_retries_the_same_permission_checked_query_after_clearing_metadata(self):
		attachment = frappe._dict(name="file-1", creation="2026-12-01")
		with (
			patch.object(frappe, "get_list", side_effect=[self._broken_metadata(), [attachment]]) as get_list,
			patch("frappe.model.meta.clear_meta_cache") as clear_meta_cache,
		):
			self.assertEqual(api._files("customer-1", {}), [attachment])
		clear_meta_cache.assert_called_once_with()
		first, retry = get_list.call_args_list
		self.assertEqual(first, retry)
		self.assertEqual(first.args, ("File",))
		self.assertEqual(first.kwargs["filters"], {
			"attached_to_doctype": "Customer", "attached_to_name": ["in", ["customer-1"]], "is_folder": 0,
		})
		self.assertFalse(first.kwargs.get("ignore_permissions"))

	def test_does_not_clear_metadata_or_retry_on_permission_error(self):
		with (
			patch.object(frappe, "get_list", side_effect=frappe.PermissionError) as get_list,
			patch("frappe.model.meta.clear_meta_cache") as clear_meta_cache,
			self.assertRaises(frappe.PermissionError),
		):
			api._files("customer-1", {})
		get_list.assert_called_once()
		clear_meta_cache.assert_not_called()

	def test_decode_error_on_retry_is_reported(self):
		with (
			patch.object(frappe, "get_list", side_effect=self._broken_metadata()) as get_list,
			patch("frappe.model.meta.clear_meta_cache") as clear_meta_cache,
			self.assertRaises(UnicodeDecodeError),
		):
			api._files("customer-1", {})
		self.assertEqual(get_list.call_count, 2)
		clear_meta_cache.assert_called_once_with()
