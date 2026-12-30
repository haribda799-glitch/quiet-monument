import {
  PrivyProvider,
  useConnectWallet,
  useLogin,
  usePrivy,
  useWallets,
  type ConnectedWallet,
  type PrivyClientConfig,
} from '@privy-io/react-auth';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getAddress, type Chain } from 'viem';
import {
  BASE_SEPOLIA_CHAIN_ID,
  getActiveNetworkConfig,
  getActiveRegistryChain,
  getActiveZeroGChain,
} from '../config/network.js';
import { LOCAL_SANDBOX_KEEPER_ADDRESS } from '../services/chain.js';
import {
  KeeperSessionContext,
  parseWalletChainId,
  switchPrivyWalletToChain,
  viemChainToTarget,
  type Eip1193Provider,
  type KeeperSession,
  type KeeperWalletOption,
} from '../services/keeperAccount.js';

const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

export const KEEPER_SELECTED_WALLET_STORAGE_KEY = 'qm_keeper_selected_wallet';

export function isPrivyEmbeddedWallet(wallet: {
  walletClientType?: string | undefined;
  connectorType?: string | undefined;
}): boolean {
  return (
    wallet.walletClientType === 'privy' ||
    wallet.walletClientType === 'privy-v2' ||
    wallet.connectorType === 'embedded'
  );
}

export function readPersistedSelectedWallet(
  storage?: Pick<Storage, 'getItem'> | null,
): `0x${string}` | null {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : null);
    if (target === null) {
      return null;
    }
    const raw = target.getItem(KEEPER_SELECTED_WALLET_STORAGE_KEY);
    if (raw === null || !EVM_ADDRESS_REGEX.test(raw.trim())) {
      return null;
    }
    return getAddress(raw.trim());
  } catch {
    return null;
  }
}

export function persistSelectedWallet(
  address: `0x${string}` | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : null);
    if (target === null) {
      return;
    }
    if (address === null) {
      target.removeItem(KEEPER_SELECTED_WALLET_STORAGE_KEY);
    } else {
      target.setItem(KEEPER_SELECTED_WALLET_STORAGE_KEY, getAddress(address));
    }
  } catch {
    // Ignore storage access errors (e.g. private browsing restrictions).
  }
}

/**
 * Strictly prefers the user's explicit selection (persisted in sessionStorage),
 * then defaults to the Privy embedded wallet so a pre-authorized browser extension
 * on localhost never silently hijacks an Email / Google / Apple Keeper session.
 */
export function resolveActiveKeeperWallet<
  T extends {
    address: string;
    walletClientType?: string | undefined;
    connectorType?: string | undefined;
  },
>(params: {
  wallets: readonly T[];
  selectedAddress: `0x${string}` | null;
  userHasEmbeddedWallet?: boolean;
}): T | null {
  const { wallets, selectedAddress, userHasEmbeddedWallet } = params;
  if (wallets.length === 0) {
    return null;
  }
  if (selectedAddress !== null) {
    const matched = wallets.find(
      (w) => w.address.toLowerCase() === selectedAddress.toLowerCase(),
    );
    if (matched !== undefined) {
      return matched;
    }
  }
  const embedded = wallets.find((w) => isPrivyEmbeddedWallet(w));
  if (embedded !== undefined) {
    return embedded;
  }
  if (userHasEmbeddedWallet === true) {
    return null;
  }
  return wallets[0] ?? null;
}

function buildPrivyConfig(
  activeRegistryChain: Chain,
  activeZeroGChain: Chain,
): PrivyClientConfig {
  return {
    defaultChain: activeRegistryChain,
    supportedChains: [activeRegistryChain, activeZeroGChain],
    loginMethods: ['email', 'google', 'apple', 'wallet'],
    embeddedWallets: {
      ethereum: {
        createOnLogin: 'users-without-wallets',
      },
    },
    appearance: {
      theme: 'light',
      accentColor: '#C47A3B',
      landingHeader: 'Sign in as Keeper',
      loginMessage: 'Your family monuments are preserved under your private Keeper account.',
      showWalletLoginFirst: false,
    },
  };
}

