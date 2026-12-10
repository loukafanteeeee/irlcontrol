/**
 * IRLControl — fake obs-websocket 5.x server (Node.js, `ws` library).
 *
 * Implements the FULL request set the IRLControl panel uses, with live
 * simulated state, so the panel dashboard comes completely alive:
 *   GetVersion, GetSceneList, GetSceneItemList, GetStats, GetStreamStatus,
 *   GetRecordStatus, GetInputList, GetInputMute, SetInputMute,
 *   SetCurrentProgramScene, StartStream, StopStream,
 *   StartRecord, StopRecord, PauseRecord, ResumeRecord,
 *   SaveSourceScreenshot (works with AND without imageFilePath)
 *
 * Usage:
 *   npm install
 *   node server.js [port] [password]
 *
 * Then in IRLControl -> Settings -> OBS WebSocket:
 *   host 127.0.0.1 (if this runs beside the panel server) port [port]
 *   password [password]
 */
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.argv[2] || '44550', 10);
const PASSWORD = process.argv[3] || '';
const VERSION = 'fake-node 31.0.2 (obs-websocket 5.5.1 fake)';

// ---------------------------------------------------------------- state
const state = {
  currentScene: 'Ingest',
  scenes: ['Ingest', 'Ingest Low-bitrate', 'Ingest Offline', 'Second Ingest', 'BRB', 'Starting Soon'],
  streaming: true,
  recording: false,
  recordPaused: false,
  streamStartedAt: Date.now() - 754_000,
  bytes: 2_100_000_000,
  skipped: 3,
  bitrateKbps: 3400,
  mutes: { 'Mic Main': false, 'Mic Second': true, 'Desktop Audio': false },
};

const INPUTS = ['Mic Main', 'Mic Second', 'Desktop Audio'];

const sceneItems = {
  Ingest: [
    { name: 'USB Capture (demo)', type: 'input', kind: 'dshow_input', visible: true },
    { name: 'Mic Main (demo)', type: 'input', kind: 'wasapi_input_capture', visible: true },
    { name: 'Overlay (demo)', type: 'input', kind: 'browser_source', visible: true },
  ],
  BRB: [
    { name: 'BRB image (demo)', type: 'input', kind: 'image_source', visible: true },
    { name: 'Music (demo)', type: 'input', kind: 'wasapi_output_capture', visible: true },
  ],
};

// ---------------------------------------------------------------- images
let liveJpeg = null;
let offJpeg = null;
function jpeg(live) {
  try {
    if (liveJpeg === null) {
      liveJpeg = fs.readFileSync(path.join(__dirname, 'preview_live.jpg'));
      offJpeg = fs.readFileSync(path.join(__dirname, 'preview_off.jpg'));
    }
    return (live ? liveJpeg : offJpeg).toString('base64');
  } catch {
    // tiny 1x1 jpeg fallback if frame files are missing
    return '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwcJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPDs0NDX/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAX/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABmX/9k=';
  }
}

// ---------------------------------------------------------------- helpers
function timecode(ms) {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60]
    .map((x) => String(x).padStart(2, '0')).join(':');
}

