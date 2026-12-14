// Run with node src/build.js (or node src/build.js --bump / --date to update version & date).
const fs = require('node:fs');
const path = require('node:path');
const fragmentPath = path.join(__dirname, 'keyfall-bouquet.html');
let fragment = fs.readFileSync(fragmentPath, 'utf8');
if (process.argv.includes('--bump') || process.argv.includes('--date')) {
  const now = new Date();
  const date = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('-');
  const match = fragment.match(/const BUILD_VERSION = '(v\d+\.(\d+))', BUILD_DATE = '([^']+)'/);
  if (!match) throw new Error('Missing BUILD_VERSION / BUILD_DATE in fragment');
  const ver = process.argv.includes('--bump')
    ? match[1].replace(/\.\d+$/, '.' + (Number(match[2]) + 1))
    : match[1];
  const label = `${ver} · ${date}`;
  fragment = fragment
    .replace(/const BUILD_VERSION = 'v\d+\.\d+', BUILD_DATE = '[^']+'/, `const BUILD_VERSION = '${ver}', BUILD_DATE = '${date}'`)
    .replace(/(id="sVersion">)[^<]+(<\/span>)/, `$1${label}$2`)
    .replace(/(id="legendVer">)[^<]+(<\/b>)/, `$1${label}$2`);
  fs.writeFileSync(fragmentPath, fragment);
}
const start = fragment.indexOf('<div id="stage">');
if (start < 0) throw new Error('Missing stage in fragment');
const app = path.join(__dirname, '..');
const config = path.join(app, 'firebase-config.js');
if (!fs.existsSync(config)) fs.writeFileSync(config, 'window.KEYFALL_FIREBASE = null;\n', { flag: 'wx' });
// The Firebase browser SDK lives in ../vendor and is committed as is.
fs.writeFileSync(
  path.join(app, 'index.html'),
  `<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta property="og:title" content="鍵落成花">
<meta property="og:description" content="一段話，長成一束花。">
<meta property="og:image" content="https://canlgz.github.io/keyfall-bouquet/icon-512.png">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="鍵落成花">
<meta name="twitter:description" content="一段話，長成一束花。">
<meta name="twitter:image" content="https://canlgz.github.io/keyfall-bouquet/icon-512.png">
<meta name="theme-color" content="#06040a">
<meta name="apple-mobile-web-app-title" content="鍵落成花">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
${fragment.slice(0, start)}<script type="text/javascript">
// Keep external app resources out of the preload scanner on shared links.
// Only constant markup. The room configuration must run before the inline app.
if (!location.hash.startsWith('#s=')) {
  document.write('<link rel="manifest" href="./manifest.webmanifest"><link rel="apple-touch-icon" href="./icon-192.png"><script src="./firebase-config.js"><\\/script>');
}
</script>
</head>
<body>
${fragment.slice(start)}</body>
</html>
`
);