function toWalletOption(wallet: ConnectedWallet): KeeperWalletOption {
  const checksummed = getAddress(wallet.address);
  return {
    address: checksummed,
    walletType: isPrivyEmbeddedWallet(wallet) ? 'embedded' : 'external',
    walletClientType: wallet.walletClientType,
    chainId: parseWalletChainId(wallet.chainId),
  };
}

function PrivySessionBridge({
  registryChain,
  rpcUrl,
  zeroGChain,
  zeroGRpcUrl,
  children,
}: {
  registryChain: Chain;
  rpcUrl: string;
  zeroGChain: Chain;
  zeroGRpcUrl: string;
  children: ReactNode;
}) {
  const { ready, authenticated, user, logout } = usePrivy();
  const { wallets: rawWallets, ready: walletsReady } = useWallets();

  const [selectedAddress, setSelectedAddress] = useState<`0x${string}` | null>(() =>
    readPersistedSelectedWallet(),
  );

  const applyExplicitSelection = useCallback((address: `0x${string}` | null) => {
    persistSelectedWallet(address);
    setSelectedAddress(address);
  }, []);

  const { login } = useLogin({
    onComplete: ({ loginMethod, loginAccount, wasAlreadyAuthenticated }) => {
      if (wasAlreadyAuthenticated) {
        return; // Preserve explicit sessionStorage choice across route navigation.
      }
      if (
        loginMethod === 'siwe' &&
        loginAccount !== null &&
        loginAccount.type === 'wallet' &&
        EVM_ADDRESS_REGEX.test(loginAccount.address)
      ) {
        applyExplicitSelection(getAddress(loginAccount.address));
      } else {
        applyExplicitSelection(null);
      }
    },
  });

  const { connectWallet } = useConnectWallet({
    onSuccess: ({ wallet }) => {
      if (wallet.type === 'ethereum' && EVM_ADDRESS_REGEX.test(wallet.address)) {
        applyExplicitSelection(getAddress(wallet.address));
      }
    },
  });

  // Clear persisted wallet selection whenever the session transitions to signed out.
  useEffect(() => {
    if (ready && !authenticated && selectedAddress !== null) {
      applyExplicitSelection(null);
    }
  }, [ready, authenticated, selectedAddress, applyExplicitSelection]);

  const userHasEmbeddedWallet = useMemo(
    () =>
      user?.linkedAccounts.some(
        (acct) =>
          acct.type === 'wallet' &&
          acct.chainType === 'ethereum' &&
          isPrivyEmbeddedWallet(acct),
      ) ?? false,
    [user],
  );

  const ethereumWallets = useMemo(
    () =>
      rawWallets.filter(
        (w) => w.type === 'ethereum' && EVM_ADDRESS_REGEX.test(w.address),
      ),
    [rawWallets],
  );

  const walletOptions = useMemo(() => {
    const options = ethereumWallets.map(toWalletOption);
    const embedded = options.filter((w) => w.walletType === 'embedded');
    const external = options.filter((w) => w.walletType !== 'embedded');
    return [...embedded, ...external];
  }, [ethereumWallets]);

  const activePrivyWallet = useMemo<ConnectedWallet | null>(
    () =>
      resolveActiveKeeperWallet({
        wallets: ethereumWallets,
        selectedAddress,
        userHasEmbeddedWallet,
      }),
    [ethereumWallets, selectedAddress, userHasEmbeddedWallet],
  );
  const activePrivyWalletRef = useRef<ConnectedWallet | null>(null);
  activePrivyWalletRef.current = activePrivyWallet;

  const activeOption = useMemo<KeeperWalletOption | null>(() => {
    if (activePrivyWallet === null) {
      return null;
    }
    return toWalletOption(activePrivyWallet);
  }, [activePrivyWallet]);

  const selectWallet = useCallback(
    (address: `0x${string}`) => {
      applyExplicitSelection(getAddress(address));
    },
    [applyExplicitSelection],
  );

  const signIn = useCallback(() => {
    login();
  }, [login]);

  const connectExternalWallet = useCallback(() => {
    connectWallet();
  }, [connectWallet]);

  const switchToRegistryChain = useCallback(async (): Promise<Eip1193Provider> => {
    const wallet = activePrivyWalletRef.current;
    if (wallet === null) {
      throw new Error('Please sign in as Keeper before switching networks.');
    }
    return await switchPrivyWalletToChain(
      {
        chainId: wallet.chainId,
        walletClientType: wallet.walletClientType,
        switchChain: (targetChainId) =>
          (activePrivyWalletRef.current ?? wallet).switchChain(targetChainId),
        getEthereumProvider: async () =>
          (await (activePrivyWalletRef.current ?? wallet).getEthereumProvider()) as unknown as Eip1193Provider,
      },
      viemChainToTarget(registryChain, rpcUrl),
    );
  }, [registryChain, rpcUrl]);

  const switchToBaseSepolia = switchToRegistryChain;

  const switchToZeroGChain = useCallback(async (): Promise<Eip1193Provider> => {
    const wallet = activePrivyWalletRef.current;
    if (wallet === null) {
      throw new Error('Please sign in as Keeper before switching networks.');
    }
    return await switchPrivyWalletToChain(
      {
        chainId: wallet.chainId,
        walletClientType: wallet.walletClientType,
        switchChain: (targetChainId) =>
          (activePrivyWalletRef.current ?? wallet).switchChain(targetChainId),
        getEthereumProvider: async () =>
          (await (activePrivyWalletRef.current ?? wallet).getEthereumProvider()) as unknown as Eip1193Provider,
      },
      viemChainToTarget(zeroGChain, zeroGRpcUrl),
    );
  }, [zeroGChain, zeroGRpcUrl]);

  const getEip1193Provider = useCallback(async (): Promise<Eip1193Provider> => {
    const wallet = activePrivyWalletRef.current;
    if (wallet === null) {
      throw new Error('Please sign in as Keeper before issuing an Ownership Deed.');
    }
    return (await wallet.getEthereumProvider()) as unknown as Eip1193Provider;
  }, []);

  const signOut = useCallback(async () => {
    applyExplicitSelection(null);
    await logout();
  }, [applyExplicitSelection, logout]);

  const session = useMemo<KeeperSession>(
    () => ({
      ready:
        ready &&
        walletsReady &&
        (!authenticated || !userHasEmbeddedWallet || activePrivyWallet !== null),
      authenticated,
      authProvider: 'privy',
      activeAddress: authenticated ? (activeOption?.address ?? null) : null,
      activeWalletType: authenticated ? (activeOption?.walletType ?? null) : null,
      wallets: authenticated ? walletOptions : [],
      chainId: authenticated ? (activeOption?.chainId ?? null) : null,
      targetChainId: registryChain.id,
      targetChainName: registryChain.name,
      isOnTargetChain:
        authenticated && activeOption !== null && activeOption.chainId === registryChain.id,
      signIn,
      connectExternalWallet,
      selectWallet,
      switchToRegistryChain,
      switchToBaseSepolia,
      switchToZeroGChain,
      getEip1193Provider,
      signOut,
    }),
    [
      ready,
      walletsReady,
      authenticated,
      userHasEmbeddedWallet,
      activePrivyWallet,
      activeOption,
      walletOptions,
      registryChain.id,
      registryChain.name,
      signIn,
      connectExternalWallet,
      selectWallet,
      switchToRegistryChain,
      switchToBaseSepolia,
      switchToZeroGChain,
      getEip1193Provider,
      signOut,
    ],
  );

  return (
    <KeeperSessionContext.Provider value={session}>{children}</KeeperSessionContext.Provider>
  );
}

