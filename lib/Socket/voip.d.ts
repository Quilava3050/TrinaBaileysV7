export declare class VoipNotImplementedError extends Error {
    code: string;
    constructor(method: string);
}
export interface VoipCallInfo {
    callId: string;
    id: string;
    status: string;
    state: string;
    from?: string;
    callCreator?: string;
    callerPn?: string;
    chatId?: string;
    groupJid?: string;
    isGroupCall: boolean;
    isGroup: boolean;
    isVideo: boolean;
    participants: {
        jid: string;
        state?: string;
    }[];
    hasRelay: boolean;
    date: Date;
    rawNode: any;
    infoNode: any;
}
export interface VoipController {
    readonly enabled: boolean;
    setEnabled(value: boolean): boolean;
    getCall(callId: string): VoipCallInfo | undefined;
    listCalls(): VoipCallInfo[];
    acceptCall(callId: string): Promise<never>;
    leaveCall(callId: string): Promise<never>;
    feedLiveAudio(callId: string, samples: Float32Array): never;
    setExternalAudioMode(callId: string, value: boolean): boolean;
    getExternalAudioMode(callId: string): boolean;
    getLiveBufferMs(callId?: string): number;
    getFeedWatermarksMs(): {
        pauseMs: number;
        resumeMs: number;
    };
    _handleCallNode(node: any, opts?: {
        ack?: (node: any) => Promise<void>;
        emitLegacyCall?: (call: VoipCallInfo) => Promise<void>;
    }): Promise<boolean>;
}
export declare const createVoipController: ({ config, ev, logger }: {
    config: any;
    ev: any;
    logger: any;
}) => VoipController;
export default createVoipController;
