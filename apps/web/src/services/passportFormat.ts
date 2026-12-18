import QRCode from 'qrcode';

export interface QrMatrix {
  size: number;
  rows: boolean[][];
}

interface QrCodeApi {
  create(
    text: string,
    options?: { errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H' },
  ): {
    modules: {
      size: number;
      get(row: number, col: number): number;
    };
  };
}

function getQrApi(): QrCodeApi {
  const candidate = QRCode as unknown as { create?: unknown; default?: QrCodeApi };
  if (typeof candidate.create === 'function') {
    return candidate as unknown as QrCodeApi;
  }
  if (candidate.default !== undefined && typeof candidate.default.create === 'function') {
    return candidate.default;
  }
  throw new Error('QRCode.create is unavailable.');
}

export function buildQrMatrix(text: string): QrMatrix {
  const api = getQrApi();
  const qr = api.create(text, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const rows: boolean[][] = [];
  for (let r = 0; r < size; r += 1) {
    const row: boolean[] = [];
    for (let c = 0; c < size; c += 1) {
      row.push(Boolean(qr.modules.get(r, c)));
    }
    rows.push(row);
  }
  return { size, rows };
}

export function formatRecoveryKeyGroups(dekBase58: string): string {
  const groups: string[] = [];
  for (let i = 0; i < dekBase58.length; i += 4) {
    groups.push(dekBase58.slice(i, i + 4));
  }
  return groups.join(' · ');
}

export function maskRecoveryKey(dekBase58: string): string {
  const tail = dekBase58.slice(-4);
  return `RELIC · •••• · •••• · ${tail}`;
}