/**
 * Lazy-loaded Keeper authentication wrapper mounted ONLY on `/workspace` and `/seal`.
 * Guest routes (`/`, `/example`, `/r/:relicId`) never load `@privy-io/react-auth`.
 */
export function KeeperAuthProvider({ children }: { children: ReactNode }) {
  const networkConfig = useMemo(() => getActiveNetworkConfig(), []);
  const activeRegistryChain = useMemo(
    () => getActiveRegistryChain(networkConfig),
    [networkConfig],
  );
  const activeZeroGChain = useMemo(() => getActiveZeroGChain(networkConfig), [networkConfig]);
  const privyConfig = useMemo(
    () => buildPrivyConfig(activeRegistryChain, activeZeroGChain),
    [activeRegistryChain, activeZeroGChain],
  );

  const sandboxSession = useMemo<KeeperSession>(
    () => ({
      ready: true,
      authenticated: true,
      authProvider: 'sandbox',
      activeAddress: LOCAL_SANDBOX_KEEPER_ADDRESS,
      activeWalletType: 'embedded',
      wallets: [],
      chainId: BASE_SEPOLIA_CHAIN_ID,
      targetChainId: BASE_SEPOLIA_CHAIN_ID,
      targetChainName: 'Base Sepolia',
      isOnTargetChain: true,
      signIn: () => {
        // Local Sandbox mode has no external sign-in modal.
      },
      connectExternalWallet: () => {
        // Local Sandbox mode has no external account modal.
      },
      selectWallet: () => {
        // Local Sandbox mode has a single local keeper account.
      },
      switchToRegistryChain: async () => {
        // Already on virtual sandbox network.
      },
      switchToBaseSepolia: async () => {
        // Already on virtual sandbox network.
      },
      switchToZeroGChain: async () => {
        // Already on virtual sandbox network.
      },
      getEip1193Provider: async () => {
        throw new Error('Local Sandbox mode does not require an EIP-1193 provider.');
      },
      signOut: async () => {
        // Local Sandbox mode does not maintain a remote session.
      },
    }),
    [],
  );

  const missingConfigSession = useMemo<KeeperSession>(
    () => ({
      ready: true,
      authenticated: false,
      authProvider: 'missing-config',
      activeAddress: null,
      activeWalletType: null,
      wallets: [],
      chainId: null,
      targetChainId: activeRegistryChain.id,
      targetChainName: activeRegistryChain.name,
      isOnTargetChain: false,
      signIn: () => {
        // VITE_PRIVY_APP_ID is not configured.
      },
      connectExternalWallet: () => {
        // VITE_PRIVY_APP_ID is not configured.
      },
      selectWallet: () => {
        // VITE_PRIVY_APP_ID is not configured.
      },
      switchToRegistryChain: async () => {
        throw new Error('Set VITE_PRIVY_APP_ID in apps/web/.env to sign in as Keeper.');
      },
      switchToBaseSepolia: async () => {
        throw new Error('Set VITE_PRIVY_APP_ID in apps/web/.env to sign in as Keeper.');
      },
      switchToZeroGChain: async () => {
        throw new Error('Set VITE_PRIVY_APP_ID in apps/web/.env to sign in as Keeper.');
      },
      getEip1193Provider: async () => {
        throw new Error('Set VITE_PRIVY_APP_ID in apps/web/.env to sign in as Keeper.');
      },
      signOut: async () => {
        // No active session.
      },
    }),
    [activeRegistryChain.id, activeRegistryChain.name],
  );

  if (networkConfig.mode === 'sandbox') {
    return (
      <KeeperSessionContext.Provider value={sandboxSession}>
        {children}
      </KeeperSessionContext.Provider>
    );
  }

  if (networkConfig.privyAppId === null) {
    return (
      <KeeperSessionContext.Provider value={missingConfigSession}>
        {children}
      </KeeperSessionContext.Provider>
    );
  }

  return (
    <PrivyProvider appId={networkConfig.privyAppId} config={privyConfig}>
      <PrivySessionBridge
        registryChain={activeRegistryChain}
        rpcUrl={networkConfig.rpcUrl}
        zeroGChain={activeZeroGChain}
        zeroGRpcUrl={networkConfig.zeroGRpcUrl}
      >
        {children}
      </PrivySessionBridge>
    </PrivyProvider>
  );
}
