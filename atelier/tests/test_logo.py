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

class TestLogoBounds(TestCase):
	def test_transformed_paths_keep_color_and_geometry(self):
		from atelier.logo import _trim_svg
		from lxml import etree

		_, data = _trim_svg(b'<svg width="400" height="400"><g transform="matrix(1 0 0 -1 0 400)"><path fill="#f68b1f" d="M32 93 L368 93 L32 306 Z"/></g></svg>')
		root = etree.fromstring(data)
		self.assertEqual(list(map(float, root.get("viewBox").split())), [32,94,336,213])
		self.assertEqual(root[0][0].get("fill"), "#f68b1f")

	def test_transparent_and_white_borders(self):
		from atelier.logo import _trim_bitmap
		from PIL import Image

		for background in ("white", "transparent"):
			im = Image.new("RGBA", (90,80), "white" if background == "white" else (0,0,0,0))
			im.paste("#014b6c", (20,10,70,60))
			buf = BytesIO()
			im.save(buf,format="PNG")
			_, data = _trim_bitmap(buf.getvalue())
			with Image.open(BytesIO(data)) as result:
				self.assertEqual(result.size,(50,50))
				self.assertEqual(result.getpixel((0,0)),(1,75,108,255))
