/* runs the layout search off the page, so that typing never waits for it */
const pack = import(`./montage_pack.js${new URL(import.meta.url).search}`);
self.onmessage = async ({ data }) => {
  let result = null, message;
  try {
    const { packRoll, packSheet } = await pack;
    result = data.roll ? packRoll(data.items, data.sep, data.W, data.options) : packSheet(data.items, data.sep, data.W, data.H, data.options);
  } catch (e) { message = String(e?.message || e); }
  self.postMessage({ id: data.id, result, message });
};
