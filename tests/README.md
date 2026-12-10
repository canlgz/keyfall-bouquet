# 測試

這裡的腳本是開發時用來驗證每一版的，網站本身不需要它們。

## 邏輯測試（只需要 Node）

```
node src/build.js
node tests/test-room.js
```

印出十九行 `Passed` 就是全過。它在 Node 的 VM 裡執行整個頁面，檢查讀字、跨句語境與文章生態、房間同步、落花、加重關鍵字、荊棘、亂打與亂草（單人與房間、各座位的份）、注音鍵位解回中文、打字節奏、情感類型與花種（詞表與推定、否定與加強、十種花、花牌、只存數字、舊存檔、房間裡每個座位看到同一種花）、讀我的文章（切句、節奏種類、字數上限、播放、榮枯、回看時每一句的朵數與綻放、最後幾個字落定後的繁花齊放、長文的花頭汰換、不留存）、模型判讀（以替身函式代替網路：辭典讀數的保留、依序套用、沒有回應時辭典代讀、停筆送出、記憶體快取、重設、文章按段落、示範的預先讀數、不留存；`node tests/test-room.js --only judge` 可以單獨跑這一段）、桌上伴生物件、版本標記、乾旱與示範文本。加上 `--bench` 會另外量繪圖時間。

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
| `weeds-test.js` | 亂打長草、窸窣聲、說話退草、重新整理後保留、房間共用（本機傳輸）、亂打示範 |
| `zhuyin-test.js` | 英文模式下的注音鍵位讀回中文、節奏顯示（急促、遲疑）、注音示範、房間裡各座位的草（本機傳輸） |
| `article-test.js` | 讀我的文章：面板裡的文字框、選檔、字數上限、快讀、字幕與曲線、回看（生態、朵數、字詞）、結尾的繁花齊放與最後一句回看、存圖、不留存、手機版面、減少動態 |
| `species-test.js` | 情感類型與花種：十二種花頭模型逐一畫出並存圖、各類情感的字長出對應的花、花牌與花語圖例、重新整理後花種不變、同一朵花換種時的收放、減少動態時直接換 |
| `focus-test.js` | 用滑鼠按過上方按鈕後，空白鍵與 Enter 仍然落進花束（不會再按一次重新播種、速度、聲音或重開面板）；用鍵盤聚焦的按鈕照常可按 |
| `demo-test.js` | 全部示範文本，網址後加 `?transport=local` |
| `room-live.js` | 真實 Firebase 的三人房間：`node tests/browser/room-live.js <網址> <房間名> <標籤>` |

`room-live.js` 會真的寫入 Firebase，請用一個臨時的房間名稱；最後一位離席後房間資料會自動清除。聲音只能驗證排程與數值，聽感要靠人。

開發過程的設計筆記與第 17 輪的情感演算稽核在 `docs/NOTES.md`。
