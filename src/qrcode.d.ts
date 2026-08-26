declare module 'qrcode' {
  export interface QRCodeRenderOptions {
    type?: string;
    width?: number;
    margin?: number;
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' | string;
    color?: {
      dark?: string;
      light?: string;
    };
  }

  export function toDataURL(text: string, options?: QRCodeRenderOptions): Promise<string>;

  export interface QRCodeModule {
    toDataURL: typeof toDataURL;
  }

  const QRCode: QRCodeModule;
  export default QRCode;
}
