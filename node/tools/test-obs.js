/** Probe a real OBS WebSocket. Usage: node tools/test-obs.js [host:port] [password] */
import { ObsWebSocket } from '../src/obs-websocket.js';

const [hostPort = '127.0.0.1:4455', password = ''] = process.argv.slice(2);
const [host, port] = hostPort.split(':');
const obs = new ObsWebSocket();
try {
    await obs.connect(host, Number(port ?? 4455), password);
    console.log('connected:', obs.version(), `(${obs.connectLatencyMs()} ms)`);
    const scenes = await obs.call('GetSceneList');
    console.log('scenes:', (scenes.scenes ?? []).map((s) => s.sceneName).join(', '));
    console.log('current:', scenes.currentProgramSceneName);
    const stats = await obs.call('GetStats');
    console.log('fps:', stats.activeFps, 'cpu:', stats.cpuUsage);
    obs.close();
} catch (e) {
    obs.close();
    console.error('FAIL:', e.message);
    process.exit(1);
}
