// Shim 'zapo-js/proto' untuk mesin voip vendor (lihat ../LICENSE-zapo.md).
// Voip hanya memakai proto.Message (call.callKey) dan
// proto.ADVSignedDeviceIdentity; keduanya ada di WAProto Trina dengan
// wire-format yang sama.
import { proto as waProto } from '../../../WAProto/index.js';
export const proto = {
    Message: waProto.Message,
    ADVSignedDeviceIdentity: waProto.ADVSignedDeviceIdentity
};
