import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function inlineSharedScripts(gameHtml, gameDir) {
  return gameHtml.replace(
    /<script\s+src=["'](\.\.\/shared\/[^"']+)["']\s*><\/script>/g,
    (_full, relPath) => {
      const target = path.resolve(gameDir, relPath);
      const code = fs.readFileSync(target, 'utf8').replace(/<\/script/gi, '<\\/script');
      return `<script>\n${code}\n</script>`;
    }
  );
}

const gamesDir = path.join(rootDir, 'games');
const guandanHtml = inlineSharedScripts(
  fs.readFileSync(path.join(gamesDir, 'guandan.html'), 'utf8'),
  gamesDir
);
const shuangshengHtml = inlineSharedScripts(
  fs.readFileSync(path.join(gamesDir, 'shuangsheng.html'), 'utf8'),
  gamesDir
);

const hubHtml = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
const payloadJson = JSON.stringify({
  guandan: guandanHtml,
  shuangsheng: shuangshengHtml
}).replace(/</g, '\\u003c');

const eol = hubHtml.includes('\r\n') ? '\r\n' : '\n';
const injection = `<script>${eol}window.__INLINE_GAME_HTML__ = ${payloadJson};${eol}</script>${eol}<script>`;
// index.html may be checked out with CRLF endings, so match either style.
const marker = /\r?\n<script>\r?\n\(\(\) => \{/;
if (!marker.test(hubHtml)) {
  throw new Error('Could not find hub script marker in index.html');
}

const standaloneHtml = hubHtml.replace(marker, () => `${eol}${injection}${eol}(() => {`);

const distDir = path.join(rootDir, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const outFile = path.join(distDir, 'offline-card-hub-standalone.html');
fs.writeFileSync(outFile, standaloneHtml, 'utf8');

const sizeKb = (Buffer.byteLength(standaloneHtml, 'utf8') / 1024).toFixed(1);
console.log(`Built ${path.relative(rootDir, outFile)} (${sizeKb} KB)`);
