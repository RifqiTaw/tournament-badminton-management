import { MAX_TOURNAMENT_LOGO_LENGTH } from "@tournament/contracts";

/** Longest side in pixels, largest first: enough for a logo on a 1080p TV. */
const SIDES = [800, 560, 400];

/** The colour of the plate a logo sits on, on the waiting screen. */
const PLATE = "#e9eef5";

const UNREADABLE = "Gambar tidak bisa dibaca. Pakai file PNG atau JPG.";

function load(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(UNREADABLE));
    };
    image.src = url;
  });
}

function draw(image: HTMLImageElement, scale: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const pen = canvas.getContext("2d");
  if (!pen) throw new Error("Browser ini tidak bisa mengolah gambar.");
  pen.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/** Paper: near white and without a tint (a scan or JPEG is rarely quite white). */
const isPaper = (pixels: Uint8ClampedArray, at: number) => {
  const [r, g, b] = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!];
  return Math.min(r, g, b) >= 228 && Math.max(r, g, b) - Math.min(r, g, b) <= 16;
};

/**
 * Clears the white paper around a logo, working inwards from the edges so that white
 * inside the logo stays, then crops to what is left. Changes RGBA `pixels` in place;
 * returns the crop. A picture with no paper around it is left as it is.
 */
export function clearPaper(pixels: Uint8ClampedArray, width: number, height: number) {
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  const visit = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const index = y * width + x;
    if (seen[index]) return;
    seen[index] = 1;
    if (pixels[index * 4 + 3]! < 16 || isPaper(pixels, index * 4)) stack.push(index);
  };
  for (let x = 0; x < width; x += 1) {
    visit(x, 0);
    visit(x, height - 1);
  }
  for (let y = 0; y < height; y += 1) {
    visit(0, y);
    visit(width - 1, y);
  }
  while (stack.length > 0) {
    const index = stack.pop()!;
    pixels[index * 4 + 3] = 0;
    const x = index % width;
    const y = (index - x) / width;
    visit(x - 1, y);
    visit(x + 1, y);
    visit(x, y - 1);
    visit(x, y + 1);
  }
  let [left, top, right, bottom] = [width, height, -1, -1];
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1)
      if (pixels[(y * width + x) * 4 + 3]! >= 16) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
  // Nothing but paper: no logo to speak of, keep the whole frame.
  if (right < 0) return { x: 0, y: 0, width, height };
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** The picture without the paper around it. */
function cutOut(image: HTMLImageElement, scale: number) {
  const canvas = draw(image, scale);
  const pen = canvas.getContext("2d")!;
  const data = pen.getImageData(0, 0, canvas.width, canvas.height);
  const crop = clearPaper(data.data, canvas.width, canvas.height);
  canvas.width = crop.width;
  canvas.height = crop.height;
  pen.putImageData(data, -crop.x, -crop.y);
  return canvas;
}

/** The picture as a JPEG, which has no transparency: on the plate's colour. */
function jpegOf(picture: HTMLCanvasElement) {
  const canvas = document.createElement("canvas");
  canvas.width = picture.width;
  canvas.height = picture.height;
  const pen = canvas.getContext("2d")!;
  pen.fillStyle = PLATE;
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0);
  return canvas.toDataURL("image/jpeg", 0.85);
}

/**
 * A picture from disk as a data URL small enough to store: without the white paper
 * around it, and a transparent PNG where that fits, else a JPEG.
 */
export async function logoDataUrl(file: File): Promise<string> {
  const image = await load(file);
  const longest = Math.max(image.naturalWidth, image.naturalHeight);
  if (longest === 0) throw new Error(UNREADABLE);
  for (const side of SIDES) {
    const scale = Math.min(1, side / longest);
    const picture = cutOut(image, scale);
    const png = picture.toDataURL("image/png");
    if (png.length <= MAX_TOURNAMENT_LOGO_LENGTH) return png;
    const jpeg = jpegOf(picture);
    if (jpeg.length <= MAX_TOURNAMENT_LOGO_LENGTH) return jpeg;
  }
  throw new Error("Gambar terlalu besar. Coba gambar yang lebih sederhana.");
}
