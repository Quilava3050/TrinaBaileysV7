// Shim 'zapo-js/crypto' untuk mesin voip vendor (lihat ../LICENSE-zapo.md).
import { hkdfSync } from 'node:crypto';
export function hkdf(ikm, salt, info, outLength) {
    const derived = hkdfSync('sha256', ikm, salt ?? new Uint8Array(0), info, outLength);
    return new Uint8Array(derived);
}
