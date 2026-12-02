// Run with node build.js. The fragment supplies the entire interface and runtime.
const fs = require('node:fs');
const path = require('node:path');
const read = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
const fragment = read('keyfall-bouquet.html');
const start = fragment.indexOf('<div id="stage">');
if (start < 0) throw new Error('Missing stage in fragment');
fs.writeFileSync(
  path.join(__dirname, '../index.html'),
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
${fragment.slice(0, start)}</head>
<body>
${fragment.slice(start)}</body>
</html>
`
);
