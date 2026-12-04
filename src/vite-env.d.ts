/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_TELEDRIVE_DEV_BACKUP_FOLDER?: string;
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