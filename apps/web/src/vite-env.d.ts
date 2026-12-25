/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_REGISTRY_MODE?: string;
  readonly VITE_BASE_SEPOLIA_RPC_URL?: string;
  readonly VITE_REGISTRY_ADDRESS?: string;
  readonly VITE_PRIVY_APP_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
