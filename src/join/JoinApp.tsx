import { useEffect, useState } from 'react';
import type { RecordingMeta } from '@shared/ipc';
import { joinTransitions, overlapFrames, type JoinTransition } from '@shared/joinTransition';

const button = 'rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-sm hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed';
const name = (file: string) => file.split(/[\\/]/).pop() ?? file;
const duration = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

export function JoinApp() {
  const [clips, setClips] = useState<RecordingMeta[]>([]);
  const [transition, setTransition] = useState<JoinTransition>('cut');
  const totalMs = clips.reduce((sum, clip, i) => sum + clip.durationMs -
    (transition !== 'cut' && i ? overlapFrames(clips[i-1].durationMs, clip.durationMs) * 1000 / 30 : 0), 0);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [result, setResult] = useState<RecordingMeta | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);
  const [currentRecordingPath, setCurrentRecordingPath] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const off = window.api.onVideoJoinProgress(setProgress);
    window.api.getVideoJoinInitialClips()
      .then((initial) => {
        if (cancelled) return;
        setClips(initial);
        setCurrentRecordingPath(initial[0]?.filePath ?? null);
      })
      .catch((e) => { if (!cancelled) setError((e as Error).message); })
      .finally(() => { if (!cancelled) setInitialLoading(false); });
    return () => { cancelled = true; off(); };
  }, []);

  async function add() {
    setPicking(true);
    setError('');
    try {
      const added = await window.api.pickJoinVideos();
      setClips((current) => [...current, ...added]);
      if (added.length) setResult(null);
    } catch (e) { setError((e as Error).message); }
    finally { setPicking(false); }
  }

  function move(index: number, delta: number) {
    setClips((current) => {
      const next = [...current];
      [next[index], next[index + delta]] = [next[index + delta], next[index]];
      return next;
    });
    setResult(null);
  }

  async function join() {
    setBusy(true);
    setProgress(0);
    setError('');
    setResult(null);
    try {
      const recording = await window.api.joinRecordings(clips, false, transition);
      setResult(recording);
      await window.api.openEditor(recording);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <main className="flex h-screen flex-col bg-[#111827] p-7 text-slate-100">
      <h1 className="text-2xl font-semibold">Об’єднати відео</h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-400">{currentRecordingPath ? 'Поточний запис уже додано першим. Додайте відео, яке має йти після нього, або змініть порядок стрілками.' : 'Додайте записи та розташуйте їх у потрібному порядку.'} Результат відкриється в редакторі — звідти його можна експортувати у MP4.</p>
      <p className="mt-2 text-xs text-slate-400">Додаються початкові записи, зокрема з проєктів .reframe.json. Щоб зберегти обрізання й ефекти, спочатку експортуйте проєкт та додайте готове відео.</p>
      <div className="mt-5 flex items-center justify-between">
        <button className={button} disabled={busy || picking || initialLoading} onClick={add}>{picking ? 'Читання файлів…' : '+ Додати відео / проєкти'}</button>
        <span className="text-sm text-slate-400">{clips.length} відео · {duration(totalMs)}</span>
      </div>
      <ol className="mt-4 min-h-0 flex-1 space-y-2 overflow-y-auto rounded-2xl border border-white/10 p-3">
        {clips.length === 0 && <li className="py-12 text-center text-sm text-slate-500">Додайте щонайменше два відео</li>}
        {clips.map((clip, index) => (
          <li key={`${index}-${clip.filePath}`} className="flex items-center gap-3 rounded-xl bg-white/5 p-3">
            <span className="w-5 text-sm text-slate-500">{index + 1}</span>
            <div className="min-w-0 flex-1" title={clip.filePath}>
              <p className="truncate text-sm font-medium">{name(clip.filePath)}</p>
              {clip.filePath === currentRecordingPath && <p className="mt-1 text-xs text-blue-300">Поточний запис</p>}
              <p className="mt-1 text-xs text-slate-400">{duration(clip.durationMs)} · {clip.width} × {clip.height}</p>
            </div>
            <button className={button} disabled={busy || index === 0} aria-label={`Перемістити відео ${index + 1} вгору`} onClick={() => move(index, -1)}>↑</button>
            <button className={button} disabled={busy || index === clips.length - 1} aria-label={`Перемістити відео ${index + 1} вниз`} onClick={() => move(index, 1)}>↓</button>
            <button className={button} disabled={busy} aria-label={`Видалити відео ${index + 1}`} onClick={() => { setClips((c) => c.filter((_, i) => i !== index)); setResult(null); }}>×</button>
          </li>
        ))}
      </ol>
      <label className="mt-3 flex items-center gap-3 text-sm">Перехід між усіма кліпами
        <select className="rounded-lg border border-white/15 bg-slate-800 p-2" disabled={busy}
          value={transition} onChange={e => { setTransition(e.target.value as JoinTransition); setResult(null); }}>
          {Object.entries(joinTransitions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      <div className="mt-4 min-h-6 text-sm" aria-live="polite">
        {error ? <p className="text-red-300">{error}</p> : busy ? <p className="text-blue-300">Об’єднання {progress}% · великі записи можуть оброблятися кілька хвилин</p> : result ? <p className="text-emerald-300">Готово. Відео відкрито в редакторі.</p> : clips.length === 1 ? <p className="text-amber-200">Для об’єднання потрібні два або більше відео. Додайте ще один запис.</p> : <p className="text-slate-500">Розмір кадру першого відео · 30 кадрів/с · звук зберігається</p>}
      </div>
      {busy && <progress className="mt-2 w-full accent-blue-500" value={progress} max={100} />}
      <div className="mt-4 flex justify-end gap-3">
        {busy && <button className={button} onClick={() => window.api.cancelVideoJoin()}>Скасувати</button>}
        {result && <button className={button} onClick={() => window.api.openEditor(result)}>Відкрити результат</button>}
        <button className={`${button} bg-blue-600 hover:bg-blue-500`} disabled={busy || picking || initialLoading} onClick={clips.length < 2 ? add : join}>
          {clips.length === 0 ? 'Додати відео' : clips.length === 1 ? 'Додати друге відео' : 'Об’єднати й відкрити'}
        </button>
      </div>
    </main>
  );
}
