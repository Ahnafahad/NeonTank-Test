// Room codes: 7 chars from an unambiguous 32-symbol alphabet (~3.4e10 combos), CSPRNG-generated.
// 32 divides 256, so `byte & 31` has no modulo bias.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LEN = 7;
export const ROOM_CODE_RE = /^[A-HJ-NP-Z2-9]{7}$/;

export function newRoomCode(): string {
  const bytes = new Uint8Array(ROOM_CODE_LEN);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += ALPHABET[b & 31];
  return out;
}

/** Normalise typed/pasted input: uppercase, drop characters outside the alphabet, cap the length. */
export function cleanRoomCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '').slice(0, ROOM_CODE_LEN);
}
