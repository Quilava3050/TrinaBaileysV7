export function makeLibSignalRepository(auth: any, logger: any, pnToLIDFunc: any): {
    supportsStatusSessions: boolean;
    decryptGroupMessage({ group, authorJid, msg }: {
        group: any;
        authorJid: any;
        msg: any;
    }): any;
    processSenderKeyDistributionMessage({ item, authorJid }: {
        item: any;
        authorJid: any;
    }): Promise<any>;
    decryptMessage({ jid, type, ciphertext, sessionScope }: {
        jid: any;
        type: any;
        ciphertext: any;
        sessionScope?: 'status';
    }): Promise<any>;
    encryptMessage({ jid, data, sessionScope }: {
        jid: any;
        data: any;
        sessionScope?: 'status';
    }): Promise<any>;
    encryptGroupMessage({ group, meId, data }: {
        group: any;
        meId: any;
        data: any;
    }): Promise<any>;
    getSenderKeyDistributionMessage({ group, meId }: {
        group: any;
        meId: any;
    }): Promise<any>;
    hasSenderKey({ group, meId }: {
        group: any;
        meId: any;
    }): Promise<boolean>;
    getSessionInfo(jid: any, sessionScope?: 'status'): Promise<{
        baseKey: Uint8Array<any>;
        registrationId: number;
    } | null>;
    injectE2ESession({ jid, session, sessionScope }: {
        jid: any;
        session: any;
        sessionScope?: 'status';
    }): Promise<any>;
    jidToSignalProtocolAddress(jid: any): string;
    lidMapping: LIDMappingStore;
    validateSession(jid: any, sessionScope?: 'status'): Promise<{
        exists: boolean;
        reason: string;
    } | {
        exists: boolean;
        reason?: undefined;
    }>;
    deleteSession(jids: any, sessionScope?: 'default' | 'status'): Promise<any>;
    close(): void;
    migrateSession(fromJid: any, toJid: any): Promise<any>;
};
import { LIDMappingStore } from './lid-mapping.js';
