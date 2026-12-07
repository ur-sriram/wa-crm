declare module "qrcode/lib/core/qrcode" {
  import type { QRCode } from "qrcode";
  export function create(
    text: string,
    options?: { errorCorrectionLevel?: "L" | "M" | "Q" | "H" },
  ): QRCode;
}
