import { defineWaClientPlugin } from '../shim/index.js';
import { WaVoipCoordinator } from './WaVoipCoordinator.js';
/**
 * WaClient plugin that exposes {@link WaVoipCoordinator} at `client.voip`.
 *
 * @example
 * ```ts
 * import { WaClient } from '../shim/index.js'
 * import { voipPlugin } from './index.js'
 *
 * const client = new WaClient({
 *   store,
 *   sessionId: 'main',
 *   plugins: [voipPlugin({ maxConcurrentCalls: 2 })]
 * })
 *
 * client.on('voip_call_incoming', (call) => {
 *   console.log('incoming', call.callId)
 * })
 * ```
 */
export function voipPlugin(options = {}) {
    return defineWaClientPlugin({
        id: './index.js',
        exposeAs: 'voip',
        setup(ctx) {
            return new WaVoipCoordinator(ctx, options);
        },
        dispose(coordinator) {
            coordinator.dispose();
        }
    });
}
