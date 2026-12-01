// Runs inside Electron against the real built renderer + IPC + recording stack.
// Capture is limited to a generated solid-color fixture window.
const { app, BrowserWindow, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'reframe-smoke-'));
for (const key of ['userData', 'videos', 'pictures']) {
  const dir = path.join(temp, key);
  fs.mkdirSync(dir);
  app.setPath(key, dir);
}
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const result = await fn(); if (result) return result; await delay(100); }
  throw new Error(`Timed out: ${label}`);
}
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (_e, level, message) => {
    if (level >= 2) console.log('[renderer]', message);
  });
});

(async () => {
  const applicationRoot = process.env.REFRAME_SMOKE_APP || root;
  await import(pathToFileURL(path.join(applicationRoot, 'dist-electron/main.js')));
  await app.whenReady();
  const hud = await until(() => BrowserWindow.getAllWindows().find((w) => /hud\.html/.test(w.webContents.getURL())), 'HUD');
  const js = (code) => hud.webContents.executeJavaScript(code, true);
  await until(() => js("Boolean(window.api && document.querySelector('button'))"), 'HUD loaded');
  const fixture = new BrowserWindow({ width: 640, height: 360, title: 'Reframe test fixture' });
  await fixture.loadURL('data:text/html,<title>Reframe test fixture</title><body style="margin:0;background:rgb(20,70,190)"><h1 style="color:white">Recording test</h1></body>');
  await delay(500);
  const source = { id: fixture.getMediaSourceId(), name: 'Reframe test fixture', type: 'window', thumbnailDataUrl: '' };
  assert.ok(source.id.startsWith('window:'), 'fixture capture source exists');
  await js(`window.api.selectSource(${JSON.stringify(source)})`);
  const clickTitle = (title) => js(`(() => { const b=[...document.querySelectorAll('button')].find(b=>b.title===${JSON.stringify(title)}); if(!b) throw new Error('Missing button: '+${JSON.stringify(title)}); b.click(); })()`);
  const titles = await js("[...document.querySelectorAll('button')].map(b=>b.title)");
  console.log('HUD buttons:', JSON.stringify(titles));
  const recordTitle = titles.find((t) => /start recording/i.test(t));
  assert.ok(recordTitle, 'record button exists');
  await clickTitle(recordTitle);
  await until(() => js("Boolean([...document.querySelectorAll('button')].find(b=>b.title==='Пауза запису'))"), 'recording started');
  await delay(1300);
  await clickTitle('Пауза запису');
  await until(() => js("Boolean([...document.querySelectorAll('button')].find(b=>b.title==='Продовжити запис'))"), 'paused');
  const pausedTimer = await js("document.body.innerText");
  await delay(2000);
  assert.equal(await js("document.body.innerText"), pausedTimer, 'timer freezes while paused');
  await clickTitle('Продовжити запис');
  await until(() => js("Boolean([...document.querySelectorAll('button')].find(b=>b.title==='Пауза запису'))"), 'resumed');
  await delay(1400);
  const stopTitle = (await js("[...document.querySelectorAll('button')].map(b=>b.title)")).find((t) => /stop recording/i.test(t));
  await clickTitle(stopTitle);
  const editor = await until(() => BrowserWindow.getAllWindows().find((w) => /editor\.html/.test(w.webContents.getURL())), 'editor opened', 60000);
  const meta = await js('window.api.getRecordingMeta()');
  assert.ok(meta.durationMs > 2000 && meta.durationMs < 4200, `pause excluded: ${meta.durationMs} ms`);
  assert.ok(fs.existsSync(meta.filePath), 'joined recording exists');
  await until(() => editor.webContents.executeJavaScript("Boolean([...document.querySelectorAll('button')].find(b=>b.textContent==='Об’єднати відео'))"), 'editor join button');
  await js('window.api.openVideoJoiner()');
  const joiner = await until(() => BrowserWindow.getAllWindows().find((w) => /join\.html/.test(w.webContents.getURL())), 'joiner opened');
  await until(() => joiner.webContents.executeJavaScript("Boolean(document.querySelector('h1'))"), 'joiner rendered');
  assert.equal(await joiner.webContents.executeJavaScript("document.querySelector('h1').textContent"), 'Об’єднати відео');
  const parts = fs.readdirSync(path.join(temp, 'userData/recordings')).filter((f) => /^\d.*\.mp4$/.test(f)).map((f) => path.join(temp, 'userData/recordings', f));
  assert.equal(parts.length, 2);
  let pickCount = 0;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [parts[pickCount++]] });
  await joiner.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Додати відео')).click()", true);
  await until(() => joiner.webContents.executeJavaScript("document.querySelectorAll('li button').length === 3"), 'first file added');
  assert.equal(await joiner.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Додати друге відео').disabled"), false, 'second-video action is enabled');
  assert.ok(await joiner.webContents.executeJavaScript("document.body.innerText.includes('Додайте ще один запис.')"), 'one-clip guidance is visible');
  await joiner.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Додати друге відео').click()", true);
  await until(() => joiner.webContents.executeJavaScript("document.querySelectorAll('li button').length === 6"), 'two files added');
  assert.equal(pickCount, 2, 'single-file picker can be reopened');
  await joiner.webContents.executeJavaScript("document.querySelector('button[aria-label=\"Перемістити відео 1 вниз\"]').click()", true);
  await until(() => joiner.webContents.executeJavaScript(`document.querySelector('li').textContent.includes(${JSON.stringify(path.basename(parts[1]))})`), 'reorder reflected');
  const screenshot = await joiner.webContents.capturePage();
  const qaDir = path.join(root, 'qa');
  fs.mkdirSync(qaDir, { recursive: true });
  fs.writeFileSync(path.join(qaDir, 'join-window.png'), screenshot.toPNG());
  await joiner.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Об’єднати й відкрити').click()", true);
  await until(() => joiner.webContents.executeJavaScript("document.body.innerText.includes('Готово. Відео відкрито')"), 'manual join finished', 60000);
  // The current-recording workflow must use this editor's media even after
  // another editor/joiner has opened and changed the global lastRecording.
  const openFromEditor = () => editor.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(b=>b.textContent==='Об’єднати відео').click()", true);
  await openFromEditor();
  const currentJoiner = await until(() => BrowserWindow.getAllWindows().find((w) =>
    w !== joiner && /join\.html/.test(w.webContents.getURL())), 'current-recording joiner');
  await until(() => currentJoiner.webContents.executeJavaScript("document.querySelectorAll('li button').length === 3"), 'current recording seeded');
  const currentClipText = await currentJoiner.webContents.executeJavaScript("document.querySelector('li').innerText");
  assert.ok(currentClipText.includes(path.basename(meta.filePath)), 'correct editor recording is first');
  assert.ok(currentClipText.includes('Поточний запис'), 'current recording is labelled');
  assert.ok(await currentJoiner.webContents.executeJavaScript("document.body.innerText.includes('Поточний запис уже додано першим.')"), 'append instructions visible');
  await openFromEditor();
  assert.equal(await currentJoiner.webContents.executeJavaScript("document.querySelectorAll('li button').length"), 3, 'reopening does not duplicate the current clip');
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [parts[0]] });
  await currentJoiner.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Додати друге відео').click()", true);
  await until(() => currentJoiner.webContents.executeJavaScript("document.querySelectorAll('li button').length === 6"), 'previous video appended');
  const clipNames = await currentJoiner.webContents.executeJavaScript("[...document.querySelectorAll('li')].map(li=>li.querySelector('p').textContent)");
  assert.deepEqual(clipNames, [path.basename(meta.filePath), path.basename(parts[0])], 'current recording stays before added video');
  assert.equal(await joiner.webContents.executeJavaScript("document.querySelectorAll('li button').length"), 6, 'standalone list is preserved');
  fs.writeFileSync(path.join(qaDir, 'append-current-recording.png'), (await currentJoiner.webContents.capturePage()).toPNG());
  await currentJoiner.webContents.executeJavaScript("[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Об’єднати й відкрити').click()", true);
  await until(() => currentJoiner.webContents.executeJavaScript("document.body.innerText.includes('Готово. Відео відкрито')"), 'current plus previous joined', 60000);
  const appended = await currentJoiner.webContents.executeJavaScript('window.api.getRecordingMeta()');
  assert.ok(appended.durationMs > meta.durationMs + 1000, 'output contains current recording plus added clip');
  const report = { passed: true, packaged: !!process.env.REFRAME_SMOKE_APP, durationMs: meta.durationMs, appendedDurationMs: appended.durationMs, width: meta.width, height: meta.height, capture: 'fixture window only', checks: ['record', 'pause', 'frozen timer', 'resume', 'stop', 'real FFmpeg assembly', 'editor open', 'join window render', 'add multiple videos', 'reorder clips', 'manual join with IPC', 'current editor clip prefilled', 'multiple editors use their own recording', 'reopen without duplicate', 'append previous video after current recording'] };
  fs.writeFileSync(path.join(qaDir, 'electron-smoke.json'), JSON.stringify(report, null, 2));
  console.log('SMOKE PASSED', JSON.stringify(report));
  fixture.destroy();
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  app.exit(0);
})().catch((error) => { console.error('SMOKE FAILED', error); app.exit(1); });
