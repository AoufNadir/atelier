"""Logo conversion must not publish Illustrator data or rasterize outlined marks."""
from io import BytesIO
from unittest import TestCase

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, NameObject

from atelier.logo import convert


def artwork(commands):
	writer = PdfWriter()
	page = writer.add_blank_page(width=160, height=100)
	stream = DecodedStreamObject()
	stream.set_data(commands)
	page[NameObject("/Contents")] = writer._add_object(stream)
	output = BytesIO()
	writer.write(output)
	return output.getvalue()


class TestLogo(TestCase):
	def test_filled_curves_remain_vectors(self):
		ext, content = convert(artwork(b"1 0 0 rg 5 5 m 8 70 80 30 150 90 c 5 90 l h f"))
		self.assertEqual(ext, "svg")
		self.assertIn(b'fill="#ff0000"', content)
		self.assertIn(b"C8.0 70.0", content)
		self.assertNotIn(b"%PDF", content)

	def test_strokes_use_lossless_fallback(self):
		ext, content = convert(artwork(b"0 0 1 RG 0 0 m 160 100 l S"))
		self.assertEqual(ext, "png")
		self.assertTrue(content.startswith(b"\x89PNG"))
