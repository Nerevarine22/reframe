import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
const ffprobe = require('ffprobe-static').path;
const work = await mkdtemp(path.join(tmpdir(), "Reframe-тест John's-"));
after(() => rm(work, { recursive: true, force: true }));
for (const [entry, output] of [['electron/videoJoin.ts', 'join.mjs'], ['src/hud/recording.ts', 'record.mjs'], ['src/editor/timelineTransition.ts', 'transition.mjs']]) {
  await build({ entryPoints: [entry], outfile: path.join(work, output), bundle: true, platform: 'node', format: 'esm' });
}
const { joinVideos, probeVideo } = await import(pathToFileURL(path.join(work, 'join.mjs')));
const { startRecording } = await import(pathToFileURL(path.join(work, 'record.mjs')));
const { transitionRange, drawTimelineTransition } = await import(pathToFileURL(path.join(work, 'transition.mjs')));

test('timeline transitions span both kept sides of a cut and render consistently after seeking', () => {
  const cuts = [{ kind: 'trim', startMs: 1000, endMs: 2000 }, { kind: 'trim', startMs: 1900, endMs: 3000 }];
  const range = transitionRange(3000, 5000, cuts);
  assert.deepEqual(range, { startMs: 700, endMs: 3300 });
  assert.deepEqual(range, transitionRange(1000, 5000, cuts));
  assert.deepEqual(transitionRange(100, 400, []), { startMs: 0, endMs: 400 });
  const frames = [];
  const ctx = { save() {}, restore() {}, fillRect(x, y, w, h) { frames.push([this.fillStyle, this.globalAlpha, x, w]); } };
  for (const [ms, style] of [[3150,'white'], [850,'black'], [3000,'black'], [850,'curtain'], [3150,'curtain']]) {
    ctx.globalAlpha = 1;
    drawTimelineTransition(ctx, [...cuts, { kind: 'transition', transitionStyle: style, ...range }], ms, 100, 80);
  }
  assert.deepEqual(frames, [['#fff', 0.5, 0, 100], ['#000', 0.5, 0, 100], ['#000', 1, 0, 100], ['#000', 1, 50, 50], ['#000', 1, 0, 50]]);
});

