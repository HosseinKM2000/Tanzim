type NativeBarcode = { rawValue: string; format: string };
type NativeBarcodeDetector = {
  detect(source: HTMLVideoElement): Promise<NativeBarcode[]>;
};
type NativeBarcodeDetectorConstructor = {
  new(options: { formats: string[] }): NativeBarcodeDetector;
  getSupportedFormats(): Promise<string[]>;
};

const FORMATS = ["qr_code", "data_matrix", "code_128", "ean_13", "ean_8", "upc_a", "upc_e"];

export type CameraSession = { stop(): void; engine: "native" | "zxing" };

export async function startCameraScanner(video: HTMLVideoElement, onValue: (value: string) => void, onEmpty: () => void): Promise<CameraSession> {
  if (!window.isSecureContext) throw new Error("برای دسترسی به دوربین، تنظیم را با HTTPS باز کنید یا بارکد را از عکس بخوانید.");
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("دوربین در این مرورگر در دسترس نیست. از خواندن بارکد از عکس استفاده کنید.");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  let stopped = false;
  const stopTracks = () => stream.getTracks().forEach((track) => track.stop());
  video.srcObject = stream;
  try {
    await video.play();
    const NativeDetector = (globalThis as typeof globalThis & { BarcodeDetector?: NativeBarcodeDetectorConstructor }).BarcodeDetector;
    if (NativeDetector) {
      const supported: string[] = await NativeDetector.getSupportedFormats().catch((): string[] => []);
      const formats = FORMATS.filter((format) => supported.includes(format));
      if (formats.length === FORMATS.length) {
        const detector = new NativeDetector({ formats });
        let timer = 0;
        const detect = async () => {
          if (stopped) return;
          if (document.hidden || video.readyState < 2) {
            timer = window.setTimeout(() => void detect(), 250);
            return;
          }
          try {
            const values = await detector.detect(video);
            if (stopped) return;
            if (values[0]?.rawValue) onValue(values[0].rawValue); else onEmpty();
          } catch {
            onEmpty();
          }
          if (!stopped) timer = window.setTimeout(() => void detect(), 250);
        };
        void detect();
        return { engine: "native", stop: () => { stopped = true; window.clearTimeout(timer); stopTracks(); video.srcObject = null; } };
      }
    }

    const reader = await createBarcodeReader();
    const controls = await reader.decodeFromVideoElement(video, (result) => {
      if (stopped || document.hidden) return;
      if (result) onValue(result.getText()); else onEmpty();
    });
    return { engine: "zxing", stop: () => { stopped = true; controls.stop(); stopTracks(); video.srcObject = null; } };
  } catch (error) {
    stopTracks();
    if (video.srcObject === stream) video.srcObject = null;
    throw error;
  }
}

async function createBarcodeReader() {
  const { BarcodeFormat, BrowserMultiFormatReader } = await import("@zxing/browser");
  const reader = new BrowserMultiFormatReader();
  reader.possibleFormats = [
    BarcodeFormat.QR_CODE, BarcodeFormat.DATA_MATRIX, BarcodeFormat.CODE_128,
    BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
  ];
  return reader;
}

export async function readBarcodePhoto(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const reader = await createBarcodeReader();
    return (await reader.decodeFromImageUrl(url)).getText();
  } finally {
    URL.revokeObjectURL(url);
  }
}
