import { IMAGE_LIMITS } from "./image.constants";
import type { ImageProcessOptions, ProcessedImage } from "./types";
import {
  ImageValidationError,
  validateOriginalImage,
  validateProcessedImage,
} from "./image.validation";

function fitInside(width: number, height: number, maxWidth: number, maxHeight: number) {
  const ratio = Math.min(maxWidth / width, maxHeight / height, 1);
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

async function decode(file: File): Promise<ImageBitmap | HTMLImageElement> {
  try {
    if (typeof createImageBitmap === "function") return await createImageBitmap(file);

    const url = URL.createObjectURL(file);
    try {
      return await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("decode failed"));
        image.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    console.error("Image decoding failed", error);
    throw new ImageValidationError(file.size > 12 * 1024 * 1024
      ? "حجم تصویر بیشتر از ۱۲ مگابایت است و فشرده‌سازی آن در این دستگاه ممکن نشد."
      : "تصویر قابل خواندن نیست یا فایل خراب است.");
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => blob ? resolve(blob) : reject(new ImageValidationError("بهینه‌سازی تصویر ناموفق بود.")),
      type,
      quality,
    );
  });
}

export const imageProcessor = {
  async process(file: File, options: ImageProcessOptions): Promise<ProcessedImage> {
    const profile = IMAGE_LIMITS[options.purpose];
    validateOriginalImage(file, profile);

    const source = await decode(file);
    try {
      const size = fitInside(source.width, source.height, profile.maxWidth, profile.maxHeight);
      const canvas = document.createElement("canvas");
      canvas.width = size.width;
      canvas.height = size.height;
      const context = canvas.getContext("2d");
      if (!context) throw new ImageValidationError("پردازش تصویر در این مرورگر پشتیبانی نمی‌شود.");
      context.drawImage(source, 0, 0, size.width, size.height);

      let quality = profile.quality;
      let targetMime = "image/webp";
      let blob = await toBlob(canvas, targetMime, quality);
      // iOS Safari does not encode image/webp and silently falls back to huge PNG blobs.
      if (blob.type !== "image/webp") {
        targetMime = "image/jpeg";
        blob = await toBlob(canvas, targetMime, quality);
      }
      while (blob.size > profile.maxOutputSize && quality - 0.06 >= profile.minQuality) {
        quality -= 0.06;
        blob = await toBlob(canvas, targetMime, quality);
      }

      validateProcessedImage(blob, profile);
      const extension = blob.type === "image/jpeg" ? "jpg" : blob.type === "image/png" ? "png" : "webp";
      return { blob, extension, width: size.width, height: size.height };
    } catch (error) {
      if (error instanceof ImageValidationError) throw error;
      console.error("Image processing failed", error);
      throw new ImageValidationError("پردازش تصویر ناموفق بود. دوباره تلاش کنید.");
    } finally {
      if ("close" in source) source.close();
    }
  },
};
