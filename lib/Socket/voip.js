// VoIP Trina (tahap 3-4+6 porting playcall zapo -> TrinaBaileysV7).
//
// Mesin panggilan adalah vendor @zapo-js/voip + @zapo-js/voip-media
// (MIT, lihat lib/Voip/LICENSE-zapo.md) di lib/Voip/, dengan shim
// 'zapo-js/*' di lib/Voip/shim/. File ini adapter host-nya: menyediakan
// deps/stores yang diminta mesin voip dari socket Trina yang sama,
// jadi bot cukup satu sesi auth (tidak ada client/pairing kedua).
//
// API permukaan kompatibel pemakaian playcall zapo:
//   sock.voip.acceptCall / leaveCall / endCall / rejectCall / joinCall /
//   startCall / feedLiveAudio / setExternalAudioMode / getLiveBufferMs /
//   getFeedWatermarksMs / getCall / listCalls
//   event sock.ev: voip_call_incoming / voip_call_state /
//                  voip_call_ended / voip_call_error (+ event voip_* lain
//                  diteruskan apa adanya dari mesin)
//
// VoIP opsional dan mati secara default: aktifkan lewat
//   makeWASocket({ voip: { enabled: true } })   atau   { enableVoip: true }
// atau saat runtime: sock.voip.setEnabled(true)
// Opsi mesin: config.voip.{maxConcurrentCalls, logLevel, mlowRed,
// useOriginalRelayPort, useRawUdpTransport, mlowCompanionModel,
// participantAudio}.
//
// Tahap 6 (lazy + guard): mesin voip baru diimpor dinamis saat voip
// diaktifkan; dependensi native (@roamhq/wrtc, libmlow-wasm-fork) juga
// diimpor dinamis oleh mesin sendiri. Gagal muat / error runtime voip
// tidak boleh menjatuhkan socket chat: error diteruskan ke event
// voip_call_error dan stanza <call> jatuh ke handleCall lama.
import { EventEmitter } from 'node:events';
import { getCallStatusFromNode } from '../Utils/index.js';
import { binaryNodeToString, getAllBinaryNodeChildren, getBinaryNodeChild, getBinaryNodeChildren, isLidUser, jidDecode } from '../WABinary/index.js';
export class VoipNotImplementedError extends Error {
    constructor(method) {
        super(`sock.voip.${method} belum diimplementasikan`);
        this.name = 'VoipNotImplementedError';
        this.code = 'VOIP_NOT_IMPLEMENTED';
    }
}
const parseCallNode = (node) => {
    const [infoChild] = getAllBinaryNodeChildren(node);
    if (!infoChild) {
        return null;
    }
    const status = getCallStatusFromNode(infoChild);
    const callId = infoChild.attrs['call-id'];
    const from = infoChild.attrs.from || infoChild.attrs['call-creator'];
    const groupJid = infoChild.attrs['group-jid'];
    const isGroupCall = infoChild.attrs.type === 'group' || !!groupJid;
    const participants = [];
    for (const tag of ['user', 'participant']) {
        for (const child of getBinaryNodeChildren(infoChild, tag)) {
            const jid = child.attrs.jid || child.attrs.from;
            if (jid) {
                participants.push({ jid, state: child.attrs.state });
            }
        }
    }
    const relayNode = getBinaryNodeChild(infoChild, 'relay');
    return {
        callId,
        id: callId,
        status,
        state: status,
        from,
        callCreator: infoChild.attrs['call-creator'],
        callerPn: infoChild.attrs['caller_pn'],
        chatId: node.attrs.from,
        groupJid,
        isGroupCall,
        isGroup: isGroupCall,
        isVideo: !!getBinaryNodeChild(infoChild, 'video'),
        participants,
        hasRelay: !!relayNode,
        date: node.attrs.t ? new Date(+node.attrs.t * 1000) : new Date(),
        rawNode: node,
        infoNode: infoChild
    };
};
// Logger mesin voip berbentuk zapo: (message, context) + child(bindings,
// {level}) + properti level. Logger Trina berbentuk pino: (obj, message).
const makeVoipLogger = (logger, level = 'warn') => {
    const wrap = (lvl) => ({
        level: lvl,
        trace: (msg, ctx) => logger?.trace?.(ctx ?? {}, msg),
        debug: (msg, ctx) => logger?.debug?.(ctx ?? {}, msg),
        info: (msg, ctx) => logger?.info?.(ctx ?? {}, msg),
        warn: (msg, ctx) => logger?.warn?.(ctx ?? {}, msg),
        error: (msg, ctx) => logger?.error?.(ctx ?? {}, msg),
        child: (_bindings, options) => wrap(options?.level ?? lvl)
    });
    return wrap(level);
};
const addressToJid = (address) => {
    const server = address.server || 's.whatsapp.net';
    return address.device
        ? `${address.user}:${address.device}@${server}`
        : `${address.user}@${server}`;
};
export const createVoipController = ({ config, ev, logger, sock }) => {
    let enabled = !!(config?.voip?.enabled ?? config?.enableVoip ?? false);
    const voipOptions = config?.voip ?? {};
    let coordinator = null;
    let loadPromise = null;
    let loadError = null;
    const incomingHandlers = new Map();
    const emitError = (error) => {
        try {
            ev.emit('voip_call_error', error);
        }
        catch { /* listener error tidak boleh menjatuhkan socket */ }
    };
    const buildDeps = () => {
        const { authState, signalRepository } = sock;
        const lidMapping = signalRepository.lidMapping;
        return {
            deps: {
                lowLevelCoordinator: {
                    sendNode: (node) => sock.sendNode(node)
                },
                authClient: {
                    getCurrentCredentials: () => {
                        const creds = authState.creds;
                        if (!creds.me?.id && !creds.me?.lid) {
                            return null;
                        }
                        return {
                            meJid: creds.me?.id,
                            meLid: creds.me?.lid,
                            signedIdentity: creds.account
                        };
                    }
                },
                signalProtocol: {
                    decryptMessage: async (address, { type, ciphertext }) => {
                        const plaintext = await signalRepository.decryptMessage({
                            jid: addressToJid(address),
                            type,
                            ciphertext: Buffer.from(ciphertext)
                        });
                        if (!plaintext) {
                            throw new Error(`decryptMessage tidak menghasilkan plaintext untuk ${addressToJid(address)}`);
                        }
                        return plaintext;
                    },
                    encryptMessagesBatch: async (entries) => Promise.all(entries.map(async (entry) => {
                        const { type, ciphertext } = await signalRepository.encryptMessage({
                            jid: addressToJid(entry.address),
                            data: Buffer.from(entry.plaintext)
                        });
                        return { type, ciphertext };
                    }))
                },
                sessionResolver: {
                    ensureSessionsBatch: async (devices) => {
                        await sock.assertSessions(devices);
                        return devices.map((jid) => {
                            const decoded = jidDecode(jid);
                            return {
                                address: {
                                    user: decoded?.user ?? jid,
                                    server: decoded?.server,
                                    device: decoded?.device ?? 0
                                },
                                session: undefined
                            };
                        });
                    }
                },
                messageDispatch: {
                    syncSignalSession: async (jid) => {
                        await sock.assertSessions([jid]);
                    }
                },
                signalDeviceSync: {
                    syncDeviceList: async (jids) => {
                        const devices = await sock.getUSyncDevices(jids, true, false);
                        return jids.map((jid) => {
                            const decoded = jidDecode(jid);
                            const deviceJids = devices
                                .filter((entry) => entry.user === decoded?.user &&
                                    (entry.server ?? decoded?.server) === decoded?.server)
                                .map((entry) => entry.jid);
                            return { jid, deviceJids: [...new Set(deviceJids)] };
                        });
                    },
                    queryLidsByPhoneJids: async (jids) => Promise.all(jids.map(async (jid) => {
                        const lidJid = await lidMapping.getLIDForPN(jid).catch(() => null);
                        return { jid, lidJid: lidJid ?? undefined };
                    }))
                },
                isMobilePrimary: () => !jidDecode(authState.creds.me?.id ?? '')?.device
            },
            stores: {
                privacyToken: {
                    getByJid: async (jid) => {
                        const storageJid = isLidUser(jid)
                            ? jid
                            : (await lidMapping.getLIDForPN(jid).catch(() => null)) ?? jid;
                        const entry = (await authState.keys.get('tctoken', [storageJid]))?.[storageJid];
                        if (!entry?.token?.length) {
                            return null;
                        }
                        return { tcToken: entry.token, timestamp: entry.timestamp };
                    }
                }
            }
        };
    };
    const ensureLoaded = async () => {
        if (coordinator) {
            return coordinator;
        }
        if (loadError) {
            throw loadError;
        }
        if (!loadPromise) {
            loadPromise = (async () => {
                const { WaVoipCoordinator } = await import('../Voip/voip/WaVoipCoordinator.js');
                const { deps, stores } = buildDeps();
                const client = new EventEmitter();
                const ctx = {
                    deps,
                    stores,
                    logger: makeVoipLogger(logger, voipOptions.logLevel ?? 'warn'),
                    client,
                    emit: (event, payload) => {
                        try {
                            ev.emit(event, payload);
                        }
                        catch (err) {
                            logger?.error?.({ err }, 'voip event listener error');
                        }
                    },
                    registerIncomingHandler: ({ tag, handler }) => {
                        incomingHandlers.set(tag, handler);
                        return () => {
                            if (incomingHandlers.get(tag) === handler) {
                                incomingHandlers.delete(tag);
                            }
                        };
                    }
                };
                coordinator = new WaVoipCoordinator(ctx, {
                    maxConcurrentCalls: voipOptions.maxConcurrentCalls ?? 1,
                    logLevel: voipOptions.logLevel ?? 'warn',
                    mlowRed: voipOptions.mlowRed ?? true,
                    useOriginalRelayPort: voipOptions.useOriginalRelayPort,
                    useRawUdpTransport: voipOptions.useRawUdpTransport,
                    mlowCompanionModel: voipOptions.mlowCompanionModel,
                    participantAudio: voipOptions.participantAudio
                });
                return coordinator;
            })().catch((err) => {
                loadError = err;
                loadPromise = null;
                logger?.error?.({ err }, 'gagal memuat mesin voip; sock.voip nonaktif');
                emitError(err);
                throw err;
            });
        }
        return loadPromise;
    };
    const guard = async (method, fn) => {
        try {
            const coord = await ensureLoaded();
            return await fn(coord);
        }
        catch (err) {
            logger?.error?.({ err }, `sock.voip.${method} gagal`);
            emitError(err);
            throw err;
        }
    };
    const voip = {
        get enabled() {
            return enabled;
        },
        setEnabled(value) {
            enabled = !!value;
            logger?.info?.({ voipEnabled: enabled }, 'sock.voip ' + (enabled ? 'diaktifkan' : 'dinonaktifkan'));
            if (enabled) {
                // Muat mesin di latar; kegagalan tidak menjatuhkan socket.
                ensureLoaded().catch(() => { });
            }
            return enabled;
        },
        get loaded() {
            return !!coordinator;
        },
        async ready() {
            return ensureLoaded();
        },
        getCall(callId) {
            return coordinator?.getCall(callId) ?? null;
        },
        listCalls() {
            return coordinator?.getCalls() ?? [];
        },
        // --- API permukaan (kompatibel pemakaian playcall zapo) ---
        async acceptCall(callId) {
            return guard('acceptCall', (coord) => coord.acceptCall(callId));
        },
        async leaveCall(callId) {
            return guard('leaveCall', (coord) => coord.leaveCall(callId));
        },
        async endCall(callId, reason) {
            return guard('endCall', (coord) => coord.endCall(callId, reason));
        },
        async rejectCall(callId, reason) {
            return guard('rejectCall', (coord) => coord.rejectCall(callId, reason));
        },
        async joinCall(callId) {
            return guard('joinCall', (coord) => coord.joinCall(callId));
        },
        async startCall(options) {
            return guard('startCall', (coord) => coord.startCall(options));
        },
        setExternalAudioMode(callId, value) {
            if (!coordinator) {
                return false;
            }
            try {
                coordinator.setExternalAudioMode(callId, !!value);
                return true;
            }
            catch (err) {
                logger?.error?.({ err }, 'sock.voip.setExternalAudioMode gagal');
                emitError(err);
                return false;
            }
        },
        feedLiveAudio(callId, samples) {
            if (!coordinator) {
                return 0;
            }
            try {
                return coordinator.feedLiveAudio(callId, samples);
            }
            catch (err) {
                logger?.error?.({ err }, 'sock.voip.feedLiveAudio gagal');
                emitError(err);
                return 0;
            }
        },
        getLiveBufferMs(callId) {
            try {
                return coordinator?.getLiveBufferMs(callId) ?? 0;
            }
            catch {
                return 0;
            }
        },
        getFeedWatermarksMs() {
            try {
                return coordinator?.getFeedWatermarksMs() ?? { pauseMs: 120, resumeMs: 60 };
            }
            catch {
                return { pauseMs: 120, resumeMs: 60 };
            }
        },
        dispose() {
            try {
                coordinator?.dispose();
            }
            catch (err) {
                logger?.error?.({ err }, 'sock.voip.dispose gagal');
            }
            coordinator = null;
            loadPromise = null;
            loadError = null;
            incomingHandlers.clear();
        },
        // --- Routing stanza masuk ---
        // Dipanggil messages-recv hanya bila voip aktif. Mengembalikan true
        // bila stanza ditangani mesin voip (mesin yang ack, tepat sekali);
        // false bila pemanggil harus memakai handleCall lama.
        // emitLegacyCall(call) meneruskan event 'call' lama supaya stub
        // missed/group call yang sudah ada tetap berperilaku sama.
        async _handleCallNode(node, { ack, emitLegacyCall } = {}) {
            if (!enabled) {
                return false;
            }
            const parsed = parseCallNode(node);
            if (!parsed || !parsed.callId) {
                return false;
            }
            try {
                await ensureLoaded();
            }
            catch {
                // Mesin gagal muat: jangan telan stanza, jalur lama yang ack.
                return false;
            }
            try {
                if (emitLegacyCall) {
                    await emitLegacyCall(parsed);
                }
                const handler = incomingHandlers.get('call');
                if (!handler) {
                    await ack?.(node).catch(err => logger?.error?.({ err }, 'failed to ack call (voip)'));
                    return true;
                }
                // routeCallStanza di mesin voip yang melakukan ack.
                const handled = await handler(node);
                return handled !== false;
            }
            catch (error) {
                logger?.error?.({ error, node: binaryNodeToString(node) }, 'error in handling call (voip)');
                emitError(error);
                return true;
            }
        },
        async _handleAckNode(node) {
            if (!enabled || node.attrs.class !== 'call') {
                return false;
            }
            try {
                await ensureLoaded();
                const handler = incomingHandlers.get('ack');
                if (!handler) {
                    return false;
                }
                return (await handler(node)) !== false;
            }
            catch (error) {
                logger?.error?.({ error }, 'error in handling call ack (voip)');
                emitError(error);
                return true;
            }
        },
        async _handleReceiptNode(node) {
            if (!enabled) {
                return false;
            }
            try {
                await ensureLoaded();
                const handler = incomingHandlers.get('receipt');
                if (!handler) {
                    return false;
                }
                // routeCallReceipt mengembalikan false untuk receipt non-call
                // (tanpa ack), true untuk receipt call (sudah di-ack di sana).
                return await handler(node);
            }
            catch (error) {
                logger?.error?.({ error }, 'error in handling call receipt (voip)');
                emitError(error);
                return false;
            }
        }
    };
    if (enabled) {
        ensureLoaded().catch(() => { });
    }
    return voip;
};
export default createVoipController;
