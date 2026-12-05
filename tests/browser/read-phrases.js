const { chromium } = require('playwright');
(async () => { const b = await chromium.launch(); const p = await b.newPage(); await p.goto(process.argv[2]); await p.waitForTimeout(1200);
  for (const ph of ['我不難過', '我不太開心', '不難', '這不難', '不安', '我不開心', '我不是不開心', '沒關係', '我沒有不想你', '不錯', '不太好', '不難過了', '我很難過', '不好意思', '不可思議', '沒事'])
    console.log(ph, '=>', JSON.stringify(await p.evaluate((x) => window.__kf.read(x), ph)));
  await b.close(); })();
