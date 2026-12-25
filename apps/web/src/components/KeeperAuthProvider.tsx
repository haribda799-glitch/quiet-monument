import {
  PrivyProvider,
  usePrivy,
  useWallets,
  type ConnectedWallet,
  type PrivyClientConfig,
} from '@privy-io/react-auth';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getAddress } from 'viem';
import { baseSepolia } from 'viem/chains';
import {
  BASE_SEPOLIA_CHAIN_ID,
  getActiveNetworkConfig,
} from '../config/network.js';
import { LOCAL_SANDBOX_KEEPER_ADDRESS } from '../services/chain.js';
import {
  KeeperSessionContext,
  parseWalletChainId,
  switchPrivyWalletToBaseSepolia,
  type Eip1193Provider,
  type KeeperSession,
  type KeeperWalletOption,
} from '../services/keeperAccount.js';

const EVM_ADDRESS_REGEX = /^0x[a-fA-F0-9]{40}$/;

function buildPrivyConfig(): PrivyClientConfig {
  return {
    defaultChain: baseSepolia,
    supportedChains: [baseSepolia],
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
    walletType: wallet.walletClientType === 'privy' ? 'embedded' : 'external',
    walletClientType: wallet.walletClientType,
    chainId: parseWalletChainId(wallet.chainId),
  };
}

function PrivySessionBridge({
  rpcUrl,
  children,
}: {
  rpcUrl: string;
  children: ReactNode;
}) {
  const { ready, authenticated, login, logout, connectWallet } = usePrivy();
  const { wallets: rawWallets, ready: walletsReady } = useWallets();

  const ethereumWallets = useMemo(
    () =>
      rawWallets.filter(
        (w) => w.type === 'ethereum' && EVM_ADDRESS_REGEX.test(w.address),
      ),
    [rawWallets],
  );

  const walletOptions = useMemo(
    () => ethereumWallets.map(toWalletOption),
    [ethereumWallets],
  );

  const [selectedAddress, setSelectedAddress] = useState<`0x${string}` | null>(null);
  const seenAddressesRef = useRef<Set<string>>(new Set());

  // Automatically select a newly connected account (e.g. after connectExternalWallet()).
  useEffect(() => {
    const currentKeys = new Set(walletOptions.map((w) => w.address.toLowerCase()));
    const prevKeys = seenAddressesRef.current;

    if (prevKeys.size > 0) {
      const newlyAdded = walletOptions.find((w) => !prevKeys.has(w.address.toLowerCase()));
      if (newlyAdded !== undefined) {
        setSelectedAddress(newlyAdded.address);
      }
    }

    seenAddressesRef.current = currentKeys;
  }, [walletOptions]);

  const activePrivyWallet = useMemo<ConnectedWallet | null>(() => {
    if (ethereumWallets.length === 0) {
      return null;
    }
    if (selectedAddress !== null) {
      const matched = ethereumWallets.find(
        (w) => w.address.toLowerCase() === selectedAddress.toLowerCase(),
      );
      if (matched !== undefined) {
        return matched;
      }
    }
    return ethereumWallets[0] ?? null;
  }, [ethereumWallets, selectedAddress]);

  const activeOption = useMemo<KeeperWalletOption | null>(() => {
    if (activePrivyWallet === null) {
      return null;
    }
    return toWalletOption(activePrivyWallet);
  }, [activePrivyWallet]);

  const selectWallet = useCallback((address: `0x${string}`) => {
    setSelectedAddress(getAddress(address));
  }, []);

  const signIn = useCallback(() => {
    login();
  }, [login]);

  const connectExternalWallet = useCallback(() => {
    connectWallet();
  }, [connectWallet]);

  const switchToBaseSepolia = useCallback(async () => {
    if (activePrivyWallet === null) {
      throw new Error('Please sign in as Keeper before switching networks.');
    }
    await switchPrivyWalletToBaseSepolia(
      {
        switchChain: (targetChainId) => activePrivyWallet.switchChain(targetChainId),
        getEthereumProvider: async () =>
          (await activePrivyWallet.getEthereumProvider()) as unknown as Eip1193Provider,
      },
      rpcUrl,
    );
  }, [activePrivyWallet, rpcUrl]);

  const getEip1193Provider = useCallback(async (): Promise<Eip1193Provider> => {
    if (activePrivyWallet === null) {
      throw new Error('Please sign in as Keeper before issuing an Ownership Deed.');
    }
    return (await activePrivyWallet.getEthereumProvider()) as unknown as Eip1193Provider;
  }, [activePrivyWallet]);

  const signOut = useCallback(async () => {
    setSelectedAddress(null);
    await logout();
  }, [logout]);

  const session = useMemo<KeeperSession>(
    () => ({
      ready: ready && walletsReady,
      authenticated,
      authProvider: 'privy',
      activeAddress: authenticated ? (activeOption?.address ?? null) : null,
      activeWalletType: authenticated ? (activeOption?.walletType ?? null) : null,
      wallets: authenticated ? walletOptions : [],
      chainId: authenticated ? (activeOption?.chainId ?? null) : null,
      isOnTargetChain:
        authenticated && activeOption !== null && activeOption.chainId === BASE_SEPOLIA_CHAIN_ID,
      signIn,
      connectExternalWallet,
      selectWallet,
      switchToBaseSepolia,
      getEip1193Provider,
      signOut,
    }),
    [
      ready,
      walletsReady,
      authenticated,
      activeOption,
      walletOptions,
      signIn,
      connectExternalWallet,
      selectWallet,
      switchToBaseSepolia,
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
  const privyConfig = useMemo(() => buildPrivyConfig(), []);

  const sandboxSession = useMemo<KeeperSession>(
    () => ({
      ready: true,
      authenticated: true,
      authProvider: 'sandbox',
      activeAddress: LOCAL_SANDBOX_KEEPER_ADDRESS,
      activeWalletType: 'embedded',
      wallets: [],
      chainId: BASE_SEPOLIA_CHAIN_ID,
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
      switchToBaseSepolia: async () => {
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
      switchToBaseSepolia: async () => {
        throw new Error('Set VITE_PRIVY_APP_ID in apps/web/.env to sign in as Keeper.');
      },
      getEip1193Provider: async () => {
        throw new Error('Set VITE_PRIVY_APP_ID in apps/web/.env to sign in as Keeper.');
      },
      signOut: async () => {
        // No active session.
      },
    }),
    [],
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
      <PrivySessionBridge rpcUrl={networkConfig.rpcUrl}>{children}</PrivySessionBridge>
    </PrivyProvider>
  );
}
