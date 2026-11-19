import { PDFDocument } from "pdf-lib";
import sharp from "sharp";

const imageTypes: Record<string, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  tiff: "image/tiff",
};

export const unscannedAttachmentRefusal =
  "Pemindai malware sedang tidak aktif, jadi hanya PDF dan gambar (JPG, PNG, WebP, GIF, TIFF) yang valid yang dapat dilampirkan.";

/**
 * Returns a MIME type only when the bytes parse as a PDF or a raster image.
 * Anything else, including SVG, is reported as null so callers can refuse it
 * while the malware scanner is unavailable.
 */
export async function verifiedAttachmentType(bytes: Buffer): Promise<string | null> {
  if (bytes.subarray(0, 5).toString() === "%PDF-") {
    try {
      await PDFDocument.load(bytes);
      return "application/pdf";
    } catch {
      return null;
    }
  }
  try {
    const metadata = await sharp(bytes, { limitInputPixels: 40_000_000 }).metadata();
    return imageTypes[metadata.format ?? ""] ?? null;
  } catch {
    return null;
  }
}
