// Shim entry 'zapo-js' untuk mesin voip vendor (lihat ../LICENSE-zapo.md).
// Hanya simbol yang dipakai @zapo-js/voip.
import { randomBytes } from 'node:crypto';
const noop = () => { };
export function createNoopLogger(level = 'error') {
    const logger = {
        level,
        trace: noop,
        debug: noop,
        info: noop,
        warn: noop,
        error: noop,
        child(_bindings, options) {
            return options?.level ? createNoopLogger(options.level) : logger;
        }
    };
    return logger;
}
export function defineWaClientPlugin(input) {
    if ('exposeAs' in input && input.exposeAs !== undefined) {
        return {
            id: input.id,
            exposeAs: input.exposeAs,
            setup: input.setup,
            dispose: input.dispose
                ? (instance, ctx) => input.dispose(instance, ctx)
                : undefined
        };
    }
    return {
        id: input.id,
        setup: input.setup,
        dispose: input.dispose
            ? (_instance, ctx) => input.dispose(ctx)
            : undefined
    };
}
export async function writeRandomPadMax16(message) {
    const padLength = (randomBytes(1)[0] & 0x0f) + 1;
    const out = new Uint8Array(message.length + padLength);
    out.set(message, 0);
    out.fill(padLength, message.length);
    return out;
}
export function unpadPkcs7(bytes) {
    if (bytes.length === 0) {
        throw new Error('unpadPkcs7 given empty bytes');
    }
    const padLength = bytes[bytes.length - 1];
    if (padLength > bytes.length) {
        throw new Error('unpadPkcs7 pad length exceeds input');
    }
    return bytes.subarray(0, bytes.length - padLength);
}
