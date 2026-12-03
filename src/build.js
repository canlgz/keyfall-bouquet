// Run with node src/build.js. The fragment supplies the entire interface and runtime.
const fs = require('node:fs');
const path = require('node:path');
const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const fragment = read('keyfall-bouquet.html');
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
<meta name="theme-color" content="#06040a">
<meta name="apple-mobile-web-app-title" content="鍵落成花">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<link rel="manifest" href="./manifest.webmanifest">
<link rel="apple-touch-icon" href="./icon-192.png">
${fragment.slice(0, start)}<script src="./firebase-config.js"></script>
</head>
<body>
${fragment.slice(start)}</body>
</html>
`
);
