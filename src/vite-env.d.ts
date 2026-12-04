/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional override for the built-in Telegram API id. */
  readonly VITE_TELEGRAM_API_ID?: string;
  /** Optional override for the built-in Telegram API hash. */
  readonly VITE_TELEGRAM_API_HASH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "heic2any" {
  interface Heic2AnyOptions {
    blob: Blob;
    toType?: string;
    quality?: number;
    multiple?: boolean;
  }
  function heic2any(options: Heic2AnyOptions): Promise<Blob | Blob[]>;
  export default heic2any;
}