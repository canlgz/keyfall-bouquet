# 測試

這裡的腳本是開發時用來驗證每一版的，網站本身不需要它們。

## 邏輯測試（只需要 Node）

```
node src/build.js
node tests/test-room.js
```

印出十二行 `Passed` 就是全過。它在 Node 的 VM 裡執行整個頁面，檢查讀字、跨句語境與文章生態、房間同步、落花、加重關鍵字、荊棘、桌上伴生物件、版本標記、乾旱與示範文本。加上 `--bench` 會另外量繪圖時間。

## 瀏覽器測試（需要 Playwright 與 Chromium）

```
npm i -D playwright && npx playwright install chromium
python3 -m http.server 8000        # 在儲存庫根目錄
node tests/browser/feed-test.js http://localhost:8000/
```

每支腳本的第一個參數都是網址，也可以直接指向線上版。截圖存到 `tests/browser/shots/`（不進版本控制）。

| 腳本 | 檢查什麼 |
| --- | --- |
| `feed-test.js` | 打出的詞餵養桌上物件、幼苗的生長與消失 |
| `place-test.js` | 造景的擺放與寫入 |
| `seedclick.js` | 點幼苗取得焦點 |
| `tap-test.js` | 用點的澆花會重播最近的詞組 |
| `heavy-shot.js` | 關鍵字隨重複變重、第八次落下 |
| `feel-test.js` | 詞的正負情感對應到聲音的調性 |
| `petal-rest.js` | 花瓣飄落並停在桌面 |
| `mood-turn.js` | 情緒轉折、花的傾斜，以及一組否定句的讀法 |
| `read-phrases.js` | 中文否定與斷詞的讀法 |
| `detail-shot.js` `phone-shot.js` | 花束細節格數、手機尺寸與幀率 |
| `ime-test.js` | 輸入法組字的預覽 |
| `demo-test.js` | 全部示範文本，網址後加 `?transport=local` |
| `room-live.js` | 真實 Firebase 的三人房間：`node tests/browser/room-live.js <網址> <房間名> <標籤>` |

已知狀況：`room-live.js` 有四項的期待早於「打字會餵養物件」的改動，會顯示 FAIL，三個座位的資料收斂那一項才是判斷依據。聲音只能驗證排程與數值，聽感要靠人。

開發過程的設計筆記與第 17 輪的情感演算稽核在 `docs/NOTES.md`。
