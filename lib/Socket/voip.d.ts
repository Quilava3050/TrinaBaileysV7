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
    readonly loaded: boolean;
    setEnabled(value: boolean): boolean;
    ready(): Promise<any>;
    getCall(callId: string): any;
    listCalls(): any[];
    acceptCall(callId: string): Promise<any>;
    leaveCall(callId: string): Promise<any>;
    endCall(callId: string, reason?: any): Promise<any>;
    rejectCall(callId: string, reason?: any): Promise<any>;
    joinCall(callId: string): Promise<any>;
    startCall(options: any): Promise<string>;
    feedLiveAudio(callId: string, samples: Float32Array): number;
    setExternalAudioMode(callId: string, value: boolean): boolean;
    getLiveBufferMs(callId?: string): number;
    getFeedWatermarksMs(): {
        pauseMs: number;
        resumeMs: number;
    };
    dispose(): void;
    _handleCallNode(node: any, opts?: {
        ack?: (node: any) => Promise<void>;
        emitLegacyCall?: (call: VoipCallInfo) => Promise<void>;
    }): Promise<boolean>;
    _handleAckNode(node: any): Promise<boolean>;
    _handleReceiptNode(node: any): Promise<boolean>;
}
export declare const createVoipController: ({ config, ev, logger, sock }: {
    config: any;
    ev: any;
    logger: any;
    sock: any;
}) => VoipController;
export default createVoipController;