function fixture(name, color, size, fps, audio) {
  const output = path.join(work, name);
  const args = ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:r=${fps}:d=1`];
  if (audio) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100:duration=1');
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p');
  if (audio) args.push('-c:a', 'aac');
  args.push(output);
  execFileSync(ffmpeg, args, { windowsHide: true });
  return output;
}
const red = fixture('червоний.mp4', 'red', '320x180', 24, false);
const blue = fixture("blue's.mp4", 'blue', '180x320', 60, true);

function pixel(file, seconds) {
  return execFileSync(ffmpeg, ['-v', 'error', '-ss', String(seconds), '-i', file, '-vf', 'crop=2:2:iw/2:ih/2,scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { windowsHide: true });
}

test('joining mixed sizes/fps and silent + audible clips preserves order, duration, sound and source files', async () => {
  const output = path.join(work, 'joined.mp4');
  const progress = [];
  const info = await joinVideos({ ffmpeg, ffprobe, inputs: [red, blue], output, progress: (p) => progress.push(p) });
  assert.equal(info.width, 320);
  assert.equal(info.height, 180);
  assert.equal(info.audio, true);
  assert.ok(Math.abs(info.durationMs - 2000) < 120, String(info.durationMs));
  const first = pixel(output, 0.3);
  const second = pixel(output, 1.5);
  assert.ok(first[0] > 180 && first[2] < 60, `first pixel ${first}`);
  assert.ok(second[2] > 180 && second[0] < 60, `second pixel ${second}`);
  const samples = execFileSync(ffmpeg, ['-v', 'error', '-ss', '1.3', '-i', output, '-t', '0.2', '-vn', '-f', 's16le', '-ac', '1', 'pipe:1'], { windowsHide: true });
  let peak = 0;
  for (let i = 0; i + 1 < samples.length; i += 2) peak = Math.max(peak, Math.abs(samples.readInt16LE(i)));
  assert.ok(peak > 500, `audio peak ${peak}`);
  assert.equal(progress.at(-1), 100);
  assert.ok((await readdir(work)).includes(path.basename(red)));
  assert.equal((await probeVideo(ffprobe, blue)).width, 180);
});

for (const transition of ['fade', 'fadeblack', 'wipeleft']) {
  test(`renders ${transition} at consecutive joins with continuous audio`, async () => {
    const output = path.join(work, transition + '.mp4');
    const info = await joinVideos({ ffmpeg, ffprobe, inputs: [red, blue, red], output, transition });
    assert.deepEqual(info.overlapsMs, [500, 500]);
    assert.ok(Math.abs(info.durationMs - 2000) < 35, String(info.durationMs));
    assert.ok(pixel(output, 0.1)[0] > 180);
    assert.ok(pixel(output, 1.8)[0] > 180);
    const mid = pixel(output, 0.75);
    if (transition === 'fade') assert.ok(mid[0] > 70 && mid[2] > 70, String(mid));
    if (transition === 'fadeblack') {
      // 0.75 s lies between two frames on a 30 fps timeline.
      const darkest = Math.min(...[0.70, 0.73, 0.76].map(t => Math.max(...pixel(output, t))));
      assert.ok(darkest < 65, String(darkest));
    }
    if (transition === 'wipeleft') {
      assert.ok(pixel(output, 0.6)[0] > 180);
      assert.ok(pixel(output, 0.9)[2] > 180);
    }
    const pcm = execFileSync(ffmpeg, ['-v', 'error', '-i', output, '-vn', '-ac', '1', '-f', 's16le', 'pipe:1']);
    assert.ok(Math.abs(pcm.length / 96000 - 2) < 0.04);
    assert.ok(pcm.subarray(90000, 96000).some(x => x !== 0));
  });
}

test('a very short middle clip shares its frames between both transitions', async () => {
  const output = path.join(work, 'short-middle.mp4');
  const info = await joinVideos({ ffmpeg, ffprobe, inputs: [red, blue, red], output,
    durationsMs: [1000, 200, 1000], transition: 'fade' });
  assert.deepEqual(info.overlapsMs, [100, 100]);
  assert.ok(Math.abs(info.durationMs - 2000) < 35, String(info.durationMs));
  assert.ok(pixel(output, 1)[2] > 180);
});

test('cancellation and corrupt input leave no partial output or temporary folders', async () => {
  const output = path.join(work, 'cancelled.mp4');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(joinVideos({ ffmpeg, ffprobe, inputs: [red, blue], output, signal: controller.signal }));
  const corrupt = path.join(work, 'corrupt.mp4');
  await writeFile(corrupt, 'invalid');
  await assert.rejects(joinVideos({ ffmpeg, ffprobe, inputs: [red, corrupt], output }));
  const names = await readdir(work);
  assert.ok(!names.includes('cancelled.mp4'));
  assert.ok(!names.some((n) => n.startsWith('.join-')));
});

test('webcam clips pad to screen segment boundaries', async () => {
  const output = path.join(work, 'webcam.mp4');
  const info = await joinVideos({ ffmpeg, ffprobe, inputs: [red, blue], output, durationsMs: [1500, 1000] });
  assert.ok(Math.abs(info.durationMs - 2500) < 120, String(info.durationMs));
  assert.ok(pixel(output, 1.3)[0] > 180);
  assert.ok(pixel(output, 1.8)[2] > 180);
});

test('pause really stops capture; resume starts another part; stopping while paused does not add the gap', async () => {
  const originalNow = Date.now;
  let now = 100000;
  Date.now = () => now;
  let running = false;
  let start = 0;
  let count = 0;
  let mergeFails = true;
  const saved = [];
  const states = [];
  globalThis.MediaRecorder = { isTypeSupported: () => true };
  globalThis.window = { api: {
    platform: 'win32',
    setPendingCaptureSource: async () => {},
    ffcapStart: async () => { assert.equal(running, false); running = true; start = now; count++; return { ok: true, width: 320, height: 180 }; },
    ffcapStop: async () => { assert.equal(running, true); running = false; return { filePath: `part-${count}.mp4`, durationMs: now - start, width: 320, height: 180 }; },
    setRecordingPaused: async (state) => states.push(state),
    saveRecordingFromFile: async (filePath, meta) => { const rec = { ...meta, filePath }; saved.push(rec); return rec; },
    joinRecordings: async (parts) => {
      if (mergeFails) { mergeFails = false; throw new Error('temporary encoder failure'); }
      return { ...parts[0], filePath: 'joined.mp4', durationMs: parts.reduce((sum, p) => sum + p.durationMs, 0) };
    }
  } };
  try {
    const handle = await startRecording({ sourceId: 'screen:1', hideCursor: true, withMic: false, withCam: false, withSystemAudio: false });
    now += 2000;
    await handle.pause();
    assert.equal(running, false);
    assert.equal(handle.elapsedMs(), 2000);
    now += 9000;
    assert.equal(handle.elapsedMs(), 2000);
    await handle.resume();
    now += 3000;
    await handle.pause();
    now += 8000;
    await assert.rejects(handle.stop(), /temporary encoder failure/);
    const result = await handle.stop();
    assert.equal(result.completedRecording.durationMs, 5000);
    assert.equal(saved.length, 2);
    assert.equal(count, 2);
    assert.deepEqual(states, [true, false, true]);
    assert.equal(running, false);
  } finally { Date.now = originalNow; }
});
