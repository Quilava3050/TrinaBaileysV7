// Kerangka VoIP Trina (tahap 2 porting playcall zapo -> TrinaBaileysV7).
//
// Tujuan tahap ini cuma permukaan API + routing stanza <call>:
//   sock.voip.acceptCall / leaveCall / feedLiveAudio /
//   setExternalAudioMode / getLiveBufferMs / getFeedWatermarksMs
//   event sock.ev: voip_call_incoming / voip_call_state /
//                  voip_call_ended / voip_call_error
//
// Signaling, crypto call key, dan media (SRTP/relay/MLow) BELUM diporting;
// itu tahap 3-4. Method yang butuh itu masih stub dan melempar
// VoipNotImplementedError yang jelas, bukan diam-diam gagal.
//
// VoIP opsional dan mati secara default: aktifkan lewat
//   makeWASocket({ voip: { enabled: true } })   atau   { enableVoip: true }
// atau saat runtime: sock.voip.setEnabled(true)
// Selama nonaktif, stanza <call> tetap ditangani handleCall lama persis
// seperti sebelumnya (event 'call', rejectCall, ack sekali).
import { getCallStatusFromNode } from '../Utils/index.js';
import { binaryNodeToString, getAllBinaryNodeChildren, getBinaryNodeChild, getBinaryNodeChildren } from '../WABinary/index.js';
export class VoipNotImplementedError extends Error {
    constructor(method) {
        super(`sock.voip.${method} belum diimplementasikan (kerangka tahap 2; signaling/media tahap 3-4)`);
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
    // Peserta: node <user jid="..."> / <participant ...> di dalam offer,
    // bentuknya bervariasi; kumpulkan best-effort untuk tahap signaling.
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
export const createVoipController = ({ config, ev, logger }) => {
    let enabled = !!(config?.voip?.enabled ?? config?.enableVoip ?? false);
    const calls = new Map();
    const externalAudio = new Map();
    const emitError = (callId, error) => {
        try {
            ev.emit('voip_call_error', { callId, error });
        }
        catch { /* listener error tidak boleh menjatuhkan socket */ }
    };
    const notImplemented = (method, callId) => {
        const error = new VoipNotImplementedError(method);
        emitError(callId, error);
        throw error;
    };
    const voip = {
        get enabled() {
            return enabled;
        },
        setEnabled(value) {
            enabled = !!value;
            logger?.info?.({ voipEnabled: enabled }, 'sock.voip ' + (enabled ? 'diaktifkan' : 'dinonaktifkan'));
            return enabled;
        },
        getCall(callId) {
            return calls.get(callId);
        },
        listCalls() {
            return [...calls.values()];
        },
        // --- API permukaan (kompatibel pemakaian playcall zapo) ---
        async acceptCall(callId) {
            return notImplemented('acceptCall', callId);
        },
        async leaveCall(callId) {
            return notImplemented('leaveCall', callId);
        },
        feedLiveAudio(callId, _samples) {
            return notImplemented('feedLiveAudio', callId);
        },
        setExternalAudioMode(callId, value) {
            // Kerangka: catat flag saja. Toggle off->on nanti dipakai
            // membersihkan buffer media saat skip/ganti lagu (tahap 4).
            externalAudio.set(callId, !!value);
            return true;
        },
        getExternalAudioMode(callId) {
            return !!externalAudio.get(callId);
        },
        getLiveBufferMs(_callId) {
            return 0;
        },
        getFeedWatermarksMs() {
            return { pauseMs: 4000, resumeMs: 1500 };
        },
        // --- Routing stanza <call> ---
        // Dipanggil messages-recv hanya bila voip aktif. Mengembalikan true
        // bila stanza ditangani di sini (ack dilakukan tepat sekali di sini),
        // false bila pemanggil harus memakai handleCall lama.
        // emitLegacyCall(call) meneruskan event 'call' lama supaya stub
        // missed/group call yang sudah ada tetap berperilaku sama.
        async _handleCallNode(node, { ack, emitLegacyCall } = {}) {
            if (!enabled) {
                return false;
            }
            let acked = false;
            const ackOnce = async () => {
                if (!acked && ack) {
                    acked = true;
                    await ack(node).catch(err => logger?.error?.({ err }, 'failed to ack call (voip)'));
                }
            };
            try {
                const call = parseCallNode(node);
                if (!call || !call.callId) {
                    // Bentuk tidak dikenal: serahkan ke jalur lama, jangan ack di sini.
                    return false;
                }
                const existing = calls.get(call.callId);
                const merged = { ...existing, ...call };
                if (call.status === 'offer') {
                    calls.set(call.callId, merged);
                    ev.emit('voip_call_incoming', merged);
                }
                else if (call.status === 'terminate' || call.status === 'reject' || call.status === 'timeout') {
                    calls.delete(call.callId);
                    externalAudio.delete(call.callId);
                    ev.emit('voip_call_ended', merged);
                }
                else {
                    calls.set(call.callId, merged);
                    ev.emit('voip_call_state', merged);
                }
                if (emitLegacyCall) {
                    await emitLegacyCall(merged);
                }
                await ackOnce();
                return true;
            }
            catch (error) {
                logger?.error?.({ error, node: binaryNodeToString(node) }, 'error in handling call (voip)');
                emitError(undefined, error);
                await ackOnce();
                return true;
            }
        }
    };
    return voip;
};
export default createVoipController;
