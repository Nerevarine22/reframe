// Run with Electron after building. Only the generated test clip is opened.
const { app, BrowserWindow, dialog } = require('electron');
const { mkdtempSync, mkdirSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const temp = mkdtempSync(path.join(tmpdir(), 'reframe-transition-'));
for (const key of ['userData', 'videos', 'pictures']) {
  const dir = path.join(temp, key);
  mkdirSync(dir);
  app.setPath(key, dir);
}
async function until(check) {
  const end = Date.now() + 25000;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out: ' + check);
}
async function main() {
  const clip = path.join(temp, 'red.mp4');
  execFileSync(require('ffmpeg-static'), ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=320x180:d=3', clip]);
  const root = process.env.REFRAME_SMOKE_APP || path.resolve(__dirname, '..');
  await import(pathToFileURL(path.join(root, 'dist-electron/main.js')));
  await app.whenReady();
  const windowFor = page => until(() => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes(page)));
  const hud = (await windowFor('hud.html')).webContents;
  await until(() => hud.executeJavaScript('Boolean(window.api)'));
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [clip] });
  await hud.executeJavaScript('window.api.pickJoinVideos().then(([recording]) => window.api.openEditor(recording))');
  const editor = (await windowFor('editor.html')).webContents;
  const js = code => editor.executeJavaScript(code);
  await until(() => js("document.querySelector('video')?.readyState >= 2"));
  function seek(ms) {
    return js(`(() => { const slider = document.querySelector('input[type=range][max="3000"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider, ${ms});
      slider.dispatchEvent(new Event('input',{bubbles:true})); })()`);
  }
  const pixel = () => js(`(() => { const c=document.querySelector('canvas.absolute'); return Array.from(c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data) })()`);
  await seek(1500);
  await until(async () => (await pixel())[0] > 180);
  await js("document.querySelector('button[title$=\"(V)\"]').click()");
  await until(async () => (await pixel()).slice(0,3).every(v => v < 12));
  await js("var sel = document.querySelector('option[value=white]').parentElement; sel.value='white'; sel.dispatchEvent(new Event('change',{bubbles:true}))");
  await until(async () => (await pixel()).slice(0,3).every(v => v > 240));
  await seek(2300);
  await until(async () => { const p = await pixel(); return p[0] > 180 && p[1] < 30; });
  assert.equal(await js("document.querySelectorAll('[data-item-kind=transition]').length"), 1);
  const output = path.join(temp, 'export.mp4');
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
  await js("document.querySelector('button .lucide-download').closest('button').click()");
  await until(() => existsSync(output));
  const frame = seconds => execFileSync(require('ffmpeg-static'), ['-v','error','-ss',String(seconds),'-i',output,
    '-vf','crop=2:2:iw/2:ih/2,scale=1:1','-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','pipe:1']);
  // MP4 samples nearby frames on the output frame grid.
  assert.ok(frame(1.5).every(v => v > 205));
  assert.ok(frame(2.3)[1] < 40);
  console.log('Passed: toolbar insertion, style switch, preview, seek, and rendered MP4 on one clip');
}
main().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