function handle(type, req) {
  switch (type) {
    case 'GetVersion':
      return { obsVersion: VERSION, obsWebSocketVersion: 'fake-node/1.0' };
    case 'GetSceneList':
      return {
        scenes: state.scenes.map((n, i) => ({ sceneIndex: i, sceneName: n })),
        currentProgramSceneName: state.currentScene,
        currentProgramSceneUuid: 'fake',
      };
    case 'GetSceneItemList':
      return {
        sceneItems: (sceneItems[req.sceneName] || [
          { sourceName: 'Color source (demo)', sourceType: 'input', inputKind: 'color_source_v2', sceneItemEnabled: true },
        ]).map((i) => ({
          sourceName: i.name, sourceType: i.type, inputKind: i.kind, sceneItemEnabled: i.visible,
        })),
      };
    case 'SetCurrentProgramScene':
      if (state.scenes.includes(req.sceneName)) state.currentScene = req.sceneName;
      return {};
    case 'GetStats':
      return {
        cpuUsage: 12 + Math.random() * 6,
        memoryUsage: 820 + Math.random() * 60,
        activeFps: state.streaming ? 60.0 : 0.0,
        outputSkippedFrames: state.skipped,
        outputCongestion: 0.01,
        availableDiskSpace: 240_000_000_000,
      };
    case 'GetStreamStatus':
      return {
        outputActive: state.streaming,
        outputReconnecting: false,
        outputCongestion: 0.01,
        outputTimecode: state.streaming ? timecode(Date.now() - state.streamStartedAt) : '00:00:00',
        outputDuration: state.streaming ? Date.now() - state.streamStartedAt : 0,
        outputBytes: state.bytes,
        outputSkippedFrames: state.skipped,
      };
    case 'GetRecordStatus':
      return { outputActive: state.recording, outputPaused: state.recordPaused, outputTimecode: '00:00:00' };
    case 'GetInputList':
      return { inputs: INPUTS.map((n) => ({ inputName: n, inputKind: 'wasapi_input_capture' })) };
    case 'GetInputMute':
      return { inputMuted: !!state.mutes[req.inputName], inputName: req.inputName };
    case 'SetInputMute':
      state.mutes[req.inputName] = !!req.inputMuted;
      return { inputMuted: !!req.inputMuted };
    case 'StartStream':
      if (!state.streaming) {
        state.streaming = true;
        state.streamStartedAt = Date.now();
        state.bytes = 0;
      }
      return {};
    case 'StopStream':
      state.streaming = false;
      return {};
    case 'StartRecord':
      state.recording = true; state.recordPaused = false;
      return {};
    case 'StopRecord':
      state.recording = false; state.recordPaused = false;
      return {};
    case 'PauseRecord':
      state.recordPaused = true;
      return {};
    case 'ResumeRecord':
      state.recordPaused = false;
      return {};
    case 'SaveSourceScreenshot': {
      const live = state.streaming;
      const b64 = jpeg(live);
      const out = { imageData: `data:image/jpeg;base64,${b64}` };
      if (req.imageFilePath) out.imageFilePath = req.imageFilePath;
      return out;
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------- server
const wss = new WebSocket.Server({ host: '0.0.0.0', port: PORT }, () => {
  console.log(`fake obs-websocket listening on 0.0.0.0:${PORT} (password: ${PASSWORD ? 'yes' : 'NO'})`);
});

wss.on('connection', (ws) => {
  console.log('client connected');
  const salt = crypto.randomBytes(8).toString('hex');
  const challenge = crypto.randomBytes(8).toString('hex');

  // hello
  ws.send(JSON.stringify({
    op: 0,
    d: {
      obsWebSocketVersion: 'fake-node/1.0',
      rpcVersion: 1,
      ...(PASSWORD ? { authentication: { challenge, salt } } : {}),
    },
  }));

  let identified = false;

  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    const op = msg.op;

    if (op === 1 && !identified) { // Identify
      let ok = true;
      if (PASSWORD) {
        const secret = crypto.createHash('sha256').update(PASSWORD + salt).digest('base64');
        const expected = crypto.createHash('sha256').update(secret + challenge).digest('base64');
        ok = msg.d && msg.d.authentication === expected;
      }
      if (!ok) {
        console.log('auth FAILED — closing with 4006');
        ws.close(4006, 'authentication failed');
        return;
      }
      identified = true;
      console.log('identified');
      ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
      return;
    }

    if (op !== 6 || !identified) return;
    const { requestType, requestId, requestData } = msg.d || {};

    // simulate live counter drift
    if (state.streaming) {
      state.bytes += Math.round((state.bitrateKbps * 1000) / 8 * 0.5);
      state.bitrateKbps = Math.max(2800, Math.min(4300, state.bitrateKbps + (Math.random() * 280 - 140)));
    }

    const responseData = handle(requestType, requestData || {}) || undefined;
    const ok = responseData !== undefined;
    ws.send(JSON.stringify({
      op: 7,
      d: {
        requestType,
        requestId,
        requestStatus: { result: ok, code: ok ? 100 : 300, comment: ok ? undefined : 'not implemented by the fake' },
        ...(ok ? { responseData } : {}),
      },
    }));
  });

  ws.on('close', () => console.log('client disconnected'));
  ws.on('error', () => {});
});
