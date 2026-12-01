import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { joinTransitions, overlapFrames, type JoinTransition } from '../src/shared/joinTransition';

export type VideoInfo = { width: number; height: number; durationMs: number; audio: boolean };
export type JoinOptions = {
  ffmpeg: string;
  ffprobe: string;
  inputs: string[];
  output: string;
  durationsMs?: number[];
  transition?: JoinTransition;
  signal?: AbortSignal;
  progress?: (percent: number) => void;
};

function run(bin: string, args: string[], signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true, signal, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (data) => { stdout += data; });
    proc.stderr.on('data', (data) => { stderr = (stderr + data).slice(-12000); });
    proc.once('error', reject);
    proc.once('close', (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr || `Video encoder exited (${code})`)));
  });
}

export async function probeVideo(ffprobe: string, file: string, signal?: AbortSignal): Promise<VideoInfo> {
  const data = JSON.parse(await run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], signal));
  const video = data.streams?.find((s: { codec_type: string; disposition?: { attached_pic?: number } }) =>
    s.codec_type === 'video' && !s.disposition?.attached_pic);
  const duration = Number(video?.duration || data.format?.duration);
  if (!video?.width || !video?.height || !Number.isFinite(duration) || duration <= 0) {
    throw new Error(`Не вдалося прочитати відео: ${path.basename(file)}`);
  }
  const rotation = Math.abs(Number(video.side_data_list?.find((s: { rotation?: number }) => s.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0)) % 180;
  return {
    width: rotation === 90 ? video.height : video.width,
    height: rotation === 90 ? video.width : video.height,
    durationMs: duration * 1000,
    audio: data.streams.some((s: { codec_type: string }) => s.codec_type === 'audio')
  };
}

// Normalize one clip at a time, keeping memory bounded even for hours of 4K
// footage. Silent clips get a silent audio track, so later clips retain sound.
export async function joinVideos(opts: JoinOptions): Promise<VideoInfo & { segmentDurationsMs: number[]; overlapsMs: number[] }> {
  if (opts.inputs.length < 1) throw new Error('Оберіть відео для об’єднання.');
  const transition = opts.transition ?? 'cut';
  if (!Object.hasOwn(joinTransitions, transition)) throw new Error('Невідомий перехід.');
  const blend = transition !== 'cut' && opts.inputs.length > 1;
  const work = await fs.mkdtemp(path.join(path.dirname(opts.output), '.join-'));
  try {
    const infos: VideoInfo[] = [];
    for (const input of opts.inputs) infos.push(await probeVideo(opts.ffprobe, input, opts.signal));
    const width = Math.max(2, Math.ceil(infos[0].width / 2) * 2);
    const height = Math.max(2, Math.ceil(infos[0].height / 2) * 2);
    const segmentDurationsMs: number[] = [];
    for (let i = 0; i < opts.inputs.length; i++) {
      const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', opts.inputs[i]];
      if (!infos[i].audio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
      args.push('-map', '0:v:0', '-map', infos[i].audio ? '0:a:0' : '1:a:0',
        '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=${(opts.durationsMs?.[i] ?? 0) / 1000}`,
        '-af', 'aresample=48000:async=1:first_pts=0,apad',
        '-t', ((opts.durationsMs?.[i] ?? infos[i].durationMs) / 1000).toFixed(6),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-threads', '4',
        '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2',
        '-video_track_timescale', '90000', path.join(work, `${i}.mp4`));
      await run(opts.ffmpeg, args, opts.signal);
      segmentDurationsMs.push((await probeVideo(opts.ffprobe, path.join(work, `${i}.mp4`), opts.signal)).durationMs);
      opts.progress?.(Math.round(((i + 1) / (opts.inputs.length + 1)) * (blend ? 50 : 100)));
    }
    const overlaps = segmentDurationsMs.slice(1).map((ms, i) => blend ? overlapFrames(segmentDurationsMs[i], ms) : 0);
    const entries: string[] = [];
    for (let i = 0; i < opts.inputs.length; i++) {
      if (!blend) {
        entries.push(`file '${i}.mp4'\nduration ${(segmentDurationsMs[i] / 1000).toFixed(6)}`);
        continue;
      }
      // Each piece owns its outgoing overlap. Only two decoders are needed,
      // and adding more clips never re-encodes an already rendered transition.
      const start = overlaps[i-1] ?? 0;
      const end = Math.round(segmentDurationsMs[i] * 30 / 1000);
      const overlap = overlaps[i] ?? 0;
      const frames = end - start;
      const args = ['-y', '-v', 'error', '-filter_complex_threads', '2', '-i', path.join(work, `${i}.mp4`)];
      const video = (n: number, from: number, to: number) =>
        `[${n}:v]trim=start_frame=${from}:end_frame=${to},settb=1/30,setpts=N`;
      const audio = (n: number, from: number, to: number) =>
        `[${n}:a]apad,atrim=start_sample=${from * 1600}:end_sample=${to * 1600},asetpts=PTS-STARTPTS`;
      let graph = `${video(0, start, end)}[v];${audio(0, start, end)}[a]`;
      if (overlap) {
        args.push('-i', path.join(work, `${i+1}.mp4`));
        graph = `${video(0, start, end)}[v0];${video(1, 0, overlap)}[v1];` +
          `[v0][v1]xfade=transition=${transition}:duration=${overlap/30}:offset=${(frames-overlap)/30}[v];` +
          `${audio(0, start, end)}[a0];${audio(1, 0, overlap)}[a1];[a0][a1]acrossfade=ns=${overlap*1600}[a]`;
      }
      const file = `piece-${i}.mov`;
      await run(opts.ffmpeg, [...args, '-filter_complex', graph, '-map', '[v]', '-map', '[a]',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '18', '-threads', '4',
        '-c:a', 'pcm_s16le', '-video_track_timescale', '90000', path.join(work, file)], opts.signal);
      entries.push(`file '${file}'\nduration ${(frames/30).toFixed(6)}`);
      opts.progress?.(50 + Math.round(45 * (i+1) / opts.inputs.length));
    }
    // Relative ASCII filenames avoid concat escaping issues on Windows,
    // including user folders containing apostrophes or Ukrainian characters.
    const list = path.join(work, 'inputs.txt');
    await fs.writeFile(list, entries.join('\n'));
    await run(opts.ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list,
      '-c', 'copy', ...(blend ? ['-c:a', 'aac', '-b:a', '192k'] : []), '-movflags', '+faststart', opts.output], opts.signal);
    const result = await probeVideo(opts.ffprobe, opts.output, opts.signal);
    opts.progress?.(100);
    return { ...result, segmentDurationsMs, overlapsMs: overlaps.map(frames => frames * 1000 / 30) };
  } catch (error) {
    await fs.rm(opts.output, { force: true });
    throw error;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}
