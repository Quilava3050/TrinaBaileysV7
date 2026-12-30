// Shim 'zapo-js/util' untuk mesin voip vendor (lihat ../LICENSE-zapo.md).
// Semantik mengikuti zapo-js@1.12.0 util/bytes+coercion+collections+primitives,
// hanya simbol yang dipakai voip/voip-media.
import { timingSafeEqual } from 'node:crypto';
export const TEXT_DECODER = new TextDecoder();
export const TEXT_ENCODER = new TextEncoder();
export function bytesToHex(value) {
    let out = '';
    for (let i = 0; i < value.length; i += 1) {
        out += value[i].toString(16).padStart(2, '0');
    }
    return out;
}
export function bytesToBase64(value) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64');
}
export function base64ToBytes(value) {
    if (value.length === 0) {
        return new Uint8Array(0);
    }
    if ((value.length & 3) !== 0) {
        throw new Error('base64 string length must be multiple of 4');
    }
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
        throw new Error('invalid base64 character');
    }
    return new Uint8Array(Buffer.from(value, 'base64'));
}
export function toBytesView(value) {
    if (value instanceof Uint8Array) {
        return value.constructor === Uint8Array
            ? value
            : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    if (value instanceof ArrayBuffer) {
        return new Uint8Array(value);
    }
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}
export function uint8TimingSafeEqual(left, right) {
    if (left.byteLength !== right.byteLength) {
        return false;
    }
    return timingSafeEqual(left, right);
}
export function resolvePositive(value, fallback, name) {
    if (value === undefined) {
        return fallback;
    }
    if (Number.isSafeInteger(value) && value > 0) {
        return value;
    }
    throw new Error(`${name} must be a positive safe integer`);
}
export function tryAsNumber(value) {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string') {
        const normalized = value.trim();
        if (normalized.length === 0) {
            return null;
        }
        const parsed = Number(normalized);
        return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
}
export function setBoundedMapEntry(map, key, value, maxEntries, onEvict) {
    map.delete(key);
    map.set(key, value);
    while (map.size > maxEntries) {
        const oldest = map.entries().next().value;
        if (!oldest) {
            break;
        }
        map.delete(oldest[0]);
        onEvict?.(oldest[0], oldest[1]);
    }
}
export function toError(value) {
    if (value instanceof Error) {
        return value;
    }
    if (typeof value === 'string') {
        return new Error(value);
    }
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
        return new Error(String(value));
    }
    if (value && typeof value === 'object') {
        if (typeof value.message === 'string' && value.message.length > 0) {
            return new Error(value.message);
        }
        if (typeof value.code === 'string' || typeof value.code === 'number') {
            return new Error(`unknown error (${value.code})`);
        }
    }
    return new Error('unknown error');
}
export function concatBytes(parts) {
    let total = 0;
    for (const part of parts) {
        total += part.length;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}
