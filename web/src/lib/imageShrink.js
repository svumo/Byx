// Pasted or attached pictures are shrunk to a JPEG of at most 1600px on the long side before they are sent (a screenshot is easily 5 MB as a PNG).
// Shared by the chat composer and the raw Terminal tab. Browser only: createImageBitmap and a canvas.
export const MAX_IMAGES = 4;

/** file (a File or Blob of an image) -> { mimeType: "image/jpeg", data: base64 } */
export async function shrink(file) {
  const bmp = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return { mimeType: "image/jpeg", data: c.toDataURL("image/jpeg", 0.82).split(",")[1] };
}
