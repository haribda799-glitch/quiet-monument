/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_REGISTRY_MODE?: string;
  readonly VITE_BASE_SEPOLIA_RPC_URL?: string;
  readonly VITE_REGISTRY_ADDRESS?: string;
  readonly VITE_PRIVY_APP_ID?: string;
  readonly VITE_ARWEAVE_MODE?: string;
  readonly VITE_ARWEAVE_GATEWAY_URL?: string;
  readonly VITE_TURBO_UPLOAD_URL?: string;
  readonly VITE_TURBO_PAYMENT_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
