// Shim 'zapo-js/transport' untuk mesin voip vendor (lihat ../LICENSE-zapo.md).
// BinaryNode zapo identik bentuknya dengan BinaryNode Baileys:
// { tag, attrs: Record<string,string>, content?: Uint8Array|string|BinaryNode[] }
import { TEXT_DECODER } from './util.js';
const EMPTY = Object.freeze([]);
export function getNodeChildren(node) {
    return Array.isArray(node.content) ? node.content : EMPTY;
}
export function findNodeChild(node, tag) {
    return getNodeChildren(node).find(child => child.tag === tag);
}
export function getFirstNodeChild(node) {
    return getNodeChildren(node)[0];
}
export function getNodeChildrenByTag(node, tag) {
    if (!Array.isArray(node.content)) {
        return EMPTY;
    }
    const matches = node.content.filter(child => child.tag === tag);
    return matches.length ? matches : EMPTY;
}
export function hasNodeChild(node, tag) {
    return findNodeChild(node, tag) !== undefined;
}
export function getNodeTextContent(node) {
    if (!node) {
        return undefined;
    }
    if (node.content instanceof Uint8Array) {
        return TEXT_DECODER.decode(node.content);
    }
    if (typeof node.content === 'string') {
        return node.content;
    }
    return undefined;
}
// Voip hanya memakai kind:'custom' dari kedua builder ini.
export function buildAckNode(input) {
    if (input.kind !== 'custom') {
        throw new Error(`buildAckNode kind '${input.kind}' tidak didukung shim voip Trina`);
    }
    const attrs = { class: input.ackClass, to: input.to };
    if (input.id) {
        attrs.id = input.id;
    }
    if (input.type) {
        attrs.type = input.type;
    }
    if (input.participant) {
        attrs.participant = input.participant;
    }
    if (input.recipient) {
        attrs.recipient = input.recipient;
    }
    if (input.from) {
        attrs.from = input.from;
    }
    if (input.error !== undefined) {
        attrs.error = String(input.error);
    }
    return { tag: 'ack', attrs, content: input.content };
}
export function buildReceiptNode(input) {
    if (input.kind !== 'custom') {
        throw new Error(`buildReceiptNode kind '${input.kind}' tidak didukung shim voip Trina`);
    }
    return { tag: 'receipt', attrs: { ...input.attrs }, content: input.content };
}
