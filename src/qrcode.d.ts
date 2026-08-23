declare module 'qrcode' {
  export interface QRCodeToStringOptions {
    type?: string;
    width?: number;
    margin?: number;
    errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' | string;
    color?: {
      dark?: string;
      light?: string;
    };
  }

  export interface QRCodeModule {
    toString(text: string, options?: QRCodeToStringOptions): Promise<string>;
  }

  const QRCode: QRCodeModule;
  export default QRCode;
}
