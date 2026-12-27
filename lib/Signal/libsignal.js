import { proto } from '../../WAProto/index.js';
import { createCache } from '../Addon/index.js';
import { ProtocolAddress, SessionBuilder, SessionCipher, SessionRecord } from '../Transport/index.js';
import { generateSignalPubKey } from '../Utils/index.js';
import { isHostedLidUser, isHostedPnUser, isLidUser, isPnUser, jidDecode, transferDevice, WAJIDDomains } from '../WABinary/index.js';
import { SenderKeyName } from './Group/sender-key-name.js';
import { SenderKeyRecord } from './Group/sender-key-record.js';
import { GroupCipher, GroupSessionBuilder, SenderKeyDistributionMessage } from './Group/index.js';
import { LIDMappingStore } from './lid-mapping.js';
/** Extract identity key from PreKeySignalMessage for identity change detection */
function extractIdentityFromPkmsg(ciphertext) {
    try {
        if (!ciphertext || ciphertext.length < 2) {
            return undefined;
        }
        // Version byte check (version 3)
        const version = ciphertext[0];
        if ((version & 0xf) !== 3) {
            return undefined;
        }
        // Parse protobuf (skip version byte)
        const preKeyProto = proto.PreKeySignalMessage.decode(ciphertext.slice(1));
        if (preKeyProto.identityKey?.length === 33) {
            return new Uint8Array(preKeyProto.identityKey);
        }
        return undefined;
    }
    catch {
        return undefined;
    }
}
/** Status publications use their own pairwise ratchet with a peer, stored beside the chat row. */
const statusSessionId = (id) => `${id}_status`;
const sameBytes = (a, b) => !!a && !!b && a.length === b.length && a.every((byte, i) => byte === b[i]);
/** Rows may carry a public key with or without its leading 0x05 type byte. */
const withoutKeyType = (key) => (key?.length === 33 && key[0] === 5 ? key.subarray(1) : key);
/** Extract baseKey + identityKey from a PreKeySignalMessage, for the status handshake fallback. */
function extractPkmsgHandshake(ciphertext) {
    try {
        if (!ciphertext || ciphertext.length < 2 || (ciphertext[0] & 0xf) !== 3) {
            return undefined;
        }
        const preKeyProto = proto.PreKeySignalMessage.decode(ciphertext.slice(1));
        if (!preKeyProto.baseKey?.length || !preKeyProto.identityKey?.length) {
            return undefined;
        }
        return {
            // Buffer, not Uint8Array: SessionRecord.getSession asserts Buffer.
            baseKey: Buffer.from(preKeyProto.baseKey),
            identityKey: new Uint8Array(preKeyProto.identityKey)
        };
    }
    catch {
        return undefined;
    }
}
export function makeLibSignalRepository(auth, logger, pnToLIDFunc) {
    const lidMapping = new LIDMappingStore(auth.keys, logger, pnToLIDFunc);
    const storage = signalStorage(auth, lidMapping);
    // Same identity/pre-key/sender-key stores, separate session rows (`<id>_status`).
    const statusStorage = signalStorage(auth, lidMapping, 'status');
    const storageForScope = (sessionScope) => {
        if (sessionScope !== undefined && sessionScope !== 'status') {
            throw new Error('Unsupported session scope');
        }
        return sessionScope === 'status' ? statusStorage : storage;
    };
    const parsedKeys = auth.keys;
    const migratedSessionCache = createCache({
        ttl: 3 * 24 * 60 * 60 // 3 days
    });
    const ensureSenderKeyAndCreateSkdm = async (group, meId) => {
        const senderName = jidToSignalSenderKeyName(group, meId);
        const senderNameStr = senderName.toString();
        const { [senderNameStr]: senderKey } = await auth.keys.get('sender-key', [senderNameStr]);
        if (!senderKey) {
            await storage.storeSenderKey(senderName, new SenderKeyRecord());
        }
        const skdm = await new GroupSessionBuilder(storage).create(senderName);
        return { senderName, skdm };
    };
    const repository = {
        supportsStatusSessions: true,
        decryptGroupMessage({ group, authorJid, msg }) {
            const senderName = jidToSignalSenderKeyName(group, authorJid);
            const cipher = new GroupCipher(storage, senderName);
            // Use transaction to ensure atomicity
            return parsedKeys.transaction(async () => {
                return cipher.decrypt(msg);
            }, group);
        },
        async processSenderKeyDistributionMessage({ item, authorJid }) {
            const builder = new GroupSessionBuilder(storage);
            if (!item.groupId) {
                throw new Error('Group ID is required for sender key distribution message');
            }
            const senderName = jidToSignalSenderKeyName(item.groupId, authorJid);
            const senderMsg = new SenderKeyDistributionMessage(null, null, null, null, item.axolotlSenderKeyDistributionMessage);
            const senderNameStr = senderName.toString();
            const { [senderNameStr]: senderKey } = await auth.keys.get('sender-key', [senderNameStr]);
            if (!senderKey) {
                await storage.storeSenderKey(senderName, new SenderKeyRecord());
            }
            return parsedKeys.transaction(async () => {
                const { [senderNameStr]: senderKey } = await auth.keys.get('sender-key', [senderNameStr]);
                if (!senderKey) {
                    await storage.storeSenderKey(senderName, new SenderKeyRecord());
                }
                await builder.process(senderName, senderMsg);
            }, item.groupId);
        },
        async decryptMessage({ jid, type, ciphertext, sessionScope }) {
            const scopedStorage = storageForScope(sessionScope);
            const addr = jidToSignalProtocolAddress(jid);
            const session = new SessionCipher(scopedStorage, addr);
            // Extract and save sender's identity key before decryption for identity change detection
            if (type === 'pkmsg') {
                const identityKey = extractIdentityFromPkmsg(ciphertext);
                if (identityKey) {
                    const addrStr = addr.toString();
                    // Identity is shared between the chat and status ratchets;
                    // saveIdentity clears both session rows on a change.
                    const identityChanged = await scopedStorage.saveIdentity(addrStr, identityKey);
                    if (identityChanged) {
                        logger.info({ jid, addr: addrStr }, 'identity key changed or new contact, session will be re-established');
                    }
                }
            }
            async function doDecrypt() {
                try {
                    switch (type) {
                        case 'pkmsg':
                            return await session.decryptPreKeyWhisperMessage(ciphertext);
                        case 'msg':
                            return await session.decryptWhisperMessage(ciphertext);
                    }
                }
                catch (error) {
                    // A sender may mark a status as status-scoped yet build it on the
                    // chat session it already has with us. Its one-time pre-key was
                    // consumed when that chat session began, so the absent status row
                    // cannot open it ('Invalid PreKey ID'). Only that case is
                    // redirected: no status session yet, and a handshake whose base
                    // key + identity match a retained chat session entry.
                    if (sessionScope !== 'status' || type !== 'pkmsg' || !/Invalid PreKey ID/.test(error?.message || '')) {
                        throw error;
                    }
                    const addrStr = addr.toString();
                    if (await statusStorage.loadSession(addrStr)) {
                        throw error;
                    }
                    const handshake = extractPkmsgHandshake(ciphertext);
                    if (!handshake) {
                        throw error;
                    }
                    const chatRecord = await storage.loadSession(addrStr);
                    let chatEntry;
                    try {
                        chatEntry = chatRecord?.getSession(handshake.baseKey);
                    }
                    catch {
                        // e.g. base key is ours: not a chat session we can redirect to
                        throw error;
                    }
                    if (!chatEntry || !sameBytes(withoutKeyType(chatEntry.indexInfo?.remoteIdentityKey), withoutKeyType(handshake.identityKey))) {
                        throw error;
                    }
                    logger.info({ jid, addr: addrStr }, 'decrypting status handshake with the matching chat session');
                    return await new SessionCipher(storage, addr).decryptPreKeyWhisperMessage(ciphertext);
                }
            }
            // If it's not a sync message, we need to ensure atomicity
            // For regular messages, we use a transaction to ensure atomicity
            return parsedKeys.transaction(async () => {
                return await doDecrypt();
            }, jid);
        },
        async encryptMessage({ jid, data, sessionScope }) {
            const addr = jidToSignalProtocolAddress(jid);
            const cipher = new SessionCipher(storageForScope(sessionScope), addr);
            // Use transaction to ensure atomicity
            return parsedKeys.transaction(async () => {
                const { type: sigType, body } = await cipher.encrypt(data);
                const type = sigType === 3 ? 'pkmsg' : 'msg';
                return { type, ciphertext: Buffer.from(body, 'binary') };
            }, jid);
        },
        async encryptGroupMessage({ group, meId, data }) {
            return parsedKeys.transaction(async () => {
                const { senderName, skdm } = await ensureSenderKeyAndCreateSkdm(group, meId);
                const ciphertext = await new GroupCipher(storage, senderName).encrypt(data);
                return { ciphertext, senderKeyDistributionMessage: skdm.serialize() };
            }, group);
        },
        async getSenderKeyDistributionMessage({ group, meId }) {
            return parsedKeys.transaction(async () => {
                const { skdm } = await ensureSenderKeyAndCreateSkdm(group, meId);
                return skdm.serialize();
            }, group);
        },
        async hasSenderKey({ group, meId }) {
            const senderName = jidToSignalSenderKeyName(group, meId).toString();
            const { [senderName]: key } = await auth.keys.get('sender-key', [senderName]);
            return !!key;
        },
        async getSessionInfo(jid, sessionScope) {
            const addr = jidToSignalProtocolAddress(jid).toString();
            const session = (await storageForScope(sessionScope).loadSession(addr));
            if (!session) {
                return null;
            }
            const open = session.getOpenSession?.();
            const baseKey = open?.indexInfo?.baseKey;
            const registrationId = open?.registrationId;
            if (!baseKey || typeof registrationId !== 'number') {
                return null;
            }
            return { baseKey: new Uint8Array(baseKey), registrationId };
        },
        async injectE2ESession({ jid, session, sessionScope }) {
            logger.trace({ jid }, 'injecting E2EE session');
            const cipher = new SessionBuilder(storageForScope(sessionScope), jidToSignalProtocolAddress(jid));
            return parsedKeys.transaction(async () => {
                // libsignal runtime accepts an absent prekey (initOutgoing checks `device.preKey && ...`)
                // but the bundled .d.ts marks it required.
                await cipher.initOutgoing(session);
            }, jid);
        },
        jidToSignalProtocolAddress(jid) {
            return jidToSignalProtocolAddress(jid).toString();
        },
        // Optimized direct access to LID mapping store
        lidMapping,
        async validateSession(jid, sessionScope) {
            try {
                const addr = jidToSignalProtocolAddress(jid);
                const session = await storageForScope(sessionScope).loadSession(addr.toString());
                if (!session) {
                    return { exists: false, reason: 'no session' };
                }
                if (!session.haveOpenSession()) {
                    return { exists: false, reason: 'no open session' };
                }
                return { exists: true };
            }
            catch (error) {
                return { exists: false, reason: 'validation error' };
            }
        },
        async deleteSession(jids, sessionScope) {
            if (!jids.length)
                return;
            if (sessionScope !== undefined && sessionScope !== 'default' && sessionScope !== 'status') {
                throw new Error('Unsupported session deletion scope');
            }
            // Convert JIDs to signal addresses and prepare for bulk deletion.
            // Without a scope both ratchets go: callers reset a device, not one channel.
            const sessionUpdates = {};
            jids.forEach(jid => {
                const addr = jidToSignalProtocolAddress(jid).toString();
                if (sessionScope !== 'status') {
                    sessionUpdates[addr] = null;
                }
                if (sessionScope !== 'default') {
                    sessionUpdates[statusSessionId(addr)] = null;
                }
            });
            // Single transaction for all deletions
            return parsedKeys.transaction(async () => {
                await auth.keys.set({ session: sessionUpdates });
            }, `delete-${jids.length}-sessions`);
        },
        close() {
            migratedSessionCache.flushAll();
            lidMapping.close();
        },
        async migrateSession(fromJid, toJid) {
            // TODO: use usync to handle this entire mess
            if (!fromJid || (!isLidUser(toJid) && !isHostedLidUser(toJid)))
                return { migrated: 0, skipped: 0, total: 0 };
            // Only support PN to LID migration
            if (!isPnUser(fromJid) && !isHostedPnUser(fromJid)) {
                return { migrated: 0, skipped: 0, total: 1 };
            }
            const { user } = jidDecode(fromJid);
            logger.debug({ fromJid }, 'bulk device migration - loading all user devices');
            // Get user's device list from storage
            const { [user]: userDevices } = await parsedKeys.get('device-list', [user]);
            if (!userDevices) {
                return { migrated: 0, skipped: 0, total: 0 };
            }
            const { device: fromDevice } = jidDecode(fromJid);
            const fromDeviceStr = fromDevice?.toString() || '0';
            if (!userDevices.includes(fromDeviceStr)) {
                userDevices.push(fromDeviceStr);
            }
            // Filter out cached devices before database fetch
            const uncachedDevices = userDevices.filter(device => {
                const deviceKey = `${user}.${device}`;
                return !migratedSessionCache.has(deviceKey);
            });
            // Bulk check session existence only for uncached devices
            // The status ratchet is a separate row and moves with its chat row,
            // so a device with only a status session still counts.
            const deviceSessionKeys = uncachedDevices.flatMap(device => [`${user}.${device}`, statusSessionId(`${user}.${device}`)]);
            const existingSessions = await parsedKeys.get('session', deviceSessionKeys);
            // Step 3: Convert existing sessions to JIDs (only migrate sessions that exist)
            const deviceJids = [];
            for (const [sessionKey, sessionData] of Object.entries(existingSessions)) {
                if (sessionData) {
                    // Session exists in storage
                    const deviceStr = sessionKey.split('.')[1];
                    if (!deviceStr)
                        continue;
                    const deviceNum = parseInt(deviceStr);
                    let jid = deviceNum === 0 ? `${user}@s.whatsapp.net` : `${user}:${deviceNum}@s.whatsapp.net`;
                    if (deviceNum === 99) {
                        jid = `${user}:99@hosted`;
                    }
                    if (!deviceJids.includes(jid)) {
                        deviceJids.push(jid);
                    }
                }
            }
            logger.debug({
                fromJid,
                totalDevices: userDevices.length,
                devicesWithSessions: deviceJids.length,
                devices: deviceJids
            }, 'bulk device migration complete - all user devices processed');
            // Single transaction for all migrations
            return parsedKeys.transaction(async () => {
                const migrationOps = deviceJids.map(jid => {
                    const lidWithDevice = transferDevice(jid, toJid);
                    const fromDecoded = jidDecode(jid);
                    const toDecoded = jidDecode(lidWithDevice);
                    return {
                        fromJid: jid,
                        toJid: lidWithDevice,
                        pnUser: fromDecoded.user,
                        lidUser: toDecoded.user,
                        deviceId: fromDecoded.device || 0,
                        fromAddr: jidToSignalProtocolAddress(jid),
                        toAddr: jidToSignalProtocolAddress(lidWithDevice)
                    };
                });
                const totalOps = migrationOps.length;
                let migratedCount = 0;
                // Bulk fetch PN chat+status rows and the LID targets they would move to
                const rowIds = migrationOps.flatMap(op => {
                    const pn = op.fromAddr.toString();
                    const lid = op.toAddr.toString();
                    return [pn, statusSessionId(pn), lid, statusSessionId(lid)];
                });
                const pnSessions = await parsedKeys.get('session', Array.from(new Set(rowIds)));
                // Prepare bulk session updates (PN → LID migration + deletion)
                const sessionUpdates = {};
                for (const op of migrationOps) {
                    const pnAddrStr = op.fromAddr.toString();
                    const lidAddrStr = op.toAddr.toString();
                    let migratedDevice = false;
                    for (const rowId of [(id) => id, statusSessionId]) {
                        const pnSession = pnSessions[rowId(pnAddrStr)];
                        if (!pnSession) {
                            continue;
                        }
                        const fromSession = SessionRecord.deserialize(pnSession);
                        if (!fromSession.haveOpenSession()) {
                            continue;
                        }
                        // A live LID row takes precedence; never overwrite it.
                        const targetSession = pnSessions[rowId(lidAddrStr)];
                        if (targetSession && SessionRecord.deserialize(targetSession).haveOpenSession()) {
                            continue;
                        }
                        // Queue for bulk update: copy to LID, delete from PN
                        sessionUpdates[rowId(lidAddrStr)] = fromSession.serialize();
                        sessionUpdates[rowId(pnAddrStr)] = null;
                        migratedDevice = true;
                    }
                    // Counted per device, so a chat and a status row of one device count once.
                    if (migratedDevice) {
                        migratedCount++;
                    }
                }
                // Single bulk session update for all migrations
                if (Object.keys(sessionUpdates).length > 0) {
                    await parsedKeys.set({ session: sessionUpdates });
                    logger.debug({ migratedSessions: migratedCount }, 'bulk session migration complete');
                    // Cache device-level migrations
                    for (const op of migrationOps) {
                        if (sessionUpdates[op.toAddr.toString()] || sessionUpdates[statusSessionId(op.toAddr.toString())]) {
                            const deviceKey = `${op.pnUser}.${op.deviceId}`;
                            migratedSessionCache.set(deviceKey, true);
                        }
                    }
                }
                const skippedCount = totalOps - migratedCount;
                return { migrated: migratedCount, skipped: skippedCount, total: totalOps };
            }, `migrate-${deviceJids.length}-sessions-${jidDecode(toJid)?.user}`);
        }
    };
    return repository;
}
const jidToSignalProtocolAddress = (jid) => {
    const decoded = jidDecode(jid);
    const { user, device, server, domainType } = decoded;
    if (!user) {
        throw new Error(`JID decoded but user is empty: "${jid}" -> user: "${user}", server: "${server}", device: ${device}`);
    }
    const signalUser = domainType !== WAJIDDomains.WHATSAPP ? `${user}_${domainType}` : user;
    const finalDevice = device || 0;
    if (device === 99 && decoded.server !== 'hosted' && decoded.server !== 'hosted.lid') {
        throw new Error('Unexpected non-hosted device JID with device 99. This ID seems invalid. ID:' + jid);
    }
    return new ProtocolAddress(signalUser, finalDevice);
};
const jidToSignalSenderKeyName = (group, user) => {
    return new SenderKeyName(group, jidToSignalProtocolAddress(user));
};
function signalStorage({ creds, keys }, lidMapping, scope) {
    // The chat and status ratchets with one peer share its identity key and
    // pre-keys. `scope` only selects which session row load/store touch:
    // chat rows keep their historical id, status rows live beside them.
    const sessionRowId = scope === 'status' ? statusSessionId : (id) => id;
    // Shared function to resolve PN signal address to LID if mapping exists
    const resolveLIDSignalAddress = async (id) => {
        if (id.includes('.')) {
            const [deviceId, device] = id.split('.');
            const [user, domainType_] = deviceId.split('_');
            const domainType = parseInt(domainType_ || '0');
            if (domainType === WAJIDDomains.LID || domainType === WAJIDDomains.HOSTED_LID)
                return id;
            const pnJid = `${user}${device !== '0' ? `:${device}` : ''}@${domainType === WAJIDDomains.HOSTED ? 'hosted' : 's.whatsapp.net'}`;
            const lidForPN = await lidMapping.getLIDForPN(pnJid);
            if (lidForPN) {
                const lidAddr = jidToSignalProtocolAddress(lidForPN);
                return lidAddr.toString();
            }
        }
        return id;
    };
    return {
        loadSession: async (id) => {
            try {
                const wireJid = sessionRowId(await resolveLIDSignalAddress(id));
                const { [wireJid]: sess } = await keys.get('session', [wireJid]);
                if (sess) {
                    return SessionRecord.deserialize(sess);
                }
            }
            catch (e) {
                return null;
            }
            return null;
        },
        storeSession: async (id, session) => {
            const wireJid = sessionRowId(await resolveLIDSignalAddress(id));
            await keys.set({ session: { [wireJid]: session.serialize() } });
        },
        isTrustedIdentity: () => {
            return true; // TOFU - Trust on First Use (same as WhatsApp Web)
        },
        loadIdentityKey: async (id) => {
            const wireJid = await resolveLIDSignalAddress(id);
            const { [wireJid]: key } = await keys.get('identity-key', [wireJid]);
            return key || undefined;
        },
        saveIdentity: async (id, identityKey) => {
            const wireJid = await resolveLIDSignalAddress(id);
            const { [wireJid]: existingKey } = await keys.get('identity-key', [wireJid]);
            const keysMatch = existingKey?.length === identityKey.length && existingKey.every((byte, i) => byte === identityKey[i]);
            if (existingKey && !keysMatch) {
                // Identity changed - clear BOTH ratchets (chat + status share the
                // identity) and update the key, whichever scope saw the change.
                await keys.set({
                    session: { [wireJid]: null, [statusSessionId(wireJid)]: null },
                    'identity-key': { [wireJid]: identityKey }
                });
                return true;
            }
            if (!existingKey) {
                // New contact - Trust on First Use (TOFU)
                await keys.set({ 'identity-key': { [wireJid]: identityKey } });
                return true;
            }
            return false;
        },
        loadPreKey: async (id) => {
            const keyId = id.toString();
            const { [keyId]: key } = await keys.get('pre-key', [keyId]);
            if (key) {
                return {
                    privKey: Buffer.from(key.private),
                    pubKey: Buffer.from(key.public)
                };
            }
        },
        removePreKey: (id) => keys.set({ 'pre-key': { [id]: null } }),
        loadSignedPreKey: () => {
            const key = creds.signedPreKey;
            return {
                privKey: Buffer.from(key.keyPair.private),
                pubKey: Buffer.from(key.keyPair.public)
            };
        },
        loadSenderKey: async (senderKeyName) => {
            const keyId = senderKeyName.toString();
            const { [keyId]: key } = await keys.get('sender-key', [keyId]);
            if (key) {
                return SenderKeyRecord.deserialize(key);
            }
            return new SenderKeyRecord();
        },
        storeSenderKey: async (senderKeyName, key) => {
            const keyId = senderKeyName.toString();
            const serialized = JSON.stringify(key.serialize());
            await keys.set({ 'sender-key': { [keyId]: Buffer.from(serialized, 'utf-8') } });
        },
        getOurRegistrationId: () => creds.registrationId,
        getOurIdentity: () => {
            const { signedIdentityKey } = creds;
            return {
                privKey: Buffer.from(signedIdentityKey.private),
                pubKey: Buffer.from(generateSignalPubKey(signedIdentityKey.public))
            };
        }
    };
}
