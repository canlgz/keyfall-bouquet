// Run node src/build.js && node tests/test-room.js. Each VM runs the entire installed page.
// Only platform services (canvas, DOM, Web Locks, localStorage and delivery) are simulated.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { webcrypto } = require('node:crypto');
const html = fs.readFileSync(__dirname + '/../index.html', 'utf8');
const script = html.split('<script>')[1].split('</script>')[0];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const disk = new Map(),
  channels = new Set(),
  locks = new Map();
const roomKey = 'keyfall.room.r-test~13';
const intervals = [];
let clock = 1770000000000;

class NodeElement {
  constructor() {
    const classes = new Set();
    this.classList = { add: c => classes.add(c), remove: (...list) => list.forEach(c => classes.delete(c)), contains: c => classes.has(c),
      toggle: (c, on = !classes.has(c)) => (on ? classes.add(c) : classes.delete(c), on) };
    this.style = { setProperty(name, value) { this[name] = value; } };
    this.handlers = {};
    this.attributes = {};
    this.value = '';
  }
  addEventListener(name, fn) {
    this.handlers[name] = fn;
  }
  setAttribute(k, v) {
    this.attributes[k] = v;
  }
  getAttribute(k) {
    return this.attributes[k];
  }
  getBoundingClientRect() {
    return { width: 270, height: 260, left: 0 };
  }
  getContext() {
    const pixels = (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
    return new Proxy(
      {
        canvas: this,
        createImageData: pixels,
        getImageData: (_x, _y, w, h) => pixels(w, h),
        measureText: () => ({ width: 5, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
        createRadialGradient: () => ({ addColorStop() {} }),
        createLinearGradient: () => ({ addColorStop() {} })
      },
      { get: (target, k) => target[k] ?? (() => {}) }
    );
  }
  showModal() {
    this.open = true;
  }
  close() {
    this.open = false;
  }
  replaceChildren(...children) {
    this.children = children;
  }
  contains(node) {
    return this === node || !!this.children?.some(child => child.contains(node));
  }
  append(child) { this.children = [...(this.children || []), child]; }
  remove() {}
  setPointerCapture() {}
  focus() {}
  blur() {}
  select() { this.selected = true; }
  scrollIntoView() {}
}
function client(local = true, fast = true, options = {}) {
  const listeners = new Map(), drawn = [];
  let raf;

  const nodes = new Map();
  const element = (name) => {
    if (!nodes.has(name)) nodes.set(name, new NodeElement());
    const node = nodes.get(name);
    if (name.startsWith('share') && node.hidden === undefined) {
      const tag = html.match(new RegExp('<[^>]+id="' + name + '"[^>]*>'))?.[0] || '';
      node.hidden = tag.includes(' hidden');
      node.checked = tag.includes(' checked');
      node.focus = () => { clientView.focus = name; };
    }
    if (options.width && name === 'stage') {
      node.getBoundingClientRect = () => ({width: options.width, height: options.height, top: 0, left: 0});
    }
    return node;
  };
  const clientView = { filter: (r) => r };
  let inLock = false;
  const platform = {
    location: { search: '?' + (local ? 'transport=local&lag=15&' : '') + (fast ? 'dry=fast' : '') + (options.glow === false ? '&glow=0' : ''), hash: options.hash ?? '#r-test', protocol: 'https:', origin:'https://example.org',
      href:'https://example.org/flowers/?dry=fast'+(options.hash ?? '#r-test'),
      reload() { options.nav.reload = (options.nav.reload || 0)+1; } },
    Date: class extends Date {
      static now() {
        return clock;
      }
    },
    KEYFALL_DRY: options.globalDry,
    devicePixelRatio: options.dpr || 1,
    crypto: options.sessionByte ? {getRandomValues:buf=>buf.fill(options.sessionByte)} : webcrypto,
    history: {state:options.returnState, replaceState(state, _, url) { if (options.nav) Object.assign(options.nav,{state,url}); }},
    TextEncoder, TextDecoder, Blob, atob, btoa,
    ...(!options.noStreams && {CompressionStream, DecompressionStream}),
    ...(options.network && {KEYFALL_FIREBASE:{projectId:'test'}, firebase:{initializeApp(){options.network.push('firebase');}},
      fetch(url) { options.network.push(String(url)); throw Error('offline'); }}),
    console,
    performance:options.performance || performance,
    URL, URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval(fn, ms) {
      intervals.push({ fn, ms, next: clock + ms });
    },
    navigator: {
      ...options.sender,
      ...(options.network && {serviceWorker:{register(){options.network.push("sw");}}}),
      locks: {
        request(name, fn) {
          const next = (locks.get(name) || Promise.resolve()).then(() => {
            inLock = true;
            try {
              return fn();
            } finally {
              inLock = false;
            }
          });
          locks.set(
            name,
            next.catch(() => {})
          );
          return next;
        }
      }
    },
    BroadcastChannel: class {
      constructor(name) {
        this.name = name;
        channels.add(this);
      }
      postMessage() {
        for (const ch of channels) if (ch !== this && ch.name === this.name) ch.onmessage?.();
      }
      close() {
        channels.delete(this);
      }
    },
    localStorage: {
      getItem(k) {
        options.reads?.push(k);
        if (options.deny) throw Error('Storage unavailable');
        const value = disk.get(k);
        return value && k === roomKey && !inLock
          ? JSON.stringify(clientView.filter(JSON.parse(value)))
          : value || null;
      },
      setItem(k, v) { options.mutations?.push(k); if (options.deny) throw Error('Storage unavailable'); disk.set(k, v); },
      removeItem(k) { options.mutations?.push(k); disk.delete(k); }
    },
    HTMLButtonElement: NodeElement,
    innerHeight: 260,
    document: {
      head:{append(node) { options.policies?.push(node.content); }},
      get title() { return element('pageTitle').textContent; },
      getElementById: element,
      documentElement: {},
      createElement: tagName => {
        if (tagName === 'script' || tagName === 'img') options.network?.push(tagName);
        const node = Object.assign(new NodeElement(), {tagName});
        if (options.downloads && tagName === 'a') node.click = () => options.downloads.push([node.download,node.href]);
        if (options.downloads && tagName === 'canvas') {
          const g = node.getContext(), labels = [];
          g.fillText = text => labels.push(text);
          node.getContext = () => g;
          node.toDataURL = () => 'data:image/png,' + labels.join('|');
        }
        return node;
      },
      querySelector: () => options.network ? {} : null,
      baseURI:'https://example.org/flowers/'
    },
    matchMedia: query => ({ matches: !!options.reduced && query.includes('reduced-motion'), addEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => 'monospace' }),
    addEventListener(name, fn) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(fn);
    },
    removeEventListener() {},
    requestAnimationFrame(fn) { raf = fn; }
  };
  element('pageTitle').textContent = '鍵落成花';
  platform.window = platform;
  if (options.trace || options.benchmark) {
    // Stand-in ink for both the atlas and the material tiles. Exercise the pixel loop.
    const context = element('view').getContext();
    context.canvas = element('view');
    context.fillText = options.trace ? (ch, x, y) => drawn.push({ch, x, y, alpha: context.globalAlpha}) : () => {};
    element('view').getContext = () => context;
    const create = platform.document.createElement;
    platform.document.createElement = tag => {
      const n = create(tag), ctx = n.getContext();
      ctx.canvas = n;
      if (options.benchmark) ctx.measureText = ch => {
        const size=parseFloat(String(ctx.font).match(/([\d.]+)px/)?.[1] || 10);
        const w=size*([...ch].some(c=>c.codePointAt(0)>255)? .94 : .56);
        return {width:w,actualBoundingBoxLeft:0,actualBoundingBoxRight:w,
          actualBoundingBoxAscent:size*.75,actualBoundingBoxDescent:size*.17};
      };
      ctx.getImageData = (_x, _y, w, h) => {
        const data = new Uint8ClampedArray(w*h*4);
        for (let i = 3; i < data.length; i += 8) data[i] = 220;
        return {data};
      };
      if (options.trace) ctx.fillText = (ch, x, y) => drawn.push({ch, x, y, mound: ctx.fillStyle === '#c7b6a5'});
      n.getContext = () => ctx;
      return n;
    };
  }
  if (options.benchmark) {
    // Native-realm globals avoid measuring VM proxy overhead on every Math access.
    if (options.inspect) {
      platform.stamped=Array.from({length:6},()=>new Set());
      platform.letterCells=[];
    }
    const page = options.lexicon === undefined ? script :
      script.replace(/const LEXICON_2 = "[^"]*";/, 'const LEXICON_2 = "' + options.lexicon + '";');
    const source=options.inspect ? page.replace('  window.__kf =', `
      window.inspectTable = {
        lexiconTables() {
          const {chars, words, open} = zhuyinBook();
          return structuredClone([zhTable,zhPrefixes,wordReadings,soloWords,tagDictionary,chars,words,open]
            .map(table => [...table]));
        },
        simplify, book: zhuyinBook,
        discourse(text) {
          const weights = [], emit = () => {};
          emit.discourse = w => weights.push(w);
          readPhrase(text,emit);
          return weights;
        },
        readerTables() {
          const book = zhuyinBook();
          return [zhTable.size,zhPrefixes.size,maxWordLength,wordReadings.size,soloWords.size,tagDictionary.size,
            book.chars.size,book.words.size,book.open.size];
        },
        learnProse() { return [proseState.v,proseState.weight]; },
        history() { return structuredClone(living); },
        tonesDuring(fn) {
          const saved=tone; let calls=0;
          tone=(...args)=>{calls++;return saved(...args);};
          try { fn(); return calls; } finally { tone=saved; }
        },
        historyAt(s) {
          Object.assign(living.s,s);
          living.c=living.o=living.b=null;
          living.C=living.O=s.x; living.B=s.H;
          reflectReadings();
        },
        geometry() {
          return structuredClone({yaw,charge,light:livingLight().light,typed,
            flowers:flowers.map(f=>[f.s,f.steps,f.goal,f.open,f.spread,f.kind,f.look,f.born,f.sem,f.headBasis,f.posedBasis,f.tipY,f.cupPitch,f.headWorldX,f.headWorldY,f.headWorldZ]),
            fall:petals.filter(p=>p.release).map(p=>[p.release.ox,p.release.oy,p.release.oz,p.landX,p.landZ,p.release.x,p.release.y])});
        },
        tableRadius(wx,wz) {
          const out=project(wx,TABLE_Y,wz,{x:0,y:0});
          return [tableRadiusAt(Math.floor(out.x),Math.floor(out.y*ar)),Math.hypot(wx,wz)];
        },
        timber() {
          const colors=m=>Array.from(palette.slice(m*128,(m+1)*128));
          return {raw:colors(WOOD),colors:Array.from({length:12},(_,i)=>colors(TABLE_RING+i)),
            counts:Array.from({length:12},(_,i)=>tabletop.materials.filter(m=>m===TABLE_RING+i).length),
            table:Array.from(surfaceCell,(s,i)=>s===TABLE_FACE?[i,s,cellGlyph[i],lum[i]]:null).filter(Boolean)};
        },
        place() {
          const b=cv.getBoundingClientRect(),i=samples.findIndex(v=>v>>>24===TABLE_FACE);
          armedKind='wave'; plotPointer({clientX:b.left+(i%sceneWidth+.5)*cw/SS,clientY:(b.top||0)+(Math.floor(i/sceneWidth)+.5)*ch/SS});
          return [i,plots.focus];
        },
        own() { return article.sentences.map(s=>({v:s.ownV,a:s.ownA,gap:s.gap,ends:s.ends,read:s.read,by:s.by})); },
        backdrop(biome) {
          const out=[],old={};
          for (const name of ['fillRect','moveTo','lineTo']) {
            old[name]=ctx[name]; ctx[name]=(...args)=>out.push({name,args,a:ctx.globalAlpha,color:name==='fillRect'?ctx.fillStyle:ctx.strokeStyle});
          }
          try { drawEcologyWeather({...ecologySummary(),biome,depth:1,flourish:1}); }
          finally { Object.assign(ctx,old); }
          return out;
        },
        listen(on) {
          const saved={audio,bus,dryBus,soundOn,tone},old={...sc},notes=[],filters=[];
          const param={setTargetAtTime:(...a)=>filters.push(a)};
          audio={state:on==='locked'?'suspended':'running',currentTime:12};
          bus=dryBus={}; soundOn=on!=='muted'; tone=(...args)=>notes.push(args);
          Object.assign(sc,{reverbIn:{},reverbs:[{seconds:sc.reverbSec}],window:[],lastAt:{...sc.lastAt,box:-1e9},counts:{...sc.counts},
            log:[],beds:[{bornAt:0,biome:sc.biome,filter:{frequency:param},gain:{gain:{setTargetAtTime(){}}}}]});
          try {
            if (sc.bedLevel>=.1 && !['seed','weeds'].includes(sc.biome)) scUpdateBedAudio(simTime);
            soundscapeBox(flowers[0],simTime);
            return {notes,filters,intents:sc.log};
          } finally { ({audio,bus,dryBus,soundOn,tone}=saved); Object.assign(sc,old); }
        },
        phases(opts) {
          if ('phase' in opts) life.heart.phase=opts.phase;
          if ('sleep' in opts) life.asleep=opts.sleep;
          if ('dry' in opts) visualDry=opts.dry;
          if ('grand' in opts) grandTime=opts.grand;
          if ('hook' in opts) brambleHooks.fill(opts.hook);
          if ('face' in opts) mien.phase=opts.face;
          if ('quiet' in opts) quiet=opts.quiet;
          if (opts.timeout) llm.queue[0].sent-=LLM_WAIT+5000;
          livingTick();
        },
        local(slot,v,opts={}) {
          const f=flowers.find(f=>f.slot===slot);
          livingConfirm({id:typed,v,a:2,w:1,source:'live',by:'lexicon',index:-1,slot,born:f?.born,wx:f?.wx,wz:f?.wz,...opts});
          return living.pick?.slot??null;
        },
        tie() {
          const a=flowers[0],b=flowers[1],f=flowers.at(-1),old=[a.wx,b.wx,a.wz,b.wz,f.s];
          a.wx=b.wx=f.wx; a.wz=b.wz=f.wz; f.s=0;
          try { return this.local(f.slot,2); } finally { [a.wx,b.wx,a.wz,b.wz,f.s]=old; }
        },
        late(v) {
          const f=llm.closed;
          llmHold({kind:'word',word:'平安',base:'平安',reading:{v,a:1,f:1,c:0},sources:[f.sources[0]],weight:1});
        },
        persist() {saveShape();return readShape();},
        drama() { return {sents:drama.sents.map(p => ({...p, bases:p.bases.slice(), words:{...p.words}})), rgb:mien.rgb.slice(), old:{...drama.old}, starOffset:drama.starOffset, weatherTime:simTime / 1000 + rhythmDrift + drama.offset}; },
        moteSeeds, drawEcology, drawEcologyWeather,
        ecologyLayers() {
          const calls = [], saved = drawEcologyWeather;
          drawEcologyWeather = (eco,alpha = 1,{focus,dens} = normalWeather) => calls.push({eco:{...eco},alpha,focus,dens});
          try { drawEcology(); } finally { drawEcologyWeather = saved; }
          return calls;
        },
        apparitionInk() {
          const calls = [], saved = {}, names = ['fill','fillText','strokeText','fillRect','createRadialGradient'];
          for (const name of names) {
            saved[name] = ctx[name];
            ctx[name] = (...args) => {
              calls.push({name,args,alpha:ctx.globalAlpha,fill:ctx.fillStyle,stroke:ctx.strokeStyle,font:ctx.font,lineWidth:ctx.lineWidth});
              return name === 'createRadialGradient' ? saved[name].apply(ctx,args) : undefined;
            };
          }
          try { drawApparition(); } finally { Object.assign(ctx,saved); }
          return calls;
        },
        weatherInk() {
          const calls = [], saved = {}, names = ['fillText','fillRect','moveTo','lineTo','ellipse'];
          for (const name of names) { saved[name] = ctx[name]; ctx[name] = (...args) => calls.push([name,...args,ctx.globalAlpha,ctx.fillStyle,ctx.strokeStyle]); }
          try { drawEcology(); } finally { for (const name of names) ctx[name] = saved[name]; }
          return calls;
        },
        flushInput: flush,
        water() { return {glyphs:recent.join(''), readings:recentReadings.map(r=>({...r}))}; },
        readersOf(word) { return flowers.filter(f => f.words.some(w => w.word === word)).map(f => f.slot); },
        tagInk(word) {
          const tag = tags.find(t => t.word === word && t.fade < 0);
          if (!tag) return null;
          const paths = [], ink = [];
          let path;
          const move = ctx.moveTo, quad = ctx.quadraticCurveTo, image = ctx.drawImage;
          try {
            ctx.moveTo = (...p) => { path = p; };
            ctx.quadraticCurveTo = (...p) => paths.push([...path,...p]);
            ctx.drawImage = (canvas,x,y,w,h) => { if (canvas === tag.canvas) ink.push({x:x+w/2,y:y+h/2,w,h}); };
            drawTags();
          } finally { ctx.moveTo = move; ctx.quadraticCurveTo = quad; ctx.drawImage = image; }
          return {paths,ink,anchor:tag.flower.slot};
        },
        clippedInk(word) {
          const tag = tags.find(t => t.word === word && t.fade < 0);
          const saved = {}, stack = [], observed = [];
          const wordImages = new Set(petals.filter(p=>p.release).map(p=>p.release.image));
          let clips = [], rectangles = [];
          const hooks = {
            save() { stack.push(clips.slice()); }, restore() { clips = stack.pop(); },
            beginPath() { rectangles = []; }, rect(...r) { rectangles.push(r); },
            clip(rule) { if (rule === 'evenodd') clips.push(rectangles[1]); },
            drawImage(image) {
              if (image === tag.canvas || wordImages.has(image))
                observed.push({tag:image===tag.canvas,holes:clips.slice()});
            }
          };
          try {
            for (const name of Object.keys(hooks)) { saved[name] = ctx[name]; ctx[name] = hooks[name]; }
            render();
          } finally { Object.assign(ctx,saved); }
          return observed;
        },
        petalInk() {
          const shapes=[],labels=[],saved={};
          let x,y,tilt,width,height;
          const hooks={
            translate(a,b) { x=a; y=b; }, rotate(a) { tilt=a; }, scale(a,b) { width=a; height=b; },
            drawImage(img,a,b,size) { shapes.push({x,y,tilt,width,height,size,alpha:ctx.globalAlpha}); },
            fillText(word,dx,dy) { labels.push({word,x:x+dx,y:y+dy,tilt,alpha:ctx.globalAlpha}); }
          };
          try {
            for (const k of Object.keys(hooks)) { saved[k]=ctx[k]; ctx[k]=hooks[k]; }
            drawWordPetals();
          } finally { Object.assign(ctx,saved); }
          return {shapes,labels,floorY};
        },
        restPixels() {
          const winners=[];
          for (let i=0;i<samples.length;i++) if (samples[i]>>>24===REST_FACE) winners.push(i);
          return winners;
        },
        hiddenRestSamples() {
          const full=samples.slice(), front=depth.slice();
          try {
            samples.fill(0); depth.fill(0); drawRestedPetals();
            let hidden=0;
            for (let i=0;i<samples.length;i++) if (samples[i]>>>24===REST_FACE &&
              front[i]>depth[i]+.00001 && full[i]>>>24!==REST_FACE) hidden++;
            return hidden;
          } finally { samples.set(full); depth.set(front); }
        },
        lightAt(x,y) { return petalLight(x,y); },
        reflection() {
          const colours=mat=>[22,98].map(k=>palette[mat*PALETTE_SIZE+k]);
          return {glaze:colours(GLAZE), bead:colours(WOOD_BEAD), wood:colours(WOOD)};
        },
        posture(slot) {
          const f=flowers.find(f=>f.slot===slot);
          return {normalY:f.posedBasis[7], naturalY:f.basis[7], spread:f.spread, pitch:f.cupPitch, tipY:f.tipY, wy:f.wy, poseAt:f.poseAt};
        },
        // How far the place a head answers to lies from the end of the stem that was drawn, in head radii.
        headOffset(index) {
          const f=flowers[index], v=f.bentStem.vertices, src=f.stem.vertices;
          let top=-Infinity, n=0, x=0, z=0;
          for (let i=0;i<src.length;i+=7) top=Math.max(top,src[i+1]);
          for (let i=0;i<src.length;i+=7) if (src[i+1]>top-.004) { x+=v[i]; z+=v[i+2]; n++; }
          const vigor=f.size*f.big, lift=(f.headWorldY-(f.tipY-(f.gustDrop||0))*f.stemScale-f.waist[1]*(1-f.stemScale))/f.headBasis[7];
          const hx=f.headWorldX-f.headBasis[6]*lift, hz=f.headWorldZ-f.headBasis[8]*lift;
          return Math.hypot(hx-x/n, hz-z/n)/vigor;
        },
        landOnRetiring(slot) {
          const f=flowers.find(f=>f.slot===slot);
          // A grand bloom opens every bud on its own account; wait until none is running.
          if (!f?.replacement || grandTime >= 0) return false;
          f.reserved++; deliver({f,c:'苦',hue:210,t:1});
          return true;
        },
        growth(slot) {
          const f=flowers.find(f=>f.slot===slot);
          return {retiring:!!f.replacement, steps:f.steps, goal:f.goal, open:f.open, full:f.full, delivered:f.delivered, chars:f.chars.slice(), scale:f.s};
        },
        foliageState() {
          return {pose:foliagePose, leaf:palette[LEAF*PALETTE_SIZE+72], vein:palette[VEIN*PALETTE_SIZE+72], stem:palette[STEM*PALETTE_SIZE+72]};
        },
        releases() {
          return petals.filter(p=>p.release && !p.rank).map(p=>{
            const {word,slot,span,rise,drift,start,until}=p.release;
            return {word,slot,span,rise,drift,start,until};
          });
        },
        moment() {
          const m=logic.res.moment;
          if (!m) return [];
          return [m.from,m.to].map(target=>{
            const at={};
            return momentPoint(target,at) ? {...at,...target} : null;
          });
        },
        pack(kind,text) {
          const scene=createPlot(kind,0), cells=[];
          for (const c of text) sceneChar(scene,c);
          const {used}=packScene(scene,(index,c,width,order)=>{if(order>=0) cells.push([index,c,width]);});
          return {used,cells};
        },
        turn(angle) {
          yaw=angle; drawScene(0,true);
          return {x:left*cw/SS,y:topRow*ch/SS,right:right*cw/SS,bottom:bottom*ch/SS};
        },
        bouquetInFrame() {
          const isPlant = i => (samples[i]>>>24)>=4 && (samples[i]>>>24)<=FOLIAGE_FACE;
          for (let x=0; x<sceneWidth; x++)
            if (isPlant(x) || isPlant(samples.length-sceneWidth+x)) return false;
          for (let i=0; i<samples.length; i+=sceneWidth)
            if (isPlant(i) || isPlant(i+sceneWidth-1)) return false;
          return true;
        },
        pickPoints() {
          const points = [];
          for (let i=0; i<pickDepth.length; i++) {
            if (pickDepth[i] && pickDepth[i]+.000001>=depth[i])
              points[pickSlot[i]] = {clientX:(i%sceneWidth+.5)*cw/SS, clientY:(Math.floor(i/sceneWidth)+.5)*ch/SS};
          }
          return points;
        },
        visible() {
          for (const set of stamped) set.clear();
          render();
          return stamped.map(set=>Array.from(set));
        },
        inscriptions() {
          return letterCells.map(({cell,slot,row})=>{
            const mask=surfaceLetters[cell], x=cell%cols, y=Math.floor(cell/cols);
            let clean=mask.length===px*py;
            for (let dy=0;clean && dy<py;dy++) for (let dx=0;dx<px;dx++) {
              if (!mask[dy*px+dx] && output[(y*py+dy)*stride+x*px+dx]!==0xff000000) clean=false;
            }
            return {slot,row,x,y,clean};
          });
        },
        glazes() { return sceneViews.filter(Boolean).map(v=>v.hue); },
        heads() { return Uint8Array.from(samples,c=>faceFlower[c>>>24]); },
        headInk() {
          const sums=flowers.map(()=>0);
          for (let y=0;y<rows;y++) for (let x=0;x<cols;x++) {
            const j=2*(y*sceneWidth+x), i=y*cols+x;
            const head=faceFlower[(samples[j] || samples[j+1] || samples[j+sceneWidth] || samples[j+sceneWidth+1])>>>24];
            if (head && lum[i]>=BLACK) sums[head-1]+=(ink[i]&255)+(ink[i]>>8&255)+(ink[i]>>16&255);
          }
          return sums;
        },
        tips() { return slots.map(s=>s.tip.slice()); },
        bands() {
          const saved=ctx.stroke, lines=[];
          ctx.stroke=()=>{
            if ((ctx.lineWidth===6 || ctx.lineWidth===10) && ['#100817','#d2c5da',...seatColors].includes(ctx.strokeStyle))
              lines.push([ctx.strokeStyle,ctx.lineWidth,ctx.globalAlpha]);
          };
          try { render(); } finally { ctx.stroke=saved; }
          return lines;
        },
        authorInk() {
          const palette=new Set(seatColors), hits=[];
          const saved={};
          for (const name of ['stroke','fill','fillText','fillRect']) {
            saved[name]=ctx[name];
            ctx[name]=(...args)=>{
              const style=name==='stroke'?ctx.strokeStyle:ctx.fillStyle;
              if (palette.has(style)) hits.push([name,style]);
              return saved[name].apply(ctx,args);
            };
          }
          try { render(); } finally { Object.assign(ctx,saved); }
          return hits;
        },
        ecoInk() {
          const calls=[], saved={};
          for (const name of ['stroke','fill','fillRect','fillText']) {
            saved[name]=ctx[name];
            ctx[name]=(...args)=>calls.push([name,ctx.globalAlpha,name==='stroke'?ctx.strokeStyle:ctx.fillStyle,...args]);
          }
          try { drawEcoEvents(); } finally { Object.assign(ctx,saved); }
          return calls;
        },
        fallerStarts() { return fallers.map(f=>({x:f.start,cols,a:f.credit?.a??f.seat??null,headColor:f.headColor})); },
        leafSectors() { return Array.from(leafDroops); },
        ecoPetals() { return petals.filter(p=>p.eco).length; },
        hiddenHeads(before) {
          return samples.some((c,i)=>before[i] && (c>>>24)>=OBJECT_FACE && (c>>>24)<OBJECT_FACE+6);
        },
        ring() { return samples.some(c=>(c>>>24)===TABLE_FACE+2); },
        coverage(slot) {
          let ghost=0,solid=0;
          const state=typeof surfaceState==='undefined' ? surfaceTriangle : surfaceState;
          for (let j=0;j<samples.length;j++) if ((samples[j]>>>24)===OBJECT_FACE+slot) {
            if (state[j]<0) ghost++; else solid++;
          }
          return {ghost,solid};
        }
      };
      window.__kf =`).replace('surfaceLetters.fill(null);','surfaceLetters.fill(null); letterCells.length=0;')
        .replace('surfaceLetters[cell]=letter.mask;',
          'letterCells.push({cell,slot:view.slot,row:Math.floor(letter.index/TEXTURE_COLS)}); stamped[view.slot].add(letter.index); surfaceLetters[cell]=letter.mask;') : page;
    // Wrap the actual stream after each seed, including the unseeded first frame.
    const instrumented = options.ritual ? source.replace('} else random = Math.random;', `} else random = Math.random;
      const nextRandom = random;
      random = () => { window.draws++; return nextRandom(); };`).replace('  window.__kf =', `
      window.muteVoice = () => { life.voice = false; };
      const originalTone = tone;
      tone = (...args) => { window.tones++; return originalTone(...args); };
      const start = startArticle;
      startArticle = (...args) => { window.starts++; return start(...args); };
      window.__kf =`) : source;
    if (options.ritual) Object.assign(platform, {draws:0, starts:0, tones:0});
    vm.compileFunction(instrumented, Object.keys(platform))(...Object.values(platform));
  } else vm.runInNewContext(script, platform, { filename: 'app/index.html' });
  return Object.assign(clientView, { platform, k: platform.__kf, inspect:platform.inspectTable, element, drawn, frame: now => raf(now),
    dispatch: (name, event) => (listeners.get(name) || []).forEach(fn => fn(event)) });
}
const read = () => JSON.parse(disk.get(roomKey) || '{}');
const state = (c) => c.k.state();
const hash = (c) => state(c).mp.hash;
function roomBooks(c) {
  const r = c.k.room;
  return JSON.stringify([r.heads(),r.accounts(),r.heads().map(h=>r.history(h.slot,h.born))]);
}
function agree(clients) {
  assert.equal(new Set(clients.map(roomBooks)).size,1,'identical room poses, histories and seat totals');
  assert.equal(new Set(clients.map(hash)).size, 1, 'logic hashes');
  assert.equal(new Set(clients.map(c => state(c).dry)).size, 1, 'projected dryness');
  assert.equal(new Set(clients.map(c => state(c).plea)).size, 1, 'bouquet voice');
  assert.equal(new Set(clients.map((c) => state(c).mp.cursor)).size, 1, 'cursors');
  assert.equal(
    new Set(clients.map((c) => JSON.stringify(state(c).flowers.map(({ open, held, hue, ...logic }) => logic)))).size,
    1,
    'visible flowers'
  );
}
async function advance(clients, ms) {
  await sleep(65);
  clock += ms;
  for (const timer of intervals)
    if (timer.next <= clock) {
      timer.next = clock + timer.ms;
      await timer.fn();
    }
  for (const c of clients) c.k.advance(0.02);
  await sleep(40);
}
async function type(c, text) {
  c.k.feed(text);
  await sleep(105);
  clock++;
}

function testPointerPour() {
  const c = client(false,false,{benchmark:true,inspect:true,deny:true});
  const ref = client(false,false,{benchmark:true,inspect:true,deny:true});
  const {k} = c;
  for (const phrase of ['恨透了','不快樂','非常開心','not happy','very happy','Not very happy','not the happy',
    'not only happy', "can't not love", 'not not sad', '我不是不開心']) {
    k.reset(42); ref.k.reset(42);
    k.feed(phrase);
    assert.equal(k.state().pointerPhrase, phrase, 'ready at keyboard release');
    for (let round=0; round<2; round++) {
      for (let i=0; i<phrase.length; i++) {
        k.tap(.04);
        assert.equal(k.state().pointerIndex, (i+1)%phrase.length);
        assert(c.inspect.water().glyphs.endsWith(phrase.slice(0,i+1)), 'one glyph per beat, in order');
      }
    }
    ref.k.feed((phrase+'\n').repeat(3));
    assert.deepEqual(c.inspect.water(),ref.inspect.water(),phrase+' has the same ink and readings as three typed copies');
    assert.equal(k.state().typed,phrase.length*3);
  }
  k.reset(42); ref.k.reset(42); k.feed('愛'); ref.k.feed('愛');
  const down={button:0,isPrimary:true,pointerId:7,pointerType:'mouse',clientX:270*.04,clientY:260*.12,preventDefault(){}};
  c.element('view').handlers.pointerdown(down); c.element('view').handlers.pointerup(down);
  ref.k.tap(.04);
  assert.deepEqual(c.inspect.water(),ref.inspect.water(),'a real canvas tap and the hook take the same path');
  k.reset(2); k.feed('qzxv!'); k.tap(.04);
  assert(c.inspect.water().glyphs.endsWith('雨') && k.state().pointerPhrase==='雨');
  k.feed('happy! qzxv'); k.tap(.02);
  k.advance(1);
  assert.equal(k.state().pointerIndex,0);
  assert(c.inspect.water().glyphs.endsWith('qzxvhappy'),'one slow click completes the word');
  k.feed(' not '); k.tap(.02); k.advance(1);
  assert.deepEqual(c.inspect.water().readings.at(-1),c.inspect.water().readings.at(-2),'a hanging negation cannot reach the next pour');
  k.tap(.02); k.feed('moon!'); k.advance(1);
  assert(c.inspect.water().glyphs.endsWith('hmoon!'),'keyboard cancels the remaining glyphs');
  k.scene('wave',0);
  const count=k.state().typed;
  k.tap(.02); assert.equal(k.state().focus,null); assert.equal(k.state().typed,count);
  k.demo('daffodils'); k.advance(6);
  assert.equal(k.state().pointerPhrase,'雨');
  k.demo(null); k.feed('happy'); k.reset(42);
  assert.equal(k.state().pointerPhrase,'雨');
  k.feed('happy '); k.tap(.04); k.tap(.04);
  const ime=c.element('kb').handlers;
  ime.compositionstart(); k.advance(.5); ime.compositionend({data:'tea '});
  assert.equal(k.state().pointerPhrase,'tea');
  assert.deepEqual(c.inspect.water().readings.at(-1),{v:k.sem('tea').v,a:k.sem('tea').a,c:k.sem('tea').c,f:k.sem('tea').f},
    'IME takeover reads its own word after a partial pour');
}

function testWeightedTags() {
  for (const reduced of [false,true]) {
    const c = client(false,false,{benchmark:true,inspect:true,deny:true,reduced});
    const k = c.k, word = '恨';
    k.reset(42); k.feed('恨透了'); k.advance(.35);
    const anchor = c.inspect.tagInk(word).anchor;
    let sag = 0, drop = 0;
    for (let repeat = 1; repeat <= 7; repeat++) {
      k.tap(.04); k.advance(.45);
      assert.equal(k.state().heavy.length,1);
      const h = k.state().heavy[0], ink = c.inspect.tagInk(word);
      assert.equal(h.word,word); assert.equal(h.weight,repeat/8);
      assert(!h.falling && !h.fallen && h.sag > sag && h.drop > drop);
      assert.equal(ink.anchor,anchor);
      assert.equal(ink.paths.length,1);
      const [,ay,,cy,,ey] = ink.paths[0];
      assert(Math.abs((2*cy-ay-ey)/4-h.sag)<1e-6, 'hook reports the painted midpoint sag in CSS pixels');
      sag = h.sag; drop = h.drop;
    }
    assert(c.inspect.readersOf(word).length > 1, 'neighbouring flowers received these readings');
    assert.equal(k.state().tags.filter(t=>t.word===word).length,1);
    if (!reduced) {
      const {shapes} = c.inspect.petalInk();
      assert(shapes.length>=6 && shapes.length<=18,'a steady pointer pour thins repeated showers');
    }
    k.tap(.04); k.advance(.46);
    const h = k.state().heavy[0], released = c.inspect.tagInk(word);
    assert.equal(h.weight,1); assert.equal(h.falling,!reduced); assert.equal(h.fallen,reduced);
    assert.equal(released.paths.length,reduced ? 0 : 2,'the intact thread has parted');
    // Both DOM overlays protect the same pixels through the break and landing.
    const ime = c.element('ime'), chip = c.element('focusChip'), view = c.element('view');
    const oldBounds = [view,ime,chip].map(node=>node.getBoundingClientRect);
    view.getBoundingClientRect = () => ({left:10,top:20,width:270,height:260});
    ime.getBoundingClientRect = () => ({left:30,top:40,width:80,height:20});
    chip.getBoundingClientRect = () => ({left:110,top:200,width:45,height:24});
    ime.classList.add('on'); chip.hidden = false;
    const clipped = c.inspect.clippedInk(word);
    const firstTag = clipped.findIndex(ink=>ink.tag);
    assert(firstTag>=3 && clipped.slice(firstTag).every(ink=>ink.tag),
      'the light petals are painted underneath the breaking keyword');
    for (const {holes} of clipped) assert.deepEqual(holes,[[97,177,51,30],[17,17,86,26]]);
    ime.classList.remove('on'); chip.hidden = true;
    [view,ime,chip].forEach((node,i)=>node.getBoundingClientRect=oldBounds[i]);
    if (reduced) {
      const still = released.ink[0], mark = released.ink.at(-1);
      k.advance(.04);
      assert.deepEqual(c.inspect.tagInk(word).ink[0],still);
      assert(mark.y > still.y && k.state().heavyDrops === 1);
    } else {
      const y0 = released.ink[0].y;
      k.advance(.12); const y1 = c.inspect.tagInk(word).ink[0].y;
      k.advance(.12); const y2 = c.inspect.tagInk(word).ink[0].y;
      assert(y1>y0 && y2-y1>y1-y0,'the detached bitmap accelerates');
    }
    k.feed('恨透了。'.repeat(4)); k.advance(.8);
    assert(k.state().heavy[0].fallen && k.state().heavyDrops === 1);
    assert(!k.state().tags.some(t=>t.word===word));
    k.advance(1.4);
    assert.deepEqual(k.state().heavy,[]);
    k.feed('恨透了。'); k.advance(.3);
    assert(k.state().tags.some(t=>t.word===word) && !k.state().heavy.length, 'relinks light');
    k.feed('恨透了。'); k.advance(.3);
    assert.equal(k.state().heavy[0].weight,1/8); assert.equal(k.state().heavyDrops,1);

    k.reset(9); k.feed('book book '); k.advance(.05);
    const early = k.state().heavy[0];
    if (reduced) assert.equal(early.weight,1/8);
    else assert(early.weight>0 && early.weight<1/8);
    k.advance(.2); const held = k.state().heavy[0];
    k.advance(3.7); assert.deepEqual(k.state().heavy[0],held);
    k.advance(2); const easing = k.state().heavy[0];
    assert(easing.weight>0 && easing.weight<held.weight && easing.sag<held.sag);
    k.advance(1); assert(k.state().heavy[0].weight<easing.weight);
    k.advance(6); assert.deepEqual(k.state().heavy,[]);
    assert.equal(k.state().scenes[0].n,10,'each reading fed its object once');

    k.reset(9); k.feed('hate '.repeat(8)+'hate'); k.advance(1.5);
    assert.equal(k.state().heavy[0].weight,7/8,'an idle Latin preview cannot break the thread');
    k.feed('xyz '); k.advance(1); assert.equal(k.state().heavyDrops,0);
    k.feed('hate '); k.advance(1); assert.equal(k.state().heavyDrops,1);
    k.reset(9); k.feed('joy joy love love hate hate rain rain '); k.advance(.3);
    assert.equal(k.state().heavy.length,3);
    k.feed(('joy love hate rain ').repeat(7)); k.advance(1);
    assert.equal(k.state().heavyDrops,3);
    k.reset(9); k.feed('雨。'.repeat(8)); k.advance(.3);
    assert.equal(k.state().heavy[0].weight,7/8,'Han discovery and lexical reading count once');
    k.demo('congcong'); k.advance(3); assert.deepEqual(k.state().heavy,[]);
  }
  console.log('Passed linked tag sag, cross-flower repeats, continuous easing, split thread, accelerating fall, single landing, relink and reduced motion.');
}

function testFlyingWords() {
  const options={benchmark:true,inspect:true,deny:true,width:390,height:844,dpr:3};
  const animated=client(false,false,options);
  const reduced=client(false,false,{...options,reduced:true,glow:false});
  for (const c of [animated,reduced]) {
    c.k.reset(42); c.k.feed('love love love ');
    assert.deepEqual(state(c).petalWords,['love']);
    assert(c.inspect.readersOf('love').includes(c.inspect.releases()[0].slot));
  }
  assert.equal(state(animated).wordPetals,6);
  assert.equal(state(reduced).wordPetals,0);
  assert.equal(hash(animated),hash(reduced));
  assert.equal(state(animated).fed,0);
  const still=reduced.inspect.petalInk();
  reduced.k.advance(1);
  assert.deepEqual(reduced.inspect.petalInk(),still,'the reduced-motion petals and whole reading hold still');
  assert.equal(still.shapes.length,6); assert.equal(still.labels[0].word,'love');
  reduced.k.advance(2);
  assert.deepEqual(state(reduced).petalWords,[]);
  assert.equal(state(reduced).glow,0);
  animated.k.advance(1.95);
  const first=animated.inspect.petalInk();
  assert.equal(first.shapes.length,6);
  assert.equal(first.labels[0].word,'love');
  assert(first.labels[0].alpha>.85);
  assert.equal(state(animated).glow,.30);
  animated.k.advance(1.05);
  const next=animated.inspect.petalInk();
  assert(next.labels[0].alpha>.85,'the complete word stays legible between the petals');
  assert(first.shapes.every((p,i)=>p.tilt!==next.shapes[i].tilt));
  assert(first.shapes.some((p,i)=>p.y>next.shapes[i].y),'some petals lift after departure');
  assert(first.shapes.some((p,i)=>Math.sign(p.width)!==Math.sign(next.shapes[i].width)),'faces turn over');
  assert(Math.max(...next.shapes.map(p=>p.alpha))-Math.min(...next.shapes.map(p=>p.alpha))>.2);
  assert(first.labels[0].tilt!==0 && Math.abs(first.labels[0].tilt)<.06);
  assert(first.shapes.some(p=>p.size>=56*.83*.98));
  assert(Math.max(...next.shapes.map(p=>p.x))-Math.min(...next.shapes.map(p=>p.x))>=60*.83);
  assert.equal(animated.inspect.lightAt(-100,-100),0);
  assert(next.shapes.some(p=>animated.inspect.lightAt(p.x,p.y)>0),'ink samples the lit scene');
  animated.k.advance(7);
  assert(state(animated).rested.length>0 && state(animated).wordPetals>0,'staggered touchdown');
  animated.k.advance(3);
  const rest=state(animated).rested;
  assert.equal(rest.length,6); assert.deepEqual(state(animated).petalWords,[]);
  assert(rest.every(p=>p.y===-1.04 && Math.hypot(p.x,p.z)>.48 && Math.hypot(p.x,p.z)<1.1));
  assert.equal(animated.inspect.petalInk().shapes.length,0);
  const pixels=animated.inspect.restPixels();
  assert(pixels.length>0,'petals win real raster samples');
  animated.inspect.turn(2.3);
  assert.notDeepEqual(animated.inspect.restPixels(),pixels,'table rotation moves the mesh');
  assert.deepEqual(state(animated).rested,rest,'turning leaves the world coordinates fixed');
  assert([0,.8,1.6,2.4,3.2,4,4.8,5.6].some(angle=>{
    animated.inspect.turn(angle);
    return animated.inspect.hiddenRestSamples()>0;
  }),'nearer scene geometry hides part of a resting petal');
  reduced.k.advance(10);
  assert.equal(state(reduced).rested.length,6,'the quiet reading also leaves six still impressions');
  animated.k.advance(17);
  assert(state(animated).rested.every((p,i)=>p.age>rest[i].age+16 && p.opacity<rest[i].opacity));
  animated.k.advance(10);
  assert.deepEqual(state(animated).rested,[]);
  animated.k.feed('joy hate ');
  const [bright,dark]=animated.inspect.releases();
  assert(bright.rise>dark.rise && bright.drift>dark.drift && bright.span>dark.span);
  animated.k.feed('love sorrow book snow tea moon happy summer river light ');
  assert.equal(state(animated).petalWords.length,6);
  assert.equal(state(animated).wordPetals,36);
  animated.k.energy(1); animated.k.advance(3);
  assert(state(animated).glow>.49);
  animated.k.advance(10);
  assert.equal(state(animated).wordPetals,0);
  assert.equal(state(animated).rested.length,12,'the wood holds at most twelve');
  animated.k.reset(42); animated.k.feed('x'.repeat(72)); animated.k.advance(13);
  assert.equal(state(animated).idlePetals,0);
  animated.k.advance(12);
  assert.equal(state(animated).idlePetals,1);
  assert.deepEqual(state(animated).petalWords,[]);
  animated.k.advance(10);
  assert.equal(state(animated).rested.filter(p=>!p.word).length,1);
  assert.equal(state(animated).typed,72);
  assert.equal(state(animated).fed,72);
  animated.k.reset(42); animated.k.feed('rain'); animated.k.advance(1.6);
  assert.deepEqual(state(animated).petalWords,['rain']);
  animated.k.advance(12); assert.equal(state(animated).rested.length,6);
  animated.k.feed('xyz ');
  assert.deepEqual(state(animated).rested,[]);
  assert.equal(state(animated).wordPetals,0,'extending a provisional word withdraws every petal');
  animated.k.scene('wave',0);
  animated.k.feed('joy hate love snow ');
  animated.k.advance(.9);
  const labels=animated.inspect.petalInk().labels;
  assert.equal(labels.length,4);
  for (const [i,line] of labels.entries()) for (const next of labels.slice(i+1))
    assert(Math.abs(line.y-next.y)>14,'simultaneous readings on one object have separate baselines');
  console.log('Passed word-petal origin, readable flight, repeat thinning, caps, valence, landing, provisional withdrawal and still reading.');
}

function testBramble() {
  const c = client(false, false, {benchmark:true}), {k} = c;
  const bramble = () => k.state().bramble, level = () => bramble().value;
  k.reset(42);
  k.feed('tired afraid bad calm stone ');
  assert.equal(level(), 0, 'mild and neutral words leave the bouquet alone');
  k.feed('sad hate grief ');
  k.advance(3);
  assert.equal(level(), 6);
  assert.equal(bramble().canes, 0, 'three hard words are not yet a bramble');
  k.feed('pain ');
  k.advance(3);
  assert.equal(level(), 8);
  assert.equal(bramble().canes, 1, 'the fourth brings the first cane');
  assert.deepEqual(Array.from(bramble().held), []);
  k.feed('不開心。我不是不開心。');
  assert.equal(level(), 9, 'corrected negations count by what they mean');
  k.feed('joy ');
  k.advance(3);
  assert.equal(level(), 7);
  assert.equal(bramble().canes, 0, 'a warm word takes the young cane back');
  k.feed('hate '.repeat(15));
  k.advance(9);
  assert.equal(level(), 24, 'the level saturates');
  assert.deepEqual(Array.from(bramble().held), [1, 2, 4, 0]);
  const held = k.state().flowers[1];
  assert(bramble().sound && bramble().triangles > 0 && bramble().triangles < 2000, 'every cane and thorn has finite geometry');
  assert(held.held > .9, 'a held cup is drawn outward');
  assert.equal(k.state().flowers[0].held, .5, 'the last canes hold more lightly');
  assert.equal(k.state().flowers[3].held, 0, 'and the centre flower is never held');
  assert.equal(held.open, 1, 'and stays fully open');
  k.feed('love '.repeat(5));
  k.advance(5);
  assert.equal(level(), 14);
  k.feed('joy ');
  k.advance(2);
  assert.deepEqual(Array.from(bramble().held), [], 'a cane lets go below its own threshold');
  k.feed('hurt ');
  k.advance(2);
  assert.deepEqual(Array.from(bramble().held), [1], 'warm words free the later flowers first');
  k.feed('joy '.repeat(9));
  assert.equal(level(), 0);

  k.reset(42);
  k.feed('hate '.repeat(3) + 'hate');
  k.advance(1.6);
  assert.equal(level(), 8, 'a paused word previews its weight');
  c.dispatch('pagehide');
  assert.equal(k.saved().bramble, 6, 'an autosave during the pause keeps the confirmed level');
  k.feed('xq ');
  assert.equal(level(), 6, 'extending the spelling withdraws it');
  k.feed('hate');
  k.advance(1.6);
  c.dispatch('pagehide');
  k.feed(' ');
  assert.equal(level(), 8);
  c.dispatch('pagehide');
  const saved = k.saved();
  assert.equal(saved.bramble, 8);
  assert(saved.flowers.every(row => row.every(Number.isFinite)));
  const reload = client(false, false, {benchmark:true});
  assert.equal(reload.k.state().bramble.value, 8);
  assert.equal(reload.k.state().bramble.canes, 1, 'a returning bouquet already has its cane');
  disk.set('keyfall.shape.v1', JSON.stringify({...saved, bramble:99}));
  const odd = client(false, false, {benchmark:true});
  assert.equal(odd.k.state().bramble.value, 0);
  assert.equal(odd.k.state().flowers.length, reload.k.state().flowers.length, 'an invalid level does not cost the flowers');
  for (const reduced of [false, true]) {
    const still = client(false, false, {benchmark:true, reduced});
    still.k.reset(42);
    still.k.feed('grief '.repeat(12));
    if (!reduced) still.k.advance(9);
    else still.k.advance(.05);
    assert.deepEqual(Array.from(still.k.state().bramble.held), [1, 2, 4, 0], 'reduced motion takes the final pose at once');
  }
  k.reset(42);
  console.log('Passed bramble thresholds, release, saturation, held cups, previews, numeric save and reduced motion.');
}

async function testWeedsRoom() {
  const a=client(), b=client(true,true,{reduced:true}), watcher=client(), group=[a,b,watcher];
  assert(await a.k.join(0,'亂')); assert(await b.k.join(1,'草')); assert(await watcher.k.watch());
  await type(a,'asdf jkl; qwer uiop zxcv bnm ');
  await advance(group,1300); agree(group);
  const first=state(a).ecology.weeds;
  assert(first>=3,'one seat mashing raises weeds for the whole table');
  for (const x of group) { assert.equal(state(x).ecology.weeds,first); assert.equal(state(x).ecology.biome,'weeds'); }
  // The thicket remembers whose it is: all of it is the first seat's so far.
  for (const x of group) assert.equal(state(x).weedBy,first+',0,0');
  assert(b.element('sEco').textContent.includes('多半是亂打的'),b.element('sEco').textContent);
  assert(state(b).weedShare.split(',')[0]>2 && state(b).weedShare.split(',')[1]<.5,'that seat has the tall thicket');
  await type(b,'lkjhgfdsa poiuytrewq mnbvcxz ㄚㄚㄚㄚㄚㄚ ');
  await advance(group,1300); agree(group);
  const both=state(a).ecology.weeds;
  assert(both>first+1.5,'another seat adds to the same thicket');
  {
    const by=state(a).weedBy.split(',').map(Number);
    assert(by[1]>1.5 && by[2]===0 && Math.abs(by[0]+by[1]-both)<.01,'each seat keeps its own share: '+by);
    for (const x of group) assert.equal(state(x).weedBy,by.join(','));
  }
  assert.equal(state(b).weedsShown,both,'reduced motion shows the level at once');
  const late=client();
  assert(await late.k.watch());
  await advance([...group,late],0);
  assert.equal(hash(late),hash(a));
  assert.equal(state(late).ecology.weeds,both,'a late watcher receives the weeds');
  await type(b,'the warm morning light is gentle and i love this quiet garden ');
  await type(a,'happy and grateful for hope and joy ');
  await advance([...group,late],1300); agree(group);
  assert(state(a).ecology.weeds<both-3,'either seat can clear it by saying something');
  {
    const by=state(late).weedBy.split(',').map(Number);
    assert(Math.abs(by[0]+by[1]+by[2]-state(a).ecology.weeds)<.02,'the shares shrink together with the weeds: '+by);
  }
  for (const x of [...group,late]) assert.equal(state(x).ecology.weeds,state(a).ecology.weeds);
  assert.notEqual(state(a).ecology.biome,'weeds');
  await late.k.solo(); await b.k.leave(); await a.k.leave(); await watcher.k.solo();
  console.log('Passed shared weeds across seats, a late arrival and clearing by either writer.');
}

// Zhuyin typed with the keyboard left in English comes back as the Chinese it was meant to be.
async function testZhuyin() {
  const {k, element} = client(false, true, {benchmark:true});
  for (const [keys, heard] of [
    ['su3cl3','你好'], ['ji3g4','我是'], ['ji394su3','我愛你'], ['5j/ jp6','中文'], ['ru8 u.6','加油'],
    ['ji3rup wu0 cp3d9 vup ','我今天很開心'], ['ji3cp3s06eji4u,3cp3c94q84','我很難過也很害怕'],
    ['njo b06cp3xo4,204g4ji3cp3dj94xk4','雖然很累但是我很快樂'], ['su3cl3, ji3cp3d9 vup .','你好我很開心'],
    ['ji3wl3u04vu84m3wu0 ','我討厭下雨天'], ['su3cl3 hello world','你好']
  ]) assert.equal(k.zhuyin(keys).heard, heard, keys);
  assert(k.zhuyin('ji3rup wu0 cp3d9 vup ').words.includes('開心+'), 'a decoded word carries its reading');
  assert(k.zhuyin('ji3wl3u04vu84m3wu0 ').words.includes('討厭-'));
  assert(k.prose('ji3rup wu0 cp3d9 vup , vu,4vu,4su3qo6ji3.').v > 0, 'a glad sentence in zhuyin keys reads glad');
  assert(k.prose('ji3cp3s06eji4u,3cp3c94q84').v < 0, 'a sad one reads sad');
  assert(k.prose('njo b06cp3xo4,204g4ji3cp3dj94xk4').v > 0, 'the turn after 但是 still leads');
  assert.equal(k.prose('ji3rup wu0 cp3d9 vup , vu,4vu,4su3qo6ji3.').weeds, 0, 'and none of it is mashing');
  // English, numbers and mashing are left exactly as they were.
  for (const text of [
    'to do so go up', 'i am tired, and i am angry, and i do not know why.', 'The quick brown fox jumps over the lazy dog.',
    'h3ll0 w0rld', 'su3', '2024 12 10 3 4 5', 'ok. so, what do u think?', 'a, b, c. so, do.', 'e.g. this is u. ok.',
    'asdf jkl; asdf jkl; asdfghjkl', 'qwer uiop qwerty zxcv bnm,./', 'dfghjkdfghjk 1234567890-='
  ]) assert.equal(k.zhuyin(text).heard, '', text);
  assert.equal(k.prose('asdf jkl; asdf jkl; asdfghjkl qwer uiop qwerty zxcv bnm,./').biome, 'weeds');
  assert.equal(k.zhuyin('su3cl3 hello world').words.join(' '), '你好+ hello+ world', 'English right after it reads as English');

  // Typed live: the keys fall as themselves, the words are read as Chinese.
  k.reset(7);
  k.feed('su3cl3');
  assert.equal(k.state().zhuyin, 2);
  assert(element('toast').textContent.includes('你好'), 'the decoded words are shown once heard');
  k.feed('ji3cp3d9 vup ');
  k.advance(2.5);
  assert.equal(k.state().zhuyin, 6);
  assert.equal(k.state().held, 0, 'a rest lets the last word through');
  assert(k.state().ecology.v > 0 && k.state().ecology.weeds === 0);
  // A rest in the middle of a syllable waits for its tone.
  k.feed('su3cl');
  k.advance(2.5);
  assert.equal(k.state().held, 2);
  k.feed('3 ');
  k.advance(2.5);
  assert.equal(k.state().zhuyin, 8);
  assert.equal(k.state().held, 0);
  // A word left unfinished goes back to being letters, and still previews at a rest.
  k.reset(8);
  k.feed('up');
  assert.equal(k.state().held, 2, 'ㄧㄣ so far');
  k.advance(2.5);
  assert.equal(k.state().held, 0);
  k.feed('set ');
  k.advance(2.5);
  assert.equal(k.state().zhuyin, 8, 'nothing more was decoded');
  assert(k.state().tags.some(t => t.word === 'upset'), 'the rest previewed up, and the word went on to upset');
  // Mashing raised weeds; a sentence in zhuyin keys wears them back like any other sentence.
  k.reset(9);
  k.feed('qzxvjklm '.repeat(6));
  k.advance(2.5);
  const wild = k.state().ecology.weeds;
  assert(wild >= 3);
  k.feed('ji3rup wu0 cp3d9 vup , vu,4vu,4su3qo6ji3. ji3cp3dj94xk4 ');
  k.advance(2.5);
  assert(k.state().ecology.weeds < wild - 1.5, 'decoded sense clears weeds');

  const a=client(), b=client(true,true,{reduced:true}), watcher=client(), group=[a,b,watcher];
  assert(await a.k.join(0,'注')); assert(await b.k.join(1,'音')); assert(await watcher.k.watch());
  await type(a,'ji3rup wu0 cp3d9 vup , vu,4vu,4su3cl');
  await advance(group,300); agree(group);
  const late=client();
  assert(await late.k.watch());
  await advance([...group,late],0);
  assert.equal(hash(late),hash(a),'a syllable still waiting for its tone travels in the checkpoint');
  await type(a,'3 ');
  await type(b,'asdf jkl; qwer uiop ');
  await advance([...group,late],1500); agree([...group,late]);
  const words=state(a).tags.map(t=>t.word);
  assert(words.includes('開心') && words.includes('謝謝你'),'every client reads the same decoded words: '+words.join(' '));
  for (const x of [...group,late]) assert.equal(state(x).tags.map(t=>t.word).join(' '),words.join(' '));
  await late.k.solo(); await b.k.leave(); await a.k.leave(); await watcher.k.solo();
  console.log('Passed zhuyin keys read as Chinese, English and mashing left alone, live typing, rests, and shared decoding.');
}

// How the keys arrive is a reading of its own.
function testRhythm() {
  const {k, element} = client(false, true, {benchmark:true});
  const tap = (text, gap) => { for (const c of text) { k.feed(c); k.advance(gap); } };
  k.reset(3);
  assert.equal(k.state().rhythm.reading, '');
  tap('the quiet garden is warm and gentle today ', .2);
  assert.equal(k.state().rhythm.reading, '流暢', 'an even hand');
  assert.equal(element('sRhythmWrap').hidden, false);
  assert.equal(element('sRhythm').textContent, '流暢');
  assert(k.state().rhythm.pace < 1.15);
  tap('and then it all comes out at once without stopping', .05);
  assert.equal(k.state().rhythm.reading, '急促', 'a rush');
  assert(k.state().rhythm.pace > 1.2, 'a rush quickens the sway and the weather');
  tap(' i think that', .2);
  k.advance(4);
  tap(' maybe', .2);
  k.advance(4);
  tap(' i ', .2);
  assert.equal(k.state().rhythm.reading, '遲疑', 'stopping twice inside a sentence');
  assert(k.state().rhythm.pace < 1, 'a doubt holds them back');
  k.advance(9);
  assert.equal(k.state().rhythm.reading, '', 'the reading fades when the typing stops');
  assert.equal(element('sRhythmWrap').hidden, true);
  k.reset(4);
  tap('one slow word. ', .9);
  k.advance(4);
  tap('then another. ', .9);
  assert.equal(k.state().rhythm.reading, '徐緩', 'a slow hand; a rest after a full stop is only a breath');
  assert.equal(k.state().rhythm.hesitation, 0);
  assert(!JSON.stringify(k.saved() || '').includes('rhythm'), 'rhythm is never saved');
  console.log('Passed typing rhythm: even, rushed, hesitant and slow hands, fading, and nothing saved.');
}

function testFeelings() {
  const c = client(false, false, {benchmark:true}), {k, element} = c;
  const types = k.feelings();
  assert.equal(types.length, 10);
  assert.equal(types.map(x => x.name).join(''), '喜愛靜望念哀怒懼失驚');
  assert.equal(new Set(types.map(x => x.kind)).size, 10, 'every feeling wears a flower of its own');
  // 1. a word has a type
  const typed = {開心:1, 快樂:1, happy:1, laughing:1, 愛:2, 擁抱:2, love:2, kisses:2, 平靜:3, 安靜:3, calm:3, peaceful:3,
    希望:4, 期待:4, hope:4, dreams:4, 思念:5, 回憶:5, remember:5, memories:5, 難過:6, 寂寞:6, sad:6, lonely:6,
    生氣:7, 憤怒:7, angry:7, hated:7, 害怕:8, 焦慮:8, afraid:8, worried:8, 失去:9, 告別:9, lost:9, goodbye:9,
    驚訝:10, 忽然:10, surprise:10, suddenly:10};
  for (const [word, type] of Object.entries(typed))
    assert.equal(k.sem(word + ' ').f, type, word + ' is ' + types[type - 1].name);
  // a word no list names takes its type from its numbers and imagery
  assert.equal(k.sem('斷腸 ').f, 9, 'cold and of the family of loss');
  assert.equal(k.sem('mother ').f, 2, 'warm and of people');
  assert.equal(k.sem('tea ').f, 3, 'warm and quiet');
  assert.equal(k.sem('war ').f, 7, 'cold and violent');
  // a modifier that turns a word over turns its type; one that only presses keeps it
  assert.equal(k.sem('不開心').f, 6);
  assert.equal(k.sem('不難過').f, 3);
  assert.equal(k.sem('很生氣').f, 7);
  assert.equal(k.sem('非常害怕').f, 8);
  assert.equal(k.sem('not happy ').f, 6);
  assert.equal(k.sem('very happy ').f, 1);
  // 2. a flower wears the species of what it read; an unread one keeps its shape
  k.reset(7);
  const lines = ['開心 快樂 大笑 歡呼 開心', '平靜 安靜 寧靜 放鬆 安穩', '希望 期待 夢想 盼望 相信', '思念 回憶 懷念 想念 往事',
    '難過 悲傷 寂寞 傷心 哭泣', '生氣 憤怒 討厭 痛恨 生氣', '害怕 恐懼 焦慮 擔心 害怕', '失去 離別 告別 消失 失去', '驚訝 忽然 竟然 意外 驚奇'];
  for (const line of lines) { k.feed(line + ' '); k.advance(6); }
  k.advance(4);
  let flowers = k.state().flowers;
  const looks = new Set(flowers.map(f => f.look));
  for (const kind of ['sunflower', 'lotus', 'tulip', 'mum', 'bell', 'thistle', 'dandelion', 'spiderlily', 'star'])
    assert(looks.has(kind), 'a ' + kind + ' grew: ' + [...looks].join(' '));
  for (const f of flowers) {
    assert(['rose', 'peony', 'star', 'spray'].includes(f.kind), 'the shape a flower is born with is one of the four');
    const best = f.feel.indexOf(Math.max(...f.feel.slice(1)), 1);
    if (!f.sem.n) { assert.equal(f.feeling, 0); assert.equal(f.look, f.kind, 'unread: ' + f.id); }
    else if (f.special) assert.equal(f.look, f.kind, 'a discovery keeps its own flower');
    else if (f.feeling) {
      assert.equal(f.feeling, best);
      assert.equal(f.look, types[f.feeling - 1].kind);
    }
    assert.equal(f.shown, f.look, 'settled');
    assert.equal(f.feel[0], 0);
  }
  assert(flowers.slice(0, 5).every(f => f.look === f.kind && f.feeling === 0), 'the seeded five read nothing');
  // 3. the card names it
  const sunflower = flowers.find(f => f.look === 'sunflower');
  k.card(sunflower.id);
  assert.equal(element('cardKind').children[0].textContent, '向日葵');
  assert(element('cardKind').children[1].textContent.startsWith(' · 喜'));
  k.card(0);
  assert.equal(element('cardKind').children[0].textContent, '還沒讀出情感，保持原本的花形');
  k.card(null);
  // 4. only numbers are kept, and the species comes back from them
  c.dispatch('pagehide');
  const saved = k.saved();
  assert(saved.flowers.every(row => row.length === 31 && row.every(Number.isFinite)), 'thirty-one numbers a flower');
  assert([...disk.values()].every(record => !/開心|sunflower|難過/.test(record)));
  const reload = client(false, false, {benchmark:true});
  // that a flower was a discovery is not kept, so its tallies are not either: it comes back in the shape it had
  assert.equal(JSON.stringify(state(reload).flowers.map(f => [f.id, f.kind, f.look, f.shown, f.feeling, f.feel])),
    JSON.stringify(flowers.map(f => [f.id, f.kind, f.look, f.shown, f.special ? 0 : f.feeling, f.special ? f.feel.map(() => 0) : f.feel])),
    'the same species after a reload');
  assert(flowers.some(f => f.special && f.feeling), 'one of them was a discovery that had read a feeling');
  // a save from before feelings were typed keeps its readings and its born shapes
  const old = {...saved, flowers: saved.flowers.map(row => row.slice(0, 20))};
  disk.set('keyfall.shape.v1', JSON.stringify(old));
  const legacy = client(false, false, {benchmark:true});
  assert.equal(JSON.stringify(state(legacy).flowers.map(f => f.sem)), JSON.stringify(flowers.map(f => f.sem)));
  assert(state(legacy).flowers.every(f => f.look === f.kind && f.feeling === 0 && f.feel.every(n => n === 0)));
  // a tally out of range is not a save
  disk.set('keyfall.shape.v1', JSON.stringify({...saved, flowers: saved.flowers.map((row, i) => i ? row : [...row.slice(0, 30), 9])}));
  assert.equal(k.saved(), null);
  disk.set('keyfall.shape.v1', JSON.stringify(saved));
  // 5. a head turns: the old one draws in, the new one comes out; with reduced motion it simply is
  for (const reduced of [false, true]) {
    const t = client(false, false, {benchmark:true, reduced});
    const before = state(t).flowers.find(f => f.look === 'sunflower');
    assert(t.k.wear('lotus'));
    assert.equal(t.k.wear('nothing'), false);
    assert(state(t).flowers.every(f => f.look === 'lotus' && f.shown === 'lotus'));
    t.k.reset(7);
    t.k.feed('開心 快樂 '); t.k.advance(6);
    const young = state(t).flowers.find(f => f.feeling === 1);
    assert.equal(young.look, 'sunflower');
    assert.equal(young.shown, 'sunflower', 'a bud not yet up takes its species at once');
    assert(before);
  }
  k.reset();
  disk.delete('keyfall.shape.v1');
  console.log('Passed feeling types: listed and inferred words, modifiers, ten species, the card, numeric save, older saves and reduced motion.');
}
async function testFeelingRoom() {
  const a = client(), b = client(true, true, {reduced:true}), group = [a, b];
  assert(await a.k.join(0, '阿明')); assert(await b.k.join(1, '小芸'));
  await type(a, '開心 快樂 大笑 '); await advance(group, 1300);
  await type(b, '難過 悲傷 '); await advance(group, 1300);
  await advance(group, 1300);
  agree(group);
  const [sa, sb] = group.map(state);
  assert.equal(JSON.stringify(sa.flowers.map(f => [f.kind, f.look, f.feeling, f.feel])), JSON.stringify(sb.flowers.map(f => [f.kind, f.look, f.feeling, f.feel])),
    'both seats see the same species');
  const joy = sa.flowers.filter(f => f.feeling === 1), sorrow = sa.flowers.filter(f => f.feeling === 6);
  assert(joy.length && sorrow.length, 'what each seat wrote was read: ' + JSON.stringify(sa.flowers.map(f => f.feeling)));
  assert(joy.every(f => f.look === (f.special ? f.kind : 'sunflower')));
  assert(sorrow.every(f => f.look === (f.special ? f.kind : 'bell')));
  assert(sb.flowers.every(f => f.shown === f.look), 'with reduced motion a head simply is its species');
  assert(sa.flowers.filter(f => !f.feeling).every(f => f.look === f.kind));
  for (const x of group) await x.k.leave();
  console.log('Passed feeling types at a shared table: the same species on every seat.');
}
function testArticle() {
  const {k, element} = client(false, true, {benchmark:true});
  const ZH = `今天早上陽光很好，我泡了一杯茶，坐在窗邊看書。
朋友傳訊息來，說她要結婚了，我真的很替她開心！
可是掛上電話之後，房間忽然變得很安靜……
我想起去年冬天，想起那些沒有說出口的話，想起一個人走回家的夜晚。
好累。好想哭。
為什麼總是這樣？
後來雨停了，風很溫柔，月亮從雲後面出來。
我告訴自己，慢慢來，沒關係。
明天，還是要好好地開花。`;
  const names = text => k.analyze(text).sentences.map(x => x.name).join(',');
  k.reset(5);
  // 1. the reading itself: sentences, their rhythm, and a feeling that goes down and comes back
  const read = k.analyze(ZH);
  assert.equal(read.sentences.length, 10, 'one record a sentence; 好累。好想哭。 is two');
  assert.equal(read.lang, 'zh-Hant');
  assert.equal(names(ZH), '平穩,平穩,徘徊,層遞,急促,急促,急促,平穩,頓挫,平穩');
  const feel = read.sentences.map(x => x.feel);
  assert(feel[1] > .9 && feel[5] < -.6 && feel[9] > .5, 'up, down, and up again: ' + feel.join(' '));
  assert(feel[4] < feel[3] && feel[5] < feel[4], 'the fall takes more than one sentence');
  assert(feel[6] < -.4 && read.sentences[6].read === 0, 'a sentence with nothing to read keeps most of the feeling before it');
  assert.equal(read.sentences[1].label, '心暖花繁');
  assert.equal(read.sentences[5].label, '寒風激盪');
  assert(read.sentences[1].vitality > .9 && read.sentences[5].vitality < -.6, 'growth and withering follow the curve');
  assert(read.sentences[5].tension > read.sentences[0].tension + .4, 'short cries are tenser than a calm opening');
  assert.equal(read.path, '靜憶流年 → 心暖花繁 → 寒風激盪 → 歲月溫存');
  assert(read.swing > .3 && read.peak === 1);
  assert(read.lines.length > 10 && read.lines.every(line => line.length <= 22), 'long sentences are wrapped for the subtitles');
  // rhythm kinds one by one
  assert.equal(names('快跑！快！不要停！'), '急促,急促,急促');
  assert.equal(names('風，雨，雷，電，夜。'), '頓挫');
  assert.equal(names('我一直在想——也許，也許那天不該走……'), '徘徊');
  assert.equal(names('那年夏天的午後我們沿著河岸慢慢走了很久很久一直走到天色暗下來，誰也沒有先開口說要回家這件事。'), '綿長');
  assert.equal(names('我想起去年冬天，想起那些沒有說出口的話，想起一個人走回家的夜晚。'), '層遞');
  // splitting: marks alone join the sentence before; a decimal point is not a stop; blank text is nothing
  assert.equal(k.analyze('真的嗎？！\n……\n好。').sentences.map(x => x.text).join('|'), '真的嗎？！……|好。');
  assert.equal(k.analyze('It cost 3.5 dollars. Fine.').sentences.length, 2);
  assert.equal(k.analyze('   \n\n ').sentences.length, 0);
  const en = k.analyze('The morning was bright and I felt calm. Then the phone rang, and everything broke. I cried. I was so tired, so alone, so afraid... But the rain stopped. A friend came with warm bread and a gentle smile. We laughed again.');
  assert.equal(en.lang, 'en');
  assert.equal(en.sentences.length, 7);
  assert(en.sentences[0].feel > .5 && en.sentences[3].feel < -.3 && en.sentences[6].feel > .5, 'English swings too');
  assert.equal(en.sentences[3].name, '徘徊');
  // a short cold piece withers at once instead of waiting for more words
  const cold = k.analyze('我很難過。\n\n\n我很害怕。我恨這一切。');
  assert(cold.sentences[0].vitality < -.3 && cold.sentences[2].vitality === -1, 'a read piece commits early');
  // mashing inside an article is still weeds
  assert.equal(k.analyze('asdf jkl; qwer uiop zxcv. I am happy.').sentences.at(-1).biome, 'weeds');
  // the limit: 1,500 characters, stopping at a whole sentence
  const long = k.analyze('我今天很開心。'.repeat(300));
  assert.equal(long.truncated, true);
  assert.equal(long.sentences.length, 214, '214 sentences of seven characters fit in 1,500');
  assert.equal(k.analyze('好'.repeat(1600)).sentences[0].text.length, 1500, 'one endless sentence is cut at the limit');

  // 2. playback: subtitles, the caption, the ecology following sentence by sentence
  assert.equal(k.article('  ', true), false, 'nothing to read, nothing starts');
  assert.equal(k.state().article, null);
  assert.equal(k.article(ZH, true), true);
  assert.equal(element('arcWrap').hidden, false);
  assert.equal(element('demo').textContent, '停止示範');
  assert.equal(k.state().demo.id, 'article');
  let seen = new Set(), low = 1, high = -1, captions = new Set(), lines = new Set(), beats = new Set();
  for (let i = 0; i < 400 && !k.state().article.done; i++) {
    k.advance(.25);
    const s = k.state();
    if (s.ecology.label) seen.add(s.ecology.label);
    low = Math.min(low, s.ecology.vitality); high = Math.max(high, s.ecology.vitality);
    captions.add(element('recitalCaption').textContent);
    if (!s.article.done) beats.add(element('sRhythmWrap').hidden ? '' : element('sRhythm').textContent);
    lines.add(String(element('recitalPrevious').textContent || ''));
  }
  let s = k.state();
  assert.equal(s.article.done, true, 'quick reading ends well inside 100 seconds');
  assert(captions.has('〈你的文章〉 第 1／10 句 · 平穩') && captions.has('〈你的文章〉 第 6／10 句 · 急促') && captions.has('〈你的文章〉 第 10／10 句 · 平穩'), [...captions].join(' | '));
  assert([...lines].some(line => line.includes('好想哭')), 'the sentences are written as subtitles');
  assert.equal([...beats].filter(Boolean).sort().join(','), '層遞,平穩,徘徊,急促,頓挫'.split(',').sort().join(','), 'the status line names the sentence rhythm, not the writing hand');
  assert(seen.has('心暖花繁') && seen.has('寒風激盪') && seen.has('歲月溫存'), 'the table passed through ' + [...seen].join(' '));
  assert(high === 1 && low < -.5, 'it flourished and withered on the way: ' + high + ' ' + low);
  assert(s.typed >= 150 && s.tags.length >= 4, 'every character fell into the bouquet and words hang on it');
  assert.equal(s.ecology.label, '歲月溫存', 'it ends on the last sentence');
  assert(s.ecology.gain > 1, 'an article moves the whole bouquet');
  assert.equal(s.grand, false, 'the full bloom waits for the last characters');
  assert.equal(s.article.bloomed, false);
  assert.equal(s.article.ready, false, 'the last characters are still in the air');
  k.arcView(3);
  assert.equal(k.state().article.view, null, 'no looking back until they have landed');
  k.advance(6);
  assert.equal(k.state().article.ready, true);
  assert.equal(k.state().article.bloomed, true, 'once every sentence has its bouquet noted, the article ends in full bloom');
  assert.equal(k.state().grand, true);
  assert.equal(element('toast').textContent, '繁花齊放');
  assert.equal(k.state().article.view, 3, 'the point chosen too early is shown once they have');
  k.arcView(3);
  assert.equal(k.state().article.view, null);
  // the living flowers stood still while they were set aside; let the last one finish opening
  k.advance(3);
  assert.equal(element('arcWrap').hidden, false, 'the curve stays after the reading');
  assert.equal(element('demo').textContent, '示範');
  assert.equal(element('sRhythmWrap').hidden, true, 'no rhythm is shown once the reading is over');
  assert.equal(element('arcNote').textContent, '起伏 0.41 · 靜憶流年 → 心暖花繁 → 寒風激盪 → 歲月溫存 · 點曲線回看');

  // 3. looking back: the ecology, and the bouquet as it stood at that sentence
  const shape = () => {
    const s = k.state(), planted = s.flowers.filter(f => f.planted);
    return {n: planted.length, steps: planted.reduce((sum, f) => sum + f.steps, 0), tags: s.tags.map(t => t.word),
      rows: JSON.stringify(s.flowers.map(f => [f.id, f.kind, f.steps, f.open, f.goal, f.planted, f.materialCount, f.sem.n, f.sem.v]))};
  };
  const end = shape(), endSaved = JSON.stringify(k.saved());
  assert(end.n >= 15 && end.steps === end.n * 11, 'the end is in full bloom: ' + end.n + ' ' + end.steps);
  let before = {n: 5, steps: 55};
  for (let i = 0; i < 10; i++) {
    k.arcView(i);
    const at = shape();
    assert(at.n >= before.n && at.steps >= before.steps, 'the bouquet only grows from sentence to sentence: ' + i);
    assert(at.tags.every(word => end.tags.includes(word)), 'no word hangs that did not hang at the end');
    before = at;
  }
  assert(before.n === end.n && before.steps < end.steps, 'the last sentence is its own bouquet, from before the bloom: ' + before.steps + ' ' + end.steps);
  assert.equal(before.tags.join(), end.tags.join());
  k.arcView(1);
  let then = shape();
  assert.equal(String(element('sCount').textContent), '46', 'the count is the characters written by then');
  assert.equal(then.n, 9, 'five seeded flowers and four grown from 46 characters');
  assert(then.steps < end.steps - 80);
  assert.equal(then.tags.join(), '茶,開心,結婚', 'only the words that already hung and still do');
  assert.equal(k.state().article.looking, true);
  assert.equal(JSON.stringify(k.saved()), endSaved, 'what is kept is still the bouquet at the end');
  k.arcView(1);
  assert.equal(shape().rows, end.rows, 'letting go puts every flower back as it was');
  assert.equal(shape().tags.join(), end.tags.join());
  assert.equal(String(element('sCount').textContent), String(k.state().typed));
  assert.equal(k.state().article.looking, false);
  k.arcView(5);
  s = k.state();
  assert.equal(s.article.view, 5);
  assert.equal(shape().n, 14);
  assert.equal(s.ecology.label, '寒風激盪');
  assert(s.ecology.wilt > .6 && s.ecology.flourish === 0);
  assert.equal(element('arcNote').textContent, '第 6 句 · 急促 · 寒風激盪 — 好想哭。');
  assert.equal(element('sEco').textContent.includes('寒風激盪'), true, 'the status line follows');
  assert.equal(element('sRhythm').textContent, '急促');
  assert(k.state().rhythm.pace > 1.2, 'a rushed sentence quickens the sway');
  k.arcView(1);
  assert.equal(k.state().ecology.label, '心暖花繁');
  assert.equal(k.state().ecology.flourish, 1);
  k.arcView(1);
  assert.equal(k.state().article.view, null, 'the same point again lets go');
  assert.equal(k.state().ecology.label, '歲月溫存');
  k.arcView(99);
  assert.equal(k.state().article.view, null, 'a point that is not there is ignored');

  // 4. nothing of it is kept, and typing takes the table back
  const kept = JSON.stringify(k.saved() || '');
  assert(!/結婚|陽光|article|你的文章/.test(kept), 'neither the text nor the reading is saved');
  k.arcView(2);
  assert(shape().n < end.n);
  k.feed('a');
  assert.equal(k.state().article, null, 'a typed key closes the reading');
  assert.equal(shape().n, end.n, 'and the key lands in the bouquet of the end, not the one looked at');
  assert.equal(k.state().typed, 160);
  assert.equal(element('arcWrap').hidden, true);
  assert(k.state().ecology.gain === undefined, 'and the ecology is the live one again');

  // 5. stopping midway takes the curve down; a new seed too; ordinary speed is slower
  k.article(ZH, false);
  k.advance(10);
  s = k.state();
  assert(!s.article.done && s.article.at <= 1, 'ten seconds at ordinary speed is still the opening');
  k.demo(null);
  assert.equal(k.state().article, null, 'stopping a reading midway removes it');
  assert.equal(element('arcWrap').hidden, true);
  k.article(ZH, true);
  k.advance(3);
  k.reset(6);
  assert.equal(k.state().article, null, 'a new seed ends it');
  // a recital chosen afterwards is an ordinary recital
  k.article(ZH, true);
  k.advance(2);
  k.demo('zhuyin');
  assert.equal(k.state().article, null);
  assert.equal(k.state().demo.id, 'zhuyin');
  k.demo(null);

  // 6. a long piece: stems are given new heads on the way, and looking back still holds together
  k.reset(8);
  const longText = '今天陽光很好，我很開心。後來下雨了，我很難過。'.repeat(60);
  assert.equal(k.article(longText, true), true);
  for (let i = 0; i < 900 && !k.state().article.ready; i++) k.advance(.5);
  s = k.state();
  assert.equal(s.article.ready, true, 'a long piece is read to the end');
  assert.equal(s.article.n, 120);
  const longEnd = shape();
  assert.equal(longEnd.n, 38, 'every stem is in use');
  const counts = [];
  for (const i of [0, 9, 30, 31, 60, 90, 119]) {
    k.arcView(i);
    const at = shape();
    counts.push(at.n);
    assert(at.n >= 5 && at.n <= 38 && k.state().flowers.every(f => Number.isFinite(f.open) && f.open >= 0 && f.open <= 1));
    assert.equal(String(element('sCount').textContent), String(Math.floor((i + 1) / 2) * 23 + (i % 2 ? 0 : 12)), 'characters by sentence ' + i);
  }
  assert(counts[0] < counts[1] && counts[1] < counts[2] && counts[4] === 38, 'fewer flowers early on: ' + counts.join(' '));
  k.arcView(119);
  assert.equal(shape().rows, longEnd.rows, 'and the living bouquet comes back whole');
  k.reset(9);
  assert.equal(k.state().article, null);
  console.log('Passed article reading: sentences, rhythm kinds, the limit, playback, growth and withering, look-back to the bouquet of each sentence, the full bloom once the last characters land, and nothing kept.');
}


// ---- 模型判讀 ----
// The model is stood in for by a function the page calls instead of the network.
const judgeWord = (t, f, v, a, c = '無') => ({t, f, v, a, c});
const judgePart = (f, v, a, c, ...words) => ({words, f, v, a, c});
const judgeReply = (...parts) => ({parts, whole: {f: parts.at(-1).f, v: parts.at(-1).v, a: parts.at(-1).a, c: parts.at(-1).c}, echo: ''});
async function testLexicon() {
  const saved = new Map(disk);
  disk.clear();
  const page = (options = {}) => client(false,false,{benchmark:true,inspect:true,reduced:true,sessionByte:4,...options});
  const src = __dirname + '/../src/keyfall-bouquet.html', source = fs.readFileSync(src,'utf8');
  const builder = __dirname + '/../tools/build-lexicon.js', build = require(builder);
  const rows = JSON.parse(fs.readFileSync(__dirname + '/../tools/lexicon-2.json','utf8'));
  const packed = script.match(/const LEXICON_2 = "([^"]*)";/)[1];
  const current = page(), {k,inspect} = current, lex = k.lexicon;
  const first = page({lexicon:''}).inspect.lexiconTables();
  const zh = new Map(first[0]), readings = new Map(first[2]), solo = new Set(first[3]), tags = new Map(first[4]);
  const feelings = k.feelings(), seen = new Set();
  assert.equal(lex.state().version,2);
  assert.equal(lex.state().count,rows.length);
  assert(rows.length > 0);
  assert.deepEqual(rows.map(r=>r.w),rows.map(r=>r.w).sort());
  assert.equal(packed,rows.map(({w,v,a,c,f})=>{
    assert.match(w,/^(?:\p{Script=Han}{2,4}|[a-z]{3,14})$/u);
    const alias = inspect.simplify(w);
    assert(!seen.has(alias) && !zh.has(w) && !zh.has(alias) && !readings.has(w) && !solo.has(w) && !tags.has(w),w);
    seen.add(alias);
    assert([v,a,c,f].every(Number.isInteger));
    assert(Math.abs(v)<=2 && a>=0 && a<=2 && c>=0 && c<=7 && f>=1 && f<=10 && (v || a));
    assert(feelings[f-1].sign*v>=0);
    for (const spelling of new Set([w,alias])) assert.deepEqual(k.sem(spelling),{v,a,c,f,base:w},spelling);
    return w+':'+(6+3*v+a).toString(36)+c+f.toString(36);
  }).join('|'));
  require('node:child_process').execFileSync(process.execPath,[builder]);
  assert(fs.readFileSync(src).equals(Buffer.from(source)),'Rebuilding the lexicon must not change the source');
  const sample = {w:'時綿',v:2,a:0,c:4,f:4};
  for (const patch of [{w:'Aaa'},{w:'aa'},{w:'a'.repeat(15)},{w:'開'},{w:'時綿'.repeat(3)},{w:'開心'},
    {w:'开心'},{w:'happy'},{w:'sadness',v:-1,f:6},{v:3},{a:1.5},{a:3},{c:8},{f:11},{f:6},{v:0}])
    assert.throws(()=>build(source,[{...sample,...patch}]),Error,JSON.stringify(patch));
  assert.throws(()=>build(source,[sample,sample]),/Duplicate/);
  assert.throws(()=>build(source,[{...sample,w:'痛苦不堪',v:-2,f:6}]),/hold back/);
  assert.throws(()=>build(source,[sample,{...sample,w:'zenvora'}]),/order/);
  const second = inspect.lexiconTables(), names = ['zhTable','zhPrefixes','wordReadings','soloWords','tagDictionary'];
  for (const version of [1,2,1,2]) {
    const before = inspect.book();
    lex.use(version);
    assert.equal(lex.state().version,version);
    assert.notEqual(inspect.book(),before);
    const expected = version===1 ? first : second;
    names.forEach((key,i)=>assert.equal(lex.state()[key],expected[i].length));
    assert.deepEqual(inspect.lexiconTables(),expected);
    lex.use(version);
    if (version===1) for (const {w} of rows) assert.notEqual(k.sem(w)?.base,w);
  }
  // Keep a readable zhuyin pair and a non-inferred type even after the data changes.
  const lexicon = 'lumiven:c44|zenvora:456|時綿:c44|時綿開:c4a';
  const fixture = (options = {}) => page({lexicon,...options});
  const probe = fixture({lexicon:lexicon+'|寶贝你:c44|開心:456|happy:456'});
  const p = probe.k, book = () => probe.inspect.book().words.get('g au0')?.some(([w])=>w==='時綿');
  assert(book());
  for (const word of ['開心','happy','宝贝你']) assert.deepEqual(p.sem(word),k.sem(word));
  p.lexicon.use(1);
  assert(!book());
  assert.equal(p.sem('時綿'),null);
  assert.equal(p.sem('zenvora'),null);
  assert.deepEqual(probe.inspect.lexiconTables(),first);
  p.lexicon.use();
  assert(book());
  assert.deepEqual(p.sem('时绵'),{base:'時綿',v:2,a:0,c:4,f:4});
  assert.equal(p.sem('時綿開').f,10);
  assert.equal(p.sem('不時綿').v,-2);
  assert.equal(p.sem('很時綿').a,1);
  assert.equal(p.sem('not zenvora').v,1);
  assert.equal(p.sem('very zenvora').a,2);
  assert.equal(p.sem('雖然時綿').v,1);
  assert.deepEqual(probe.inspect.discourse('雖然時綿但zenvora'),[.45,1.9]);
  const entry = {g:{'1:1':[3,2,1,2]},d:Math.floor(clock/86400000)};
  disk.set('keyfall.words',JSON.stringify({v:1,w:{時綿:entry,zenvora:entry}}));
  assert.equal(page({lexicon:''}).k.judge.learn.state().active,2);
  assert.deepEqual(fixture().k.judge.learn.state().words,[]);
  disk.clear();

  const raw = data => 'u'+Buffer.from(JSON.stringify(data)).toString('base64url');
  const access = [], text = '時綿。zenvora。', old = {v:1,t:text,seed:4,quick:true};
  const chain = {v:2,eco:1,seed:4,people:[{n:''}],turns:[{a:0,t:text,quick:true}]};
  const open = async (code,version,options={}) => {
    const c = fixture({hash:'#s='+code,reads:access,mutations:access,...options});
    for (let i=0;i<100 && !c.k.share.state().data;i++) await sleep(2);
    assert(c.k.share.state().data);
    assert.equal(c.k.lexicon.state().version,version);
    const meta = c.element('shareMeta').textContent;
    assert.doesNotMatch(meta,/舊版寫的/);
    if (c.k.share.state().data.v===2) c.k.share.playAll();
    else { c.element('shareStart').onclick(); c.element('shareSkip').onclick(); }
    c.k.advance(30);
    assert.equal(c.k.share.state().phase,'letter');
    return c;
  };
  const result = c => ({
    hash:hash(c), curve:c.k.judge.read(), words:c.k.judge.state().words,
    marks:c.k.judge.read().map((_,i)=>c.k.living.mark(i)), flowers:state(c).flowers.map(f=>[f.kind,f.steps,f.feeling,f.sem])
  });
  const author = fixture(), original = page({lexicon:''});
  assert.equal(k.share.eco,2);
  for (const c of [author,original]) { assert(c.k.article(text,true)); c.k.advance(30); }
  const received = await open(raw(old),1);
  assert.deepEqual(result(received),result(original));
  assert.deepEqual(result(await open(raw({...old,x:1}),1)),result(original));
  author.element('shareArticle').onclick();
  await author.element('shareMake').onclick();
  const outgoing = author.element('shareUrl').value.split('#s=')[1];
  assert.equal((await k.share.decode(outgoing)).x,2);
  assert.deepEqual(result(await open(outgoing,2)),result(author));
  assert.notEqual(hash(original),hash(author));
  author.element('shareClose').onclick();
  author.element('articleText').value = '時綿。';
  author.element('shareDraft').onclick();
  await author.element('shareMake').onclick();
  assert.equal((await k.share.decode(author.element('shareUrl').value.split('#s=')[1])).x,2);
  const previous = await open(raw(chain),1);
  const baseline = (await open(raw(chain),1,{lexicon:''})).k.share.state().turns;
  assert.deepEqual(previous.k.share.state().turns,baseline);
  const latest = await open(raw({...chain,eco:2}),2);
  assert.notDeepEqual(latest.k.share.state().turns[0].marks,baseline[0].marks);
  for (const c of [previous,received,latest]) assert.doesNotMatch(c.element('shareMeta').textContent,/較新/);
  assert.deepEqual(access,[]);
  const archive = k.share.archive, imported = fixture({reads:access,mutations:access});
  access.length = 0;
  const input = imported.element('shareFile');
  input.files = [new Blob([archive.encode(chain)])];
  await input.onchange({target:input});
  assert.equal(imported.k.lexicon.state().version,1);
  imported.k.share.playAll(); imported.k.advance(30);
  assert.deepEqual(imported.k.share.state().turns,baseline);
  for (const c of [received,previous]) {
    const el = c.element;
    el('shareWrite').onclick();
    el('shareDraftText').value = text;
    el('shareQuick').checked = true;
    await el('sharePreviewReply').onclick();
    for (let i=0;i<500 && !el('shareCancel').hidden;i++) await sleep(5);
    c.k.advance(30);
    const draft = c.k.share.state();
    assert.equal(draft.phase,'letter');
    assert.equal(draft.thread.eco,1);
    assert.deepEqual(draft.turns[0],baseline[0]);
    assert(draft.turns[1].sentences.every(s=>s.read===0));
    await el('shareConfirm').onclick();
    const code = el('shareUrl').value.split('#s=')[1], sent = await k.share.decode(code);
    assert.deepEqual(sent,draft.thread);
    assert.deepEqual(archive.decode(archive.encode(sent)),draft.thread);
    assert.deepEqual((await open(code,1)).k.share.state().turns,draft.turns);
  }
  for (const x of [null,false,'2',0,-1,1.5,{},[]]) assert.equal(await k.share.decode(raw({...old,x})),null);
  for (const data of [{...old,x:99},{...chain,eco:99}]) {
    const future = await open(raw(data),2);
    assert.match(future.element('shareMeta').textContent,/較新的辭典/);
    assert.deepEqual(result(future),result(data.v===1 ? author : latest));
  }
  const judged = [-2,1,7,9];
  const model = {...old,t:'時綿。',j:[[judged,[['時綿',judged,0]],0,0,0,-1,-1,0,null,0,'']]};
  const model1 = await open(raw(model),1), model2 = await open(raw({...model,x:2}),2);
  assert.equal(model2.k.judge.read()[0].type,9);
  assert.deepEqual(model2.k.judge.read(),model1.k.judge.read());
  assert.deepEqual(model2.k.judge.state().words,['時綿*']);
  assert.deepEqual(access,[]);
  const group = [1,2].map(sessionByte=>client(true,true,{benchmark:true,lexicon,sessionByte}));
  disk.set('keyfall.room.r-test~12','{}');
  for (const [i,c] of group.entries()) {
    assert(await c.k.join(i,'客'+i));
    assert.equal(state(c).mp.key,'r-test~13');
    c.k.lexicon.use(1);
    assert.equal(c.k.lexicon.state().version,2);
  }
  await type(group[0],'時綿 ');
  await advance(group,1300);
  agree(group);
  for (const c of group) assert(state(c).flowers.some(f=>f.feeling===4));
  await type(group[1],'zenvora ');
  await advance(group,1300);
  agree(group);
  for (const c of group) {
    assert.deepEqual(state(c).moods.slice(0,2).map(m=>m.v),[2,-1]);
    assert(state(c).flowers.some(f=>f.feeling===6));
  }
  await type(group[0],'lumi'); await type(group[1],'ven');
  await advance(group,1300);
  agree(group);
  assert(state(group[0]).tags.some(t=>t.word==='lumiven' && t.seats.length===2));
  for (const c of group) await c.k.leave();
  assert.equal(disk.get('keyfall.room.r-test~12'),'{}');
  const seeded = version => {
    const c = page({ritual:true});
    c.k.lexicon.use(version);
    c.k.reset(728);
    c.k.feed('今天好開心。A quiet, sunny day. 雨停了。');
    c.k.advance(4);
    assert(state(c).typed>0 && c.platform.draws>0);
    return [hash(c),c.platform.draws,state(c).flowers.map(f=>f.sem)];
  };
  assert.deepEqual(seeded(1),seeded(2));
  disk.clear();
  for (const [key,value] of saved) disk.set(key,value);
  console.log('Passed lexicon versions: validation, reversible tables, replay, replies, future versions, rooms, modifiers and seeded bouquets.');
}

async function testShare() {
  const head = html.split('<script type="text/javascript">')[1].split('</script>')[0];
  const additions = [];
  for (const hash of ['#s=test', '#r-test']) {
    vm.runInNewContext(head, {location:{hash}, document:{createElement:tag=>({tag}),head:{append:n=>additions.push(n)}}});
  }
  // The share view adds its policy, and both views load the same font so the flowers look alike.
  assert.deepEqual(additions.map(n=>n.tag),['meta','link','link']);
  assert.match(additions[0].content,/default-src 'none'/);
  assert.match(additions[0].content,/font-src https:\/\/fonts\.gstatic\.com/);
  assert.doesNotMatch(additions[0].content,/connect-src|script-src[^;]*https/);
  assert.equal(additions[1].href, additions[2].href);
  assert(html.indexOf(head)<html.indexOf('src="./firebase-config.js"'));
  const resources = html.split('<script type="text/javascript">')[2].split('</script>')[0];
  const shells = [];
  for (const hash of ['#s=test', '#r-test']) {
    vm.runInNewContext(resources,{location:{hash},document:{write:s=>shells.push(s)}});
    assert.equal(shells.length,hash.startsWith('#s=') ? 0 : 1);
  }
  assert.match(shells[0],/manifest.*firebase-config/);
  const saved = new Map(disk);
  disk.clear();
  const plain = value => JSON.parse(JSON.stringify(value));
  const raw = data => 'u' + Buffer.from(JSON.stringify(data)).toString('base64url');
  const deflate = (text, options) => 'd' + require('node:zlib').deflateRawSync(text, options).toString('base64url');
  const finish = k => {
    for (let i = 0; i < 60 && !k.state().article.ready; i++) k.advance(1);
    assert(k.state().article.ready);
    k.advance(6);
  };
  const writing = client(false, false, {benchmark:true}), {k, element} = writing;
  const {encode, decode} = k.share;
  const old = client(false, false, {noStreams:true}).k.share;
  const base = {v:1, t:'花開了。', seed:0, quick:false};
  for (const d of ['2020-02-29','2026-12-13','2100-12-31']) assert.equal((await decode(await encode({...base,d}))).d,d);
  for (const d of [undefined,null,20261213,'2026-2-3','2019-12-31','2101-01-01','2026-02-29','2100-02-29','2026-13-10','<b>']) {
    assert.deepEqual(plain(await decode(raw({...base,d}))),base);
  }
  for (const field of ['title','description','image']) {
    const expected = {title:'鍵落成花', description:'一段話，長成一束花。',image:'https://canlgz.github.io/keyfall-bouquet/icon-512.png'}[field];
    for (const prefix of ['og','twitter']) assert(html.includes(prefix+':'+field+'" content="'+expected+'"'));
  }
  assert(html.includes('og:type" content="website"'));
  for (const t of [base.t, 'A quiet, sunny day. Again!', '  天晴了！  Hello 👩‍🌾\n\n🍃 風來了。', '花'.repeat(1500)]) {
    const data = {...base, t, ...(t !== base.t && {by:'春 🌷',seed:4294967295,quick:true})};
    const compressed = await encode(data), fallback = await old.encode(data);
    assert.match(compressed, /^d[\w-]+$/);
    assert.equal(fallback, raw(data));
    for (const code of [compressed, fallback]) {
      assert.deepEqual(plain(await decode(code)), data);
      assert.deepEqual(plain(await old.decode(code)), data);
    }
  }
  const prose = '今天好開心，陽光好溫暖！\n\n可是我好難過。  我害怕。\n雨停了。朋友笑了。';
  const long = {...base, t:prose.repeat(30)};
  for (const level of [0, 1, 9]) assert.deepEqual(plain(await old.decode(deflate(JSON.stringify(long), {level}))), long);
  assert.equal((await decode(raw({...base, t:'好。'+'花'.repeat(1500)}))).t, '好。');
  assert.equal((await decode(raw({...base, extra:123}))).extra, undefined);
  const url = () => element('shareUrl').value;
  element('articleText').value = prose;
  element('shareDraft').onclick();
  assert.match(element('shareHint').textContent, /先讀一遍/);
  element('shareBy').value = '秋'.repeat(17);
  await element('shareMake').onclick();
  assert(!url());
  element('shareBy').value = '小春';
  await element('shareMake').onclick();
  assert.match(url(), /^https:\/\/example.org\/flowers\/#s=d/);
  assert.equal((await decode(url().split('#s=')[1])).by, '小春');
  const now = new Date(), date = [now.getFullYear(), ...[now.getMonth()+1,now.getDate()].map(n=>String(n).padStart(2,'0'))].join('-');
  assert(element('shareDate').checked);
  assert.equal((await decode(url().split('#s=')[1])).d,date);
  element('shareDate').checked = false;
  element('shareDate').onchange();
  assert(!url());
  await element('shareMake').onclick();
  assert.equal((await decode(url().split('#s=')[1])).d,undefined);
  element('shareDate').checked = true;
  await element('shareSend').onclick();
  assert.equal(element('shareUrl').hidden, false);
  assert(element('shareUrl').selected);
  element('shareClose').onclick();

  const sent = [], copied = [];
  const sender = client(false,false,{noStreams:true, sender:{
    share: ({url})=>sent.push(url), clipboard:{writeText:url=>copied.push(url)}
  }}).element;
  sender('articleText').value = '🌷'.repeat(1500);
  sender('shareDraft').onclick();
  await sender('shareMake').onclick();
  assert.match(sender('shareStatus').textContent,/截斷/);
  await sender('shareSend').onclick();
  assert.deepEqual(sent,[sender('shareUrl').value]);
  assert.deepEqual(copied,[]);
  const clip = client(false,false,{sender:{clipboard:{writeText:url=>copied.push(url)}}}).element;
  clip('articleText').value = prose;
  clip('shareDraft').onclick();
  await clip('shareMake').onclick();
  await clip('shareSend').onclick();
  assert.deepEqual(copied,[clip('shareUrl').value]);

  const summary = k => plain({data:k.share.state().article, curve:k.judge.read(), path:k.state().article.path,
    marks:k.judge.read().map((_, i) => k.living.mark(i)), words:k.judge.state().words,
    flowers:k.state().flowers.length, planted:k.state().flowers.filter(f=>f.planted).length, typed:k.state().typed});
  const record = async () => {
    finish(k);
    assert.equal(element('shareArticle').hidden, false);
    element('shareArticle').onclick();
    await element('shareMake').onclick();
    const code = url().split('#s=')[1], original = summary(k);
    assert.deepEqual(plain(await decode(code)), {...original.data, by:'小春', d:date});
    element('shareClose').onclick();
    return {code, original};
  };
  k.article(prose, true);
  const local = await record();
  assert(local.original.path.includes('→'));
  k.judge.mode('llm');
  k.judge.oracle(req => ({
    parts:req.parts.map((t,i) => ({
      ...judgePart(i ? '哀' : '喜', i ? -82 : 74, 63, '時間', {...judgeWord(t.slice(0,2),'靜',30,18),role:'象'}),
      surface:{f:'靜',v:12}, gap:2, blend:'靜', arc:i ? '轉折' : '鋪陳', tempo:'緩', open:true
    })),
    para:{f:'哀', v:-52, a:74, c:'時間', turn:2}, echo:'我聽見了。'
  }));
  assert(await k.judge.article(prose, true));
  const model = await record();
  const rows = model.original.data.judged;
  assert(rows.some(r => r.whole && r.echo) && rows.some(r => r.turn));
  assert.notDeepEqual(model.original.curve, local.original.curve);
  const wire = JSON.parse(require('node:zlib').inflateRawSync(Buffer.from(model.code.slice(1),'base64url')));
  assert.equal((await decode(raw({...wire, j:wire.j.slice(1)}))).judged, undefined);
  wire.j[0][0][0] = -100;
  assert.equal((await decode(raw(wire))).judged, undefined);

  const mutations = [], reads = [], network = [], downloads = [], nav = {};
  const open = async (code, opts = {}) => {
    const c = client(false, false, {benchmark:true, hash:'#s='+code, nav, mutations, reads, downloads, ritual:true, ...opts});
    for (let i=0; i<100 && !c.k.share.state().data && !c.k.share.state().error; i++) await sleep(2);
    return c;
  };
  const escape = c => c.dispatch('keydown',{key:'Escape', preventDefault(){}});
  const replay = async ({code, original}, opts) => {
    const c = await open(code, opts), {k, element, platform} = c;
    const phase = () => k.share.state().phase;
    assert(k.share.state().viewing && !k.share.state().error && !k.state().article);
    assert.equal(phase(),'sealed');
    assert(element('sharePreview').hidden && !element('sharePreview').textContent);
    assert.equal(platform.document.title,'小春寫了一段話給你 · 鍵落成花');
    assert.match(element('shareMeta').textContent,/共 5 句 · 不到一分鐘 · 寫於/);
    assert.equal(c.focus,'shareStart');
    assert.equal(k.judge.state().can,false);
    assert.equal(k.state().mp.mode, 'solo');
    const initial = hash(c);
    k.advance(3);
    assert.equal(hash(c),initial);
    element('shareRead').onclick();
    assert.equal(element('sharePreview').textContent, prose);
    assert(!element('sharePreview').hidden);
    platform.muteVoice();
    assert.equal(k.life.state().voice,false);
    for (const start of ['shareStart','shareReplay']) {
      const replaying = start === 'shareReplay', draws = platform.draws;
      const tones = platform.tones;
      element(start).onclick();
      assert.equal(platform.tones,tones + (replaying ? 0 : 2));
      // No lit ring during the opening: 略過 is reachable by Tab, and Esc skips.
      assert.notEqual(c.focus,'shareSkip');
      assert.equal(phase(), replaying ? 'replay' : 'opening');
      k.advance(replaying ? .9 : 3.2);
      assert.equal(platform.starts,+replaying);
      assert.equal(platform.draws,draws);
      if (!replaying) assert.equal(hash(c),initial);
      k.advance(.1);
      assert.equal(phase(),'reading');
      assert.equal(platform.starts,1 + Number(replaying));
      element('shareToggle').onclick();
      assert.equal(element('shareText').children.map(n => n.textContent).join(''), prose);
      assert(element('shareText').children.every(n=>!n.classList.contains('unread')));
      k.advance(1.5);
      c.dispatch('keydown', {key:'a'});
      c.dispatch('paste', {clipboardData:{getData:()=>'接手'}});
      assert(k.state().article);
      assert.equal(element('shareText').children[0].getAttribute('aria-current'),'true');
      for(let i=0;i<60 && !k.state().article.bloomed;i++) k.advance(.5);
      assert(k.state().article.ready && k.state().grand);
      assert.equal(phase(),'reading');
      assert(element('shareActions').hidden);
      k.advance(5.45);
      assert.equal(phase(),'reading');
      k.advance(.6);
      assert.equal(phase(),'pause');
      assert(!k.state().grand);
      assert.deepEqual(summary(k), original);
      const closingDraws = platform.draws;
      k.advance(1.4);
      assert.equal(phase(),'pause');
      k.advance(.6);
      assert.equal(phase(),'message');
      assert.match(k.life.state().said,/^話帶到了/);
      k.advance(1.8);
      assert.equal(k.life.state().shown,k.life.state().said);
      assert(element('shareLetter').hidden);
      k.advance(.6);
      assert.equal(phase(),'letter');
      assert.equal(c.focus,'sharePaper');
      assert.deepEqual(element('shareBody').children.map(n=>n.textContent),['今天好開心，陽光好溫暖！\n\n','可是我好難過。  我害怕。\n','雨停了。朋友笑了。']);
      assert.equal(element('shareSignature').textContent,'— 小春');
      assert.equal(element('shareWritten').textContent,now.getFullYear()+' 年 '+(now.getMonth()+1)+' 月 '+now.getDate()+' 日');
      assert.equal(element('sharePath').textContent,'這篇走過的路　'+original.path);
      assert.equal(element('shareWrite').textContent,'回一段給小春');
      k.advance(.8);
      assert(element('shareActions').hidden);
      k.advance(.8);
      assert(!element('shareActions').hidden);
      const count = downloads.length;
      element('shareSave').onclick();
      assert.equal(downloads.length,count+1);
      assert.match(downloads.at(-1)[0],/給你的花.*\.png$/);
      assert.match(downloads.at(-1)[1],/^data:image\/png,.*起伏.*— 小春/);
      if (replaying) escape(c); else element('shareFoldLetter').onclick();
      assert.equal(phase(),'review');
      assert(element('shareLetter').hidden);
      assert.equal(platform.draws,closingDraws);
      element('shareToggle').onclick();
      for (const [i, row] of original.curve.entries()) {
        const node = element('shareText').children[i];
        node.onclick();
        assert.equal(k.state().article.view, i);
        assert.equal(k.state().ecology.biome, row.biome);
        assert.equal(k.state().ecology.label, row.label);
        assert.equal(node.getAttribute('aria-current'),'true');
      }
      k.arcView(0);
      assert.equal(element('shareText').children[0].getAttribute('aria-current'),'true');
    }
    element('shareReplay').onclick();
    escape(c);
    assert.equal(phase(),'reading');
    escape(c);
    assert(!k.state().article);
    assert.equal(k.judge.state().calls,0);
    c.dispatch('pagehide');
    element('shareWrite').onclick();
    assert.equal(platform.document.title,'鍵落成花');
    assert.equal(nav.url.includes('#'), false);
    assert.equal(nav.state.keyfallReturn,'write');
    assert(nav.reload);
    return c;
  };
  disk.clear();
  await replay(model); // 無金鑰、無 oracle、無 fetch。
  const owner = client(false,false,{benchmark:true});
  owner.k.reset(45); owner.k.feed('我的花，溫暖的陽光。'); owner.k.advance(4); owner.dispatch('pagehide');
  assert(disk.has('keyfall.shape.v1'));
  disk.set('keyfall.memory',JSON.stringify({b:'spring',t:clock-3600000}));
  disk.set('keyfall.judge','llm'); disk.set('keyfall.llmKey','do-not-use'); disk.set('keyfall.voice','0');
  const before = [...disk];
  const c = await replay(local,{network,width:390,height:844});
  await replay(model,{network});
  assert.deepEqual(network,[]);
  assert.deepEqual(mutations,[]); assert.deepEqual(reads,[]);
  assert.deepEqual([...disk],before);
  const restored = client(false,false,{hash:'', returnState:nav.state});
  assert.equal(restored.k.state().typed,owner.k.state().typed);
  assert(restored.k.state().overlay && !restored.element('articleForm').hidden);
  const reloads = nav.reload;
  c.dispatch('hashchange');
  assert.equal(nav.reload, reloads+1);
  const htmlText = '<img src=x onerror=alert(1)>。\nHello!';
  const safe = await open(raw({...base,t:htmlText,by:'<b>貓</b>'}),{network,benchmark:false});
  safe.element('shareRead').onclick();
  assert.equal(safe.element('sharePreview').textContent,htmlText);
  safe.element('shareStart').onclick(); safe.element('shareSkip').onclick();
  assert(safe.element('shareText').children.every(n=>n.tagName==='span' && !n.innerHTML));
  assert.deepEqual(network,[]);
  // The digest came from f503f2d, after 25 s with the same v:1 link and 60 Hz clock.
  const legacy = raw({...base,t:prose,seed:32,quick:true});
  for (const skip of [false,true]) {
    const viewer = await open(legacy,{network}), {k,element,platform} = viewer;
    assert.equal(platform.document.title,'有人寫了一段話給你 · 鍵落成花');
    assert.doesNotMatch(element('shareMeta').textContent,/寫於/);
    element('shareStart').onclick();
    if (skip) escape(viewer); else k.advance(3.3);
    assert.equal(platform.starts,1);
    assert.equal(platform.draws,0);
    k.advance(1);
    const lines = element('shareText').children;
    assert(!lines[0].classList.contains('unread') && lines[1].classList.contains('unread'));
    k.advance(24);
    const snapshot = {curve:k.judge.read(),path:k.state().article.path,typed:k.state().typed,
      flowers:k.state().flowers.length,planted:element('sFlowers').textContent};
    assert.equal(require('node:crypto').createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'),
      'bf33bd4b056dd52b90a99f827dd0d788a6beb666340ca9d66debd6cbd05eee3f');
    assert(platform.draws>0 && !element('shareLetter').hidden);
    assert(element('shareWritten').hidden && element('shareSignature').hidden);
    assert.equal(element('shareWrite').textContent,'我也來寫一段');
  }
  const slowMeta = (await open(raw(long))).element('shareMeta').textContent;
  const fastMeta = (await open(raw({...long,quick:true}))).element('shareMeta').textContent;
  const minutes = text => Number(text.match(/約 (\d+) 分鐘/)[1]);
  assert(minutes(slowMeta) > minutes(fastMeta));
  const normal = await open(raw(base),{network,width:1280,height:800});
  assert.equal(normal.platform.tones,0);
  normal.element('sound').onclick();
  normal.element('shareStart').onclick();
  assert.equal(normal.platform.tones,0);
  normal.k.advance(4.85);
  assert.equal(normal.k.state().typed,0);
  normal.k.advance(.1);
  assert.equal(normal.k.state().typed,1);
  const calm = await open(raw({...base,d:'2026-12-13'}),{network,reduced:true});
  assert(calm.element('shareSeal').children.every(n=>!n.style['--dx']));
  calm.element('shareStart').onclick();
  calm.k.advance(.7);
  assert.equal(calm.platform.starts,0);
  calm.k.advance(.1);
  assert.equal(calm.platform.starts,1);
  for(let i=0;i<60 && calm.k.share.state().phase==='reading';i++) calm.k.advance(.25);
  assert.equal(calm.k.share.state().phase,'pause');
  calm.k.advance(.8);
  assert.equal(calm.k.share.state().phase,'message');
  calm.k.advance(1);
  assert.equal(calm.k.share.state().phase,'letter');
  assert(calm.element('shareBody').children.every(n=>!n.style.animationDelay));
  assert.equal(calm.element('shareWritten').textContent,'2026 年 12 月 13 日');
  calm.k.advance(.35);
  assert(!calm.element('shareActions').hidden);
  calm.element('shareReplay').onclick();
  calm.k.advance(.4);
  assert.equal(calm.platform.starts,2);
  const bomb = deflate(JSON.stringify({...base, extra:' '.repeat(65536)}));
  assert.equal(await old.decode(bomb),null);
  for (const code of [local.code.slice(0,-5), 'd**', '', ...[{v:2},{seed:-1},{seed:4294967296},{quick:1},{t:''},{t:'  '},{by:'字'.repeat(17)}].map(x=>raw({...base,...x})), 'u'+'a'.repeat(48000),bomb]) {
    const bad = await open(code,{network});
    assert(bad.k.share.state().error && !bad.k.state().article);
    assert.match(bad.element('shareTitle').textContent,/讀不出來/);
    bad.element('shareBack').onclick();
    assert.equal(nav.state.keyfallReturn,'solo');
    assert(!nav.url.includes('#'));
  }
  assert.deepEqual(network,[]); assert.deepEqual(mutations,[]); assert.deepEqual(reads,[]); assert.deepEqual([...disk],before);
  // v3.3. The letter numbers and names are presentation. Only the seat index identifies a writer.
  const chain = {v:2,eco:k.share.eco,seed:42,people:[{n:'小春'},{n:'阿明'}],turns:[
    {a:0,t:'陽光好溫暖。',quick:true,d:'2026-12-13'},
    {a:1,t:'我很難過。',quick:false},
    {a:0,t:'開心！ Love you.',quick:true,d:'2026-12-14'}
  ]};
  const pair = {...chain,turns:chain.turns.slice(0,2)};
  const packed = JSON.parse(require('node:zlib').inflateRawSync(Buffer.from(model.code.slice(1),'base64url')));
  const datedModel = {a:0,t:packed.t,quick:packed.quick,d:packed.d,j:packed.j};
  for (const data of [chain,{...chain,people:[{n:''},{n:'春 🌷'}]}, {...chain,turns:[datedModel]}]) {
    for (const source of [old,k.share]) {
      const payload = await source.encode(data);
      assert.deepEqual(plain(await decode(payload)),data);
      assert.deepEqual(plain(await old.decode(payload)),data);
    }
  }
  const invalid = [{eco:0},{eco:'1'},{eco:1.1},{seed:-1},{seed:2**32},{people:[]},{people:[{n:1}]},
    {people:[{n:'字'.repeat(17)},{n:'Q'}]},{people:[...chain.people,{n:'C'}]},{people:[{n:'A',id:0},{n:'B'}]},
    {turns:[]},{turns:[null]},{turns:'花'},{other:1},
    ...[{a:2},{a:-1},{a:'0'},{a:.5},{t:20},{t:' '},{t:'花'.repeat(1501)},{quick:1},{d:'2026-02-29'},{d:null},
      {j:[]},{j:null},{j:[{}]},{j:wire.j,t:wire.t},{by:'我'}].map(p=>({turns:[{...chain.turns[0],...p}]}))];
  for (const patch of invalid) assert.equal(await decode(raw({...chain,...patch})),null,JSON.stringify(patch));
  assert.equal(await decode(deflate(JSON.stringify({...chain,turns:[{a:0,t:' '.repeat(65536)+'字',quick:false}]}))),null);
  const launch = c => { c.element('shareStart').onclick(); c.element('shareSkip').onclick(); };
  const rebuilt = async c => {
    const deadline = performance.now()+10000;
    while (!c.element('shareCancel').hidden && performance.now()<deadline) await sleep(5);
    assert(c.element('shareCancel').hidden,'reconstruction should yield and finish');
  };
  const play = async (data,all=false,opts={}) => {
    const c = await open(await encode(data),{network,...opts});
    if (all) c.k.share.playAll(); else launch(c);
    await rebuilt(c);
    if (opts.frameClock) {
      // Wall time and rendering cadence can change without changing any 60 Hz step.
      const patterns = [7,21,82,11,124];
      for (let i=0,time=0;time<30000;i++) {
        time += patterns[i%patterns.length];
        c.frame(time);
      }
    } else c.k.advance(30);
    assert.equal(c.k.share.state().phase,'letter');
    return c;
  };
  const cancelled = await open(raw({...chain,eco:99,people:[{n:''},{n:''}]}),{network});
  assert.match(cancelled.element('shareMeta').textContent,/這封信用了較新的辭典，花的樣子可能和當時不同/);
  assert.match(cancelled.element('shareTitle').textContent,/第一位回了一段給你 · 第 3 封/);
  cancelled.element('shareRead').onclick();
  assert.match(cancelled.element('sharePreview').textContent,/第二位/);
  launch(cancelled);
  assert.equal(cancelled.focus,'shareCancel');
  escape(cancelled); await sleep(20);
  assert.equal(cancelled.focus,'shareStart');
  assert.equal(cancelled.k.share.state().phase,'sealed');
  assert(!state(cancelled).article);

  const normal3 = await play(chain,true,{frameClock:true}), normal2 = await play(pair,true);
  const received = await play(chain), result = received.k.share.state(), ends = result.turns.map(r=>r.endState);
  assert(result.batches>=2);
  assert.deepEqual(result.turns,normal3.k.share.state().turns);
  assert.deepEqual(result.turns.slice(0,2),normal2.k.share.state().turns);
  assert.deepEqual(result.records,normal3.k.share.state().records);
  assert.deepEqual(result.records.slice(0,2),normal2.k.share.state().records);
  const waitRecap = async c=>{
    const limit=performance.now()+15000;
    while (!c.k.share.recap().active && performance.now()<limit) await sleep(5);
    assert(c.k.share.recap().active);
  };
  const recapClock = c=>JSON.stringify([c.k.share.state(),c.k.share.accounts(),state(c).flowers,state(c).typed,c.platform.draws]);
  const recapClient=await open(raw(chain),{network});
  launch(recapClient);
  await waitRecap(recapClient);
  const recap=recapClient.k.share.recap();
  assert.equal(recap.frames.length,2);
  assert.equal(recap.ms,1200);
  assert.match(recap.frames[0].label,/第 1 封 · 小春 · 2026 年 12 月 13 日/);
  assert.equal(recap.frames[1].biome,result.turns[1].sentences.at(-1).eco.biomeName);
  assert.equal(recap.frames[1].color,'#70e2dc');
  assert.equal(recapClient.focus,'shareRecapSkip');
  const held=recapClock(recapClient);
  recapClient.k.advance(5);
  assert.equal(recapClock(recapClient),held);
  escape(recapClient);
  assert.equal(recapClient.k.share.state().phase,'reading');
  recapClient.k.advance(30);
  const frozenRecap=recapClock(recapClient);
  recapClient.element('shareAgain').onclick();
  assert(recapClient.k.share.recap().replay);
  recapClient.k.advance(3);
  recapClient.element('shareRecapSkip').onclick();
  assert.equal(recapClock(recapClient),frozenRecap);
  assert.equal(recapClient.focus,'shareAgain');
  assert.deepEqual(recapClient.k.share.state().records,result.records);
  const many={...chain,turns:Array.from({length:20},(_,i)=>({a:i%2,t:i===9?'痛苦難過！':i===10?'溫暖開心！':'一。',quick:true}))};
  const longRecap=await open(raw(many),{network});
  launch(longRecap); await waitRecap(longRecap);
  const selection=longRecap.k.share.recap();
  assert.equal(selection.frames.length,16);
  assert.equal(selection.ms,500);
  assert.equal(selection.skipped,3);
  assert.match(longRecap.element('shareCaption').textContent,/略過 3 封/);
  for (const i of [0,9,10,18]) assert(selection.frames.some(f=>f.i===i));
  longRecap.element('shareRecapSkip').onclick();
  assert.equal(longRecap.k.share.state().phase,'reading');
  const quietRecap=await open(raw(many),{network,reduced:true});
  launch(quietRecap); await rebuilt(quietRecap);
  assert.equal(quietRecap.k.share.recap().ms,0);
  assert.equal(quietRecap.element('shareSummary').children.length,19);
  assert.equal(quietRecap.k.share.recap().active,false);
  quietRecap.k.advance(30);
  quietRecap.element('shareAgain').onclick();
  assert.equal(quietRecap.element('shareCaption').children.length,19);
  escape(quietRecap);
  assert.equal(quietRecap.k.share.state().phase,'letter');
  const twelve=await open(raw({...chain,turns:Array.from({length:12},(_,i)=>({
    a:i%2,t:'春天好溫暖，朋友們來到花園看花，大家坐在樹下笑得好開心。'.repeat(5),quick:false}))}),{network});
  const start12=performance.now();
  launch(twelve); await waitRecap(twelve);
  const timing12=twelve.k.share.state(), rec12=twelve.k.share.recap();
  assert.equal(rec12.frames.length,11);
  assert.equal(Math.round(rec12.ms*11),8000);
  console.log('v3.4 12 letters:',timing12.turns.at(-1).endState.typed,'prior glyphs,',Math.round(timing12.rebuildMs),'ms simulation,',Math.round(performance.now()-start12),'ms through first frame.');
  twelve.element('shareRecapSkip').onclick();
  console.log('Passed v3.4 recap: real end frames, time cap, extremes, skip, Esc, text list and replay without ticks or draws.');
  const soloB = await play({...chain,turns:[chain.turns[1]]},true);
  const alone = soloB.k.share.state().turns[0].sentences[0], continued = result.turns[1].sentences[0];
  assert.notEqual(continued.feel,alone.feel);
  assert.notDeepEqual(continued.eco,alone.eco);
  const first = ends[0].flowers.find(f=>f.born>0);
  const same = ends[1].flowers.find(f=>f.slot===first.slot && f.born===first.born);
  assert(same.steps>first.steps && same.steps<11);
  assert.equal(same.steps,same.delivered-1);
  const story = received.k.share.history(first.slot,first.born);
  const partial = await play({...chain,turns:['好難過。','我好難過！','天。'].map((t,i)=>({a:i%2,t,quick:true}))},true);
  const bent = partial.k.share.history(0,-5), [one,two] = bent.events;
  const upward = partial.k.share.state().records.at(-1).moves.find(m=>m.slot===0);
  assert(one.delta>0 && two.delta>0 && upward.delta===-.072 && bent.wilt===.26);
  assert.equal(upward.a,null); // 天。 still has a positive drive from the preceding sentences.
  assert.equal(partial.k.share.accounts()[0].up,0);
  assert.equal(bent.events.length,2);
  assert(Math.abs(bent.balance[0]+bent.balance[1]-bent.wilt)<1e-9);
  assert(Math.abs(bent.balance[0]/bent.balance[1]-one.delta/two.delta)<1e-9);
  assert.match(bent.text,/開始低垂。.*垂得更深。/);
  assert.doesNotMatch(bent.text,/抬起頭/);
  assert.match(story.text,/小春種下（第 1 封第 1 句）。.*阿明的「我很難過。」讓它開始低垂。.*小春的「開心！」讓它抬起頭。/);
  assert.deepEqual(story.colors,[0,1]);
  assert(Math.abs(story.balance.reduce((s,n)=>s+n,0)-story.wilt)<1e-9);
  assert.match(received.k.share.history(0,-5).text,/原本就在/);
  assert.match(received.element('sharePath').textContent,/小春.*阿明.*走進/);
  function checkThreadAccounts({records,turns},accounts) {
    const sentences=turns.flatMap(t=>t.sentences);
    for (const {a} of accounts) {
      const own=records.filter(r=>r.a===a), down=new Set(), up=new Set();
      for (const r of own) {
        const {ownV,eco}=sentences[r.index];
        for (const m of r.moves) {
          const pose=r.poses.find(p=>p.slot===m.slot && p.born===m.born);
          const drive=pose.weight*(-.35*ownV-.25*eco.vitality);
          const credit=Math.sign(drive)===Math.sign(m.delta);
          assert.equal(m.a,credit ? a : null);
          if (credit) (drive>0 ? down : up).add(m.slot+'/'+m.born);
        }
      }
      assert.deepEqual(accounts[a],{a,planted:own.flatMap(r=>r.planted).length,steps:own.flatMap(r=>r.growth).reduce((s,e)=>s+e.steps,0),
        down:down.size,up:up.size});
    }
  }
  const accounts = received.k.share.accounts();
  checkThreadAccounts(result,accounts);
  assert.equal(ends[2].fed,ends[2].typed);
  assert.equal(accounts[0].steps+accounts[1].steps,ends[2].fed-accounts[0].planted-accounts[1].planted);
  // Keep the three turns at eleven heads through the cold sentence and the reply.
  const localTurns = [
    '今天陽光好溫暖，謝謝你陪著我，我很開心。春天到了，朋友們一起坐在樹下看著溫暖的陽光。',
    '夜裡好冷，一個人哭了很久，覺得好難過。',
    '我好開心！'
  ].map((t,i)=>({a:i%2,t,quick:i!==1}));
  const letters = {...chain,turns:localTurns};
  let fixedNow;
  const garden = await play(letters,false,{width:800,height:600,inspect:true,performance:{now:()=>fixedNow ?? performance.now()}});
  const log = garden.k.share, view = garden.platform.inspectTable, snapshot = log.state();
  // Computed from the installed page at 1ab2f3d using this same three-letter fixture.
  const golden33 = [snapshot.turns,snapshot.records,log.accounts(),snapshot.heads.map(h=>log.history(h.slot,h.born))];
  assert.equal(require('node:crypto').createHash('sha256').update(JSON.stringify(golden33)).digest('hex'),
    'd3d17bd1bdc20569a00e356fafaa05d91e858e5235cf2b56347d015acb1760cc');
  const slow = await open(raw(letters),{network,reduced:true});
  slow.k.share.playAll();
  for (let i=0;i<3;i++) slow.k.advance(30);
  assert.equal(slow.k.share.state().phase,'letter');
  assert.deepEqual(slow.k.share.state().records,snapshot.records);
  const [, ,cold,warm] = snapshot.records, tips = view.tips();
  assert.equal(cold.poses.length,11);
  assert.equal(warm.poses.length,11);
  assert.equal(log.accounts()[1].down,6);
  assert.equal(log.accounts()[0].up,3);
  assert(cold.poses.some(p=>p.wilt===.048 && !cold.moves.some(m=>m.slot===p.slot)));
  assert(Math.min(...cold.poses.filter(p=>p.d===0).map(p=>p.wilt)) >
    Math.max(...cold.poses.filter(p=>p.d>0).map(p=>p.wilt)));
  assert(cold.poses.some(p=>p.d>0 && p.wilt>.048));
  assert(cold.poses.some(p=>p.d>1 && p.v>0 && p.wilt>0 && p.wilt<.048));
  const histories = snapshot.heads.map(h=>log.history(h.slot,h.born).text);
  assert.equal(histories.filter(t=>t.includes('開始低垂')).length,6);
  assert.equal(histories.filter(t=>t.includes('抬起頭')).length,3);
  assert(histories.some(t=>t.includes('阿明的「夜裡好冷，一個人哭了很久…」讓它開始低垂。')));
  assert.match(garden.element('sharePath').textContent,/阿明的「夜裡好冷，一個人哭了很久…」走進/);
  const merged = log.history(25,13);
  assert.deepEqual(merged.events.filter(e=>e.steps).map(e=>e.steps),[7,4]);
  assert.match(merged.text,/小春養大了 11 步。/);
  assert.doesNotMatch(merged.text,/養大了 [47] 步/);
  // Recompute every pose from the unprojected tips and sentence inputs, including
  // heads that had no event. Check the actual bend of the corresponding replay.
  escape(garden);
  const prior = new Map(), round = n=>Math.round(n*1000)/1000;
  const sentences = snapshot.turns.flatMap(t=>t.sentences);
  for (const r of snapshot.records) {
    garden.k.arcView(r.index);
    const heads = log.state().heads, expected = [];
    const {ownV,eco} = sentences[r.index], drive = -.35*ownV-.25*eco.vitality;
    assert.equal(r.landings.reduce((s,h)=>s+h.count,0),sentences[r.index].chars);
    for (const {slot,born,v,d,weight,climate,free,wilt} of r.poses) {
      const key = slot+'/'+born, prev = prior.get(key) || {cold:0,bend:0};
      assert.equal(d,round(Math.min(...r.landings.map(h=>Math.hypot(...tips[slot].map((x,j)=>x-tips[h.slot][j]))))));
      const near = Math.max(0,1-(d/1.05)**2)**2;
      assert.equal(weight,round(.04+.96*near*(1-.45*Math.max(0,Math.sign(drive)*v/2)*Math.min(1,d/.6))));
      const strength = round(prev.cold*(1-weight)+weight*drive);
      assert.equal(climate.wilt,Math.max(0,strength));
      const stem = Math.round(climate.wilt*eco.gain*(.78+.22*Math.min(1,Math.max(0,-v/1.5)))*200)/200;
      const bend = Math.round(.52*stem*free*250)/250, delta = round(bend-prev.bend);
      assert.equal(wilt,bend);
      assert.equal(Math.max(0,heads.find(h=>h.slot===slot && h.born===born).bend),bend);
      if (Math.abs(delta)>.048) expected.push({slot,born,index:r.index,a:weight*drive*delta>0 ? r.a : null,from:prev.bend,to:bend,delta});
      prior.set(key,{cold:climate.wilt,bend});
    }
    assert.deepEqual(r.moves,expected);
  }
  const legend = garden.element('shareLegend'), original = garden.element('shareOriginal');
  const [spring,ming] = legend.children;
  assert.deepEqual(legend.children.map(n=>[n.tagName,n.textContent]),[['button','小春'],['button','阿明']]);
  const pressed = ()=>[original,spring,ming].map(n=>n.getAttribute('aria-pressed'));
  fixedNow = performance.now(); // soundMood decays by wall time even while the simulation is paused.
  const frozen = ()=>plain([state(garden),log.state(),log.accounts(),garden.platform.draws]);
  const untouched = frozen(), bright = view.headInk();
  assert.deepEqual(pressed(),['false','false','false']);
  ming.onclick();
  assert.deepEqual(pressed(),['false','false','true']);
  assert.deepEqual(frozen(),untouched);
  const filtered = view.headInk();
  assert.deepEqual(view.bands(),[],'no ribbon bands drawn even while filtering by writer');
  assert(filtered.some((n,i)=>n<bright[i]*.2));
  assert(filtered.some((n,i)=>n && n===bright[i]));
  for (const [i,h] of snapshot.heads.entries()) {
    if (log.history(h.slot,h.born).colors.includes(1)) assert.equal(filtered[i],bright[i]);
    else assert(filtered[i]<=bright[i]*.2);
  }
  original.onclick();
  assert.deepEqual(pressed(),['true','false','false']);
  view.headInk().forEach((n,i)=>i<5 ? assert.equal(n,bright[i]) : assert(n<=bright[i]*.2));
  original.onclick();
  assert.deepEqual(view.headInk(),bright);
  spring.onclick();
  assert.deepEqual(pressed(),['false','true','false']);
  escape(garden);
  assert.deepEqual(pressed(),['false','false','false']);
  assert.deepEqual(frozen(),untouched);
  assert.deepEqual(view.headInk(),bright);
  const lowHead = snapshot.heads.reduce((a,b)=>a.headY>b.headY ? a : b);
  garden.element('view').handlers.pointerdown({button:0,isPrimary:true,clientX:2,clientY:2,preventDefault(){}});
  assert(!garden.element('shareHistory').open,'a click away from every flower head opens nothing (headY+36 can lie inside a large head)');
  garden.element('view').handlers.pointerdown({button:0,isPrimary:true,clientX:lowHead.headX,clientY:lowHead.headY,preventDefault(){}});
  assert(garden.element('shareHistory').open);
  assert(snapshot.heads.some(h=>garden.element('shareHistoryText').textContent.endsWith(log.history(h.slot,h.born).text)));
  escape(garden);
  garden.k.arcView(0);
  const early = view.headInk();
  ming.onclick();
  assert(view.headInk().every((n,i)=>n<=early[i]*.2),'no future author in earlier snapshots');
  escape(garden);
  escape(slow);
  slow.element('shareLegend').children[0].onclick();
  assert.equal(slow.element('shareLegend').children[0].getAttribute('aria-pressed'),'true');
  escape(slow);
  assert.equal(slow.element('shareLegend').children[0].getAttribute('aria-pressed'),'false');
  for (const [id,label] of [['shareDraftText','回信'],['shareQuick','快讀'],['shareDated','附上日期']]) {
    const text = html.match(new RegExp('<label for="'+id+'">([\\s\\S]*?)</label>'))[1];
    assert.equal(text.replace(/<[^>]*>/g,'').trim(),label);
    assert.equal(html.split('id="'+id+'"').length,2);
  }
  console.log('Passed v3.3 local poses: 11 heads, 6 down, 3 up, threshold, replay, legend ink, Esc, excerpts, growth and labels.');
  // At 1ab2f3d the cold reply landed on 28 but got credit for lifting 1, 2 and 28.
  const reply = await play({...letters,turns:[localTurns[0],
    {a:1,t:'難過。難過。好難過。孤單。害怕。痛苦。',quick:false},
    {a:0,t:'夜裡一個人好痛苦。',quick:true}]});
  const replyLog=reply.k.share, settled=replyLog.state(), last=settled.records.at(-1);
  const poses33=[settled.turns,settled.records.map(({moves,...r})=>r)];
  assert.equal(require('node:crypto').createHash('sha256').update(JSON.stringify(poses33)).digest('hex'),
    '84d01992d473d62b49f1d325f7a39554a374a8e6d37a77cc11f53e404a4694db');
  assert.deepEqual(last.landings.map(h=>h.slot),[28]);
  assert.deepEqual(last.moves.map(m=>[m.slot,m.delta,m.a]),[[1,-.08,null],[2,-.096,null],[28,-.172,null]]);
  for (const m of last.moves) {
    const h=replyLog.history(m.slot,m.born);
    assert.doesNotMatch(h.text,/抬起頭/);
    if (m.slot!==28) assert(!h.colors.includes(0));
  }
  checkThreadAccounts(settled,replyLog.accounts());
  assert.equal(replyLog.accounts()[0].up,0);
  console.log('Passed v2 cold reply: 3 uncredited recoveries, unchanged 1ab2f3d poses and recomputed accounts.');
  const rEl = received.element, idle = state(received);
  received.k.advance(30); received.k.tap(); received.k.feed('不能接手');
  received.dispatch('paste',{clipboardData:{getData:()=> '不能貼上'}});
  assert.equal(state(received).typed,idle.typed);
  assert.equal(state(received).yaw,idle.yaw);
  assert.deepEqual(received.k.share.accounts(),accounts);
  assert.equal(rEl('shareLegend').children.length,2);
  assert.equal(rEl('shareText').children.filter(n=>n.tagName==='b').length,3);
  assert.match(rEl('shareTotals').textContent,/小春種下.*養大/);
  assert.equal(received.focus,'sharePaper');
  const point = result.heads.find(h=>h.born===first.born);
  rEl('view').handlers.pointerdown({button:0,isPrimary:true,pointerType:'touch',clientX:point.headX,clientY:point.headY,preventDefault(){}});
  assert(rEl('shareHistory').open);
  assert.equal(state(received).typed,idle.typed);
  escape(received);
  for (const id of ['shareInspect','sharePrev','shareNext','shareWrite','sharePreviewReply','shareConfirm','shareNew','shareRewrite','shareCancel'])
    assert(html.includes('<button id="'+id+'"'));
  const order = ['shareDraftText','shareName','shareQuick','shareDated','sharePreviewReply'].map(id=>html.indexOf('id="'+id+'"'));
  assert(order.every((p,i)=>p>0 && (!i || p>order[i-1])));
  rEl('shareInspect').onclick();
  assert.equal(received.focus,'shareHistoryText');
  rEl('shareNext').onclick(); rEl('sharePrev').onclick(); escape(received);
  assert.equal(received.focus,'shareInspect');
  escape(received);
  assert.equal(received.k.share.state().phase,'review');
  received.k.arcView(0);
  assert.equal(Number(rEl('sCount').textContent),ends[0].typed);
  assert.equal(state(received).flowers.find(f=>f.id===5).steps,first.steps);
  rEl('shareWrite').onclick();
  assert.equal(received.focus,'shareDraftText');
  assert.equal(rEl('shareName').value,'阿明');
  escape(received);
  assert.equal(received.focus,'shareWrite');
  assert.equal(state(received).article.view,null);
  const answering = await play(pair,false,{reduced:true});
  const answer = answering.element;
  const previewReply = async (text,first=false) => {
    answer(first?'shareWrite':'shareRewrite').onclick();
    assert.equal(answer('shareName').value,'小春');
    answer('shareDraftText').value = text;
    answer('shareDated').checked = false;
    answer('shareQuick').checked = true;
    await answer('sharePreviewReply').onclick();
    await rebuilt(answering);
    answering.k.advance(30);
    assert.equal(answering.k.share.state().phase,'letter');
    assert.equal(answer('shareUrl').value,'');
    return answering.k.share.state();
  };
  const once = await previewReply(chain.turns[2].t,true);
  assert.deepEqual(once.turns,result.turns,'reduced motion and normal motion preserve the same heads');
  assert.equal(once.turns[2].endState.ticks,result.turns[2].endState.ticks);
  assert.deepEqual(once.turns,(await previewReply(chain.turns[2].t)).turns);
  assert.deepEqual(once.records,(await previewReply(chain.turns[2].t)).records);
  const different = await previewReply('另一封。');
  assert.deepEqual(once.turns.slice(0,2),different.turns.slice(0,2));
  assert.notDeepEqual(once.turns[2],different.turns[2]);
  assert(answer('shareBody').children.every(n=>!n.style.animationDelay));
  assert(answer('shareSeal').children.every(n=>!n.style['--dx']));
  assert(!answer('shareConfirm').hidden && !answer('shareRewrite').hidden && answer('shareWrite').hidden);
  await answer('shareConfirm').onclick();
  assert.equal(answering.focus,'shareSend');
  assert(!answer('shareNotice').hidden);
  assert(html.includes('這條連結包含你們歷次的全部信件，任何拿到的人都能閱讀、改寫與轉傳，署名未經驗證。'));
  const sentThread = await decode(answer('shareUrl').value.split('#s=')[1]);
  assert.deepEqual(sentThread.turns.slice(0,2),pair.turns);
  assert.deepEqual(sentThread.turns[2],{a:0,t:'另一封。',quick:true});
  await answer('shareSend').onclick();
  assert(answer('shareUrl').selected);
  answer('shareClose').onclick();

  // Upgrading a model-read v1 letter keeps the exact packed rows. The reply has no j.
  const upgrade = await open(model.code,{network,reduced:true}), up = upgrade.element;
  launch(upgrade); upgrade.k.advance(30);
  up('shareWrite').onclick();
  up('shareName').value = '<b>B</b>';
  up('shareDraftText').value = htmlText;
  up('shareQuick').checked = true;
  await up('sharePreviewReply').onclick(); await rebuilt(upgrade);
  upgrade.k.advance(30);
  await up('shareConfirm').onclick();
  const converted = await decode(up('shareUrl').value.split('#s=')[1]);
  assert.equal(converted.seed,packed.seed);
  assert.deepEqual(converted.turns[0],datedModel);
  assert(!('j' in converted.turns[1]) && converted.turns[1].d);
  assert.equal(converted.people[1].n,'<b>B</b>');
  assert.equal(up('shareSignature').textContent,'— <b>B</b>');
  assert(up('shareBody').children.every(n=>!n.innerHTML));
  assert(upgrade.k.share.state().turns[1].sentences.every(s=>s.by==='lexicon'));
  up('shareClose').onclick();
  for (const c of [normal3,received,answering,upgrade]) {
    c.dispatch('pagehide');
    assert.equal(c.k.judge.state().calls,0);
  }
  answer('shareNew').onclick();
  assert.equal(nav.state.keyfallReturn,'write');
  assert.equal(client(false,false,{hash:'',returnState:nav.state}).k.state().typed,owner.k.state().typed);

  // Large model annotations occupy the envelope even when the readable text is short.
  const heavy = plain(datedModel.j[0]);
  heavy[10] = '春'.repeat(500);
  const full = {...chain,turns:[{a:0,t:'好。'.repeat(39),quick:true,j:Array(39).fill(heavy)}]};
  const filled = await open(await encode(full),{network,reduced:true});
  launch(filled); for (let i=0;i<5;i++) filled.k.advance(30);
  const fEl = filled.element;
  assert.equal(filled.k.share.state().phase,'letter');
  const unchanged = filled.k.share.state();
  fEl('shareWrite').onclick(); fEl('shareDraftText').value = '春'.repeat(1500);
  await fEl('sharePreviewReply').onclick();
  assert.match(fEl('shareReplyStatus').textContent,/這束花已經裝滿了/);
  assert.deepEqual(filled.k.share.state(),unchanged);
  assert(fEl('shareReply').open);

  const archive=k.share.archive;
  const fileJSON = data=>JSON.stringify({fileVersion:1,...data});
  for (const data of [chain,{...chain,turns:[datedModel]},full]) {
    assert.deepEqual(plain(archive.decode(archive.encode(data))),data);
    assert.deepEqual(JSON.parse(archive.encode(data)),{fileVersion:1,...data});
  }
  for (const patch of invalid) assert.throws(()=>archive.decode(fileJSON({...chain,...patch})));
  for (const bad of ['null','[]','<img>','{',JSON.stringify(chain),fileJSON({...chain,fileVersion:'1'})])
    assert.throws(()=>archive.decode(bad));
  const longFile = {...chain,turns:Array(8).fill({a:1,t:'花'.repeat(1500),quick:false})};
  assert.deepEqual(plain(archive.decode(archive.encode(longFile))),longFile);
  assert.throws(()=>archive.decode(fileJSON({...longFile,turns:longFile.turns.concat(chain.turns[0])})),/12,000/);
  assert.throws(()=>archive.decode(fileJSON({...chain,turns:Array(33).fill(chain.turns[0])})),/32/);
  assert.throws(()=>archive.decode('花'.repeat(90000)),/256 KiB/);
  const readDownload=async list=>{
    const [file,url]=list.at(-1);
    assert.match(file,/\.keyfall\.json$/);
    const blob=require('node:buffer').resolveObjectURL(url);
    assert.equal(blob.type,'application/json');
    return plain(archive.decode(await blob.text()));
  };
  assert(!fEl('shareOverflow').hidden);
  fEl('shareDownloadReply').onclick();
  const overflow=await readDownload(downloads);
  assert.deepEqual(overflow.turns[0],full.turns[0]);
  assert.equal(overflow.turns[1].t,'春'.repeat(1500));
  await assert.rejects(encode(overflow));
  const importFile=async (c,content)=>{
    const input=c.element('shareFile');
    input.files=[typeof content==='string' ? new Blob([content]) : content];
    await input.onchange({target:input});
    assert.equal(input.value,'');
  };
  const broken=await open('oops',{network,reduced:true});
  assert(!broken.element('shareOpenFile').hidden);
  await importFile(broken,'not json');
  assert.match(broken.element('shareFileError').textContent,/讀不出來/);
  await importFile(broken,{size:archive.bytes+1,arrayBuffer(){throw Error('must reject before reading');}});
  assert.match(broken.element('shareFileError').textContent,/256 KiB/);
  await importFile(broken,archive.encode(full));
  assert(!broken.k.share.state().error && broken.k.share.state().fromArchive);
  launch(broken); for (let i=0;i<5;i++) broken.k.advance(30);
  const br=broken.element;
  br('shareWrite').onclick();
  br('shareDraftText').value='春'.repeat(1500);
  br('shareQuick').checked=true;
  await br('sharePreviewReply').onclick();
  assert(!br('shareReply').open);
  for(let n=0;n<12 && broken.k.share.state().phase!=='letter';n++) broken.k.advance(30);
  await br('shareConfirm').onclick();
  assert.equal(broken.focus,'shareDownload');
  assert(br('shareSend').hidden && !br('shareUrl').value);
  br('shareDownload').onclick();
  assert.deepEqual(await readDownload(downloads),plain(broken.k.share.state().thread));
  const accesses=[], policies=[], fileNav={};
  const imported=client(true,false,{benchmark:true,ritual:true,reduced:true,nav:fileNav,hash:'',
    reads:accesses,mutations:accesses,network:accesses,policies,downloads});
  await imported.k.solo();
  const imp=imported.element;
  imported.k.judge.oracle(()=>accesses.push('model'));
  imp('demo').onclick();
  imp('articleText').value='原文。';
  imp('shareDraft').onclick(); imp('shareBy').value='署名';
  await imp('shareMake').onclick();
  imp('shareDownload').onclick();
  const single=await readDownload(downloads);
  assert.equal(single.people[0].n,'署名');
  assert.equal(single.turns[0].t,'原文。');
  assert.equal(single.seed,(await decode(imp('shareUrl').value.split('#s=')[1])).seed);
  imp('shareClose').onclick();
  accesses.length=0; // Only ordinary solo startup has access to the personal settings.
  await importFile(imported,archive.encode(chain));
  assert.equal(imported.focus,'shareStart');
  assert.equal(imported.k.saved(),undefined);
  assert.equal(imported.k.judge.state().can,false);
  assert.match(policies.at(-1),/default-src 'none'/);
  assert.deepEqual(plain(imported.k.share.state().data),chain);
  assert.equal(state(imported).typed,0);
  imported.k.feed('字'); imported.dispatch('paste',{clipboardData:{getData:()=>htmlText}});
  assert.equal(state(imported).typed,0);
  launch(imported); await rebuilt(imported);
  imported.k.advance(30);
  assert.deepEqual(imported.k.share.state().records,result.records);
  imp('shareWrite').onclick(); imp('shareDraftText').value=htmlText;
  await imp('sharePreviewReply').onclick(); imported.k.advance(30);
  await imp('shareConfirm').onclick();
  assert(!imp('shareSend').hidden);
  imp('shareDownload').onclick();
  assert.deepEqual(await readDownload(downloads),plain(await decode(imp('shareUrl').value.split('#s=')[1])));
  imported.dispatch('pagehide');
  assert.deepEqual(fileNav,{});
  assert.deepEqual(accesses,[]);
  assert.equal(imported.k.judge.state().calls,0);
  const fresh=client(false,false,{hash:''});
  assert(!fresh.k.share.state().viewing && !fresh.k.share.state().data);
  assert.equal(state(fresh).typed,state(owner).typed);
  console.log('Passed v3.4 archive: JSON round trip, limits, validation, local downloads, overflow reply, isolated import, reload and zero model calls.');
  const paragraph = '春天好溫暖，朋友們來到花園看花，大家坐在樹下笑得好開心。';
  const big = paragraph.slice(0,-1).padEnd(29,'呀')+'。';
  assert.equal(big.length,30);
  const timed = await open(await encode({...pair,turns:[{a:0,t:big.repeat(50),quick:false},pair.turns[1]]}),{network});
  const begin = performance.now();
  launch(timed);
  await rebuilt(timed);
  const wall = performance.now()-begin, perf = timed.k.share.state();
  assert.equal(perf.turns[0].endState.typed,1500);
  assert.equal(perf.turns[0].endState.fed,1500);
  assert(perf.turns[0].endState.flowers.some(f=>f.slot<5 && f.born>0),'a stem can get a new head');
  for (const {slot,born} of perf.turns[0].endState.flowers) {
    const h = timed.k.share.history(slot,born);
    assert.equal(h.who,0);
    assert(h.events.every(e=>e.born===born && e.slot===slot && e.index>=h.index));
  }
  assert.equal(timed.platform.draws,3000,'exactly two writer draws per glyph, including after a replacement');
  assert(perf.batches>1);
  console.log('v3.3 rebuild 1500 chars: '+Math.round(perf.rebuildMs)+' ms simulation, '+Math.round(wall)+' ms including yields and recap, '+perf.batches+' batches.');
  assert(perf.rebuildMs<3000,'1500 chars in under 3s');
  console.log('Passed v3.3 share: v2 validation, 60 Hz prefix, attribution, review, rewrite, v1 migration, isolation, capacity, Esc and reduced motion.');
  assert.deepEqual(network,[]); assert.deepEqual(mutations,[]); assert.deepEqual(reads,[]); assert.deepEqual([...disk],before);
  const room = client(true,false,{hash:'#r-test'});
  assert.equal(room.k.state().mp.room,'r-test');
  assert.equal(room.k.state().mp.mode,'lobby');
  assert(!room.k.share.state().viewing);
  await room.k.solo();
  disk.clear(); for (const [key,value] of saved) disk.set(key,value);
  console.log('Passed share: sealed opening, v3.1 replay, date, reduced motion, closing letter, PNG, sentence review, storage and network isolation, invalid links and rooms.');
}

async function testJudge() {
  const {k, element} = client(false, true, {benchmark: true});
  const J = () => k.judge.state(), text = id => element(id).textContent;
  k.reset(5);
  // 1. the lexicon is the default, and a model without a key changes nothing
  assert.equal(J().on, false, 'the lexicon reads unless the model is asked for');
  k.feed('happy ');
  k.advance(.2);
  assert.equal(state({k}).flowers.filter(f => f.sem.n).length, 1, 'the lexicon reads a word the moment it is finished');
  assert.equal(k.judge.mode('llm'), true);
  assert.equal(J().can, false, 'no key and no stand-in');
  k.feed('sad ');
  k.advance(.2);
  assert(state({k}).tags.some(t => t.word === 'sad'), 'without a key the lexicon goes on reading at once');
  assert.equal(J().calls, 0);
  // 2. with the model: nothing is read until the fragment has gone out and come back
  const asked = [];
  let answer = req => judgeReply(...req.parts.map(() => judgePart('無', 0, 0, '無')));
  k.judge.oracle(req => { asked.push(req); return answer(req); });
  k.reset(5);
  assert.equal(J().can, true);
  answer = () => new Promise(() => {});
  k.feed('比心還醜惡的，');
  k.advance(.3);
  assert.equal(asked.length, 0, 'a short clause waits for the rest of its sentence');
  k.feed('是你的花心。');
  assert.equal(asked.length, 1, 'a full stop sends the fragment');
  assert.deepEqual([...asked[0].parts], ['比心還醜惡的，是你的花心。']);
  k.advance(.5);
  assert.equal(state({k}).flowers.filter(f => f.sem.n).length, 0, 'what the lexicon would have read is held back');
  assert.equal(J().pending, 1);
  assert.equal(J().line.state, 'pending');
  assert.equal(J().line.shown, true);
  assert.equal(text('readMark'), '模型判讀中');
  // 3. the answer: the model's words go to the flowers, its reading of the sentence moves the ecology
  k.reset(5);
  answer = req => judgeReply(judgePart('怒', -2, 2, '草木', judgeWord('醜惡', '怒', -2, 2), judgeWord('花心', '怒', -2, 1, '草木')));
  const before = k.prose('比心還醜惡的，是你的花心。');
  k.feed('比心還醜惡的，是你的花心。');
  k.advance(1.6);
  let s = state({k});
  assert.equal(J().pending, 0);
  assert(s.tags.some(t => t.word === '花心'), 'a word of the model\'s hangs on its flower: ' + s.tags.map(t => t.word));
  assert.deepEqual(J().words.sort(), ['花心*', '醜惡*'], 'the model\'s own words are what the flowers read');
  const readers = s.flowers.filter(f => f.sem.n);
  assert(readers.length >= 1 && readers.every(f => f.sem.v === -2 && f.feeling === 7), 'cold, angry flowers');
  assert(s.ecology.v <= -1.9 && s.ecology.a >= 1.5, 'the sentence itself is read: ' + s.ecology.v + ' ' + s.ecology.a);
  assert(before.v > s.ecology.v + 1, 'the lexicon alone took 花 and 心 for warmer than the sentence: ' + before.v);
  assert.equal(J().line.state, 'model');
  assert.match(text('readMark'), /^怒 · 冷暖 −2 · 張力 2 ｜ 辭典 /);
  assert.equal(s.mood.v < 0, true);
  k.card(s.flowers.findIndex(f => f.sem.n));
  assert.match(element('cardWords').children.map(n => n.textContent).join(' '), /·怒/, 'the card names the feeling the model gave each word');
  assert.equal(element('cardJudge').hidden, false);
  // 4. the same key and context are not asked twice
  const calls = asked.length;
  k.reset(5);
  k.feed('比心還醜惡的，是你的花心。');
  k.advance(.5);
  assert.equal(asked.length, calls, 'a fragment already read is taken from memory');
  assert(state({k}).flowers.some(f => f.sem.n), 'and applied all the same');
  // 5. no answer: the lexicon reads the fragment after all, exactly as it would have
  const lexicon = client(false, true, {benchmark: true});
  lexicon.k.reset(5);
  lexicon.k.feed('i love the warm morning. ');
  lexicon.k.advance(1.2);
  k.reset(5);
  answer = () => { throw Error('逾時'); };
  k.feed('i love the warm morning. ');
  k.advance(1.2);
  s = state({k});
  const want = state(lexicon);
  assert.deepEqual(s.flowers.map(f => f.sem), want.flowers.map(f => f.sem), 'the held-back words are played as the lexicon read them');
  assert.deepEqual([s.ecology.v, s.ecology.a, s.ecology.label], [want.ecology.v, want.ecology.a, want.ecology.label]);
  assert.equal(J().line.state, 'lexicon');
  assert.match(text('readMark'), /^辭典代讀 · 逾時/);
  assert.equal(J().failed >= 1, true);
  // 6. a stop of a second and a half sends what there is; fragments are applied in the order they were written
  k.reset(5);
  const waiting = [];
  answer = req => new Promise(resolve => waiting.push({req, resolve}));
  k.feed('i hate this');
  k.advance(1);
  assert.equal(waiting.length, 0);
  k.advance(.8);
  assert.equal(waiting.length, 1, 'the pause sends the fragment');
  assert.deepEqual([...waiting[0].req.parts], ['i hate this']);
  k.feed(' but i love you.');
  assert.equal(waiting.length, 2);
  assert.deepEqual([...waiting[1].req.earlier], ['i hate this'], 'the paragraph so far goes along with the next sentence');
  assert.equal(waiting[1].req.context, '', 'earlier paragraphs are the background; there are none yet');
  waiting[1].resolve(judgeReply(judgePart('愛', 2, 1, '身體', judgeWord('love you', '愛', 2, 1, '身體'))));
  await sleep(5);
  k.advance(.3);
  assert.equal(state({k}).flowers.filter(f => f.sem.n).length, 0, 'the later fragment waits for the earlier one');
  waiting[0].resolve(judgeReply(judgePart('怒', -2, 2, '無', judgeWord('hate', '怒', -2, 2))));
  await sleep(5);
  k.advance(.3);
  s = state({k});
  assert.deepEqual(J().words, ['hate*', 'love you*'], 'in the order they were written');
  assert(s.mood.v === 0 && s.mood.swing > .3, 'cold first, then warm: ' + JSON.stringify(s.mood));
  // 7. a reset drops what is still out; a room never uses the model
  k.feed('more words here.');
  assert.equal(J().pending, 1);
  k.reset(5);
  assert.equal(J().queued, 0);
  waiting.at(-1).resolve(judgeReply(judgePart('喜', 2, 2, '無', judgeWord('words', '喜', 2, 2))));
  await sleep(5);
  k.advance(.3);
  assert.equal(state({k}).flowers.filter(f => f.sem.n).length, 0, 'an answer to a bouquet that is gone is dropped');
  // 8. an article: read a paragraph at a time before it is written, then played sentence by sentence
  const ZH = '真是謝謝你的好心。\n你把我的心血全毀了。\n\n後來我想通了，沒關係。';
  const lexRead = k.analyze(ZH);
  asked.length = 0;
  answer = req => {
    const table = {'真是謝謝你的好心。': judgePart('怒', -1, 1, '無', judgeWord('謝謝你的好心', '怒', -1, 1)),
      '你把我的心血全毀了。': judgePart('怒', -2, 2, '失去', judgeWord('心血', '哀', -1, 1, '身體'), judgeWord('全毀了', '怒', -2, 2, '失去')),
      '後來我想通了，沒關係。': judgePart('靜', 1, 0, '時間', judgeWord('想通了', '靜', 1, 0), judgeWord('沒關係', '靜', 1, 0))};
    const parts = req.parts.map(t => table[t]);
    return {parts, whole: req.parts.length === 2 ? {f: '怒', v: -2, a: 2, c: '失去'} : {f: '靜', v: 1, a: 0, c: '時間'}, echo: req.parts.length === 2 ? '火還沒熄' : '風停了'};
  };
  assert.equal(await k.judge.article(ZH, true), true);
  assert.equal(asked.length, 2, 'one request a paragraph');
  assert.deepEqual(asked.map(r => r.parts.length), [2, 1]);
  s = state({k});
  assert.equal(s.article.n, 3);
  assert.equal(J().scripted, true);
  const judged = k.judge.read();
  assert.deepEqual(judged.map(x => x.by), ['model', 'model', 'model']);
  assert(judged[0].feel < 0 && lexRead.sentences[0].feel > 0, 'the model hears the irony the lexicon cannot: ' + judged[0].feel + ' ' + lexRead.sentences[0].feel);
  assert(judged[1].feel < judged[0].feel && judged[2].feel > judged[1].feel, 'down, then back: ' + judged.map(x => x.feel));
  assert.equal(judged[1].closes, true);
  for (let i = 0; i < 200 && !state({k}).article.done; i++) k.advance(.5);
  k.advance(4);
  s = state({k});
  assert.equal(s.article.done, true);
  const cards = J().words;
  assert(cards.includes('全毀了*') && cards.includes('沒關係*'), 'the model\'s words were given to the flowers as they were written: ' + cards);
  assert.equal(asked.length, 2, 'playing the article asks nothing more');
  // 8b. a demonstration carries readings made ahead of time: no key, no request
  k.judge.oracle(null);
  const sent = J().calls;
  k.demo('kangqiao');
  assert.equal(J().can, false);
  assert.equal(J().scripted, true, 'the piece comes with its readings');
  for (let i = 0; i < 60; i++) k.advance(.5);
  assert(J().words.filter(w => w.endsWith('*')).length >= 5, 'the flowers read the model\'s words: ' + J().words);
  assert.equal(element('sJudge').textContent, '模型（預先讀好）');
  assert.equal(J().calls, sent, 'nothing is asked');
  k.demo('keysmash');
  assert.equal(J().scripted, false, 'mashing is left to the lexicon');
  k.demo(null);
  k.judge.oracle(() => judgeReply(judgePart('無', 0, 0, '無')));
  // 9. nothing written is kept; the key lives only in its own entry
  k.judge.key('sk-test-1234');
  assert.equal(disk.get('keyfall.llmKey'), 'sk-test-1234');
  assert.equal(disk.get('keyfall.judge'), 'llm');
  for (const [key, value] of disk) if (key !== 'keyfall.llmKey') assert(!/醜惡|花心|hate|心血/.test(String(value)), 'no written text in ' + key);
  k.judge.key('');
  assert.equal(disk.has('keyfall.llmKey'), false);
  k.judge.mode('lexicon');
  k.judge.oracle(null);
  assert.equal(disk.get('keyfall.judge'), 'lexicon');
  disk.delete('keyfall.judge');
  console.log('Passed model reading: held-back words, the answer in order, the lexicon standing in, pauses, memory, resets, articles by paragraph, and nothing kept.');
}
// v2.1: the feeling under the words. Replies in the finer format, with the model stood in for.
const uWord = (t, f, v, a, role = '情', c = '無') => ({t, role, f, v, a, c});
const uPart = (f, v, a, more = {}) => ({words: [], surface: {f, v}, f, v, a, c: '無', blend: '無', gap: 0, arc: '推進', tempo: '穩', open: false, ...more});
const uReply = (parts, more = {}) => ({parts, para: {f: parts.at(-1).f, v: parts.at(-1).v, a: parts.at(-1).a, c: '無', turn: 0}, revise: [], echo: '', ...more});
async function testLearn() {
  const saved = new Map(disk);
  disk.clear();
  const page = (options = {}) => client(false,true,{benchmark:true,inspect:true,ritual:true,...options});
  const today = Math.floor(clock/86400000);
  const entry = (n=3,d=today) => ({g:{'1:1':[n,2,1,2]},d});
  const put = w => disk.set('keyfall.words',JSON.stringify({v:1,w}));
  const warm = t => uWord(t,'喜',89,51,'情','光火');
  const part = (...words) => uPart('喜',89,51,{words});
  const model = (c, answer = () => part(warm('時綿'))) => {
    c.k.judge.oracle(req => uReply(req.parts.map(answer)));
    c.k.judge.mode(true);
  };
  const send = (c, text) => { c.k.feed(text); c.k.advance(.05); };
  const read = c => c.k.judge.learn.state();
  const words = c => c.k.judge.state().words;
  const votes = (c,word='時綿') => read(c).words.find(w => w.word === word)?.count || 0;
  const sample = '霧綿。曦綿。綺綿。瓔珞。愛你。沐嵐。Zenvora happy!';
  const original = c => {
    c.k.reset(77);
    const start = c.platform.draws;
    c.k.feed(sample); c.k.advance(2);
    assert.equal(hash(c),'fc32a011');
    assert.equal(c.platform.draws-start,64);
    assert.deepEqual(words(c),['霧','愛你','happy']);
    assert.deepEqual(state(c).flowers.filter(f=>f.sem.n).map(f=>f.sem),
      [{n:1,v:0,a:0,cat:1},{n:1,v:2,a:1,cat:5},{n:1,v:2,a:1,cat:0}]);
  };
  try {
    // 1. Replay a v3.8 seed with no preference, then with an inactive dictionary.
    const mutations = [], off = page({mutations});
    assert.equal(read(off).on,false);
    original(off);
    model(off,()=>part(warm('綺綿')));
    send(off,'愛綺綿。愛綺綿呀。愛綺綿嗎。\n');
    assert.equal(off.k.judge.state().calls,3);
    assert.equal(read(off).words.length,0);
    assert(!mutations.some(k => k === 'keyfall.words' || k === 'keyfall.learn'));
    off.k.judge.mode(false);
    put({綺綿:entry(),zenvora:entry()});
    original(page());
    disk.delete('keyfall.words');

    // 2. Only confirmed, different sentences count. Spellings share the first display form.
    const c = page(), l = c.k.judge.learn, tables = c.inspect.readerTables();
    c.element('learnToggle').onclick();
    assert.equal(c.element('learnToggle').getAttribute('aria-pressed'),'true');
    assert.match(c.element('privacy').textContent,/個人詞表/);
    model(c,t=>part(warm(t.includes('很')?'很時綿了':t.includes('时')?'时绵':'時綿'),warm('Zenvora')));
    send(c,'初春愛很時綿了 Zenvora。\n仲夏愛时绵 Zenvora。\n');
    assert.equal(read(c).pending,2);
    assert.equal(read(c).active,0);
    c.k.judge.mode(false); c.k.reset(3);
    send(c,'時綿 Zenvora。');
    assert.deepEqual(words(c),[]);
    c.k.judge.mode(true);
    send(c,'深秋愛時綿 Zenvora。');
    assert.equal(read(c).active,0);
    c.k.feed('\n');
    assert.equal(read(c).active,2);
    assert.match(c.element('toast').textContent,/花學會了「zenvora」/);
    assert.deepEqual(read(c).words[0],{word:'時綿',count:3,f:1,v:2,reading:{v:2,a:1,c:2,f:1}});
    assert.deepEqual(c.inspect.readerTables(),tables);
    c.k.judge.mode(false);
    const learnedDisk = disk.get('keyfall.words');
    assert(!/初春|仲夏|深秋/.test(learnedDisk));
    assert.deepEqual(JSON.parse(learnedDisk),{v:1,w:{時綿:entry(),zenvora:entry()}});
    const fresh = page();
    fresh.k.reset(1); send(fresh,'时绵 ZENVORA。');
    assert.deepEqual(words(fresh).sort(),['ZENVORA','时绵']);
    assert.equal(fresh.k.judge.state().calls,0);
    fresh.k.judge.learn.enable(false); fresh.k.reset(1); send(fresh,'時綿 Zenvora。');
    assert.deepEqual(words(fresh),[]);
    assert.equal(disk.get('keyfall.words'),learnedDisk);
    fresh.k.judge.learn.enable(true); send(fresh,'時綿。');
    assert.deepEqual(words(fresh),['時綿']);

    // 3. A duplicate with new context still costs a request. A cache hit after clear costs none.
    l.clear(); c.k.reset(2); model(c,()=>part(warm('時綿'),warm('時綿')));
    const calls = c.k.judge.state().calls;
    send(c,'愛時綿時綿。\n  愛時綿時綿。\n');
    assert.equal(c.k.judge.state().calls,calls+2);
    assert.equal(votes(c),1);
    l.clear(); c.k.reset(2); send(c,'愛時綿時綿。\n');
    assert.equal(c.k.judge.state().calls,calls+2);
    assert.equal(votes(c),0);

    // 4. Check raw fields, including values llmPart would have repaired.
    const reject = (text, raw, reply={}) => {
      c.k.judge.oracle(() => uReply([raw],reply));
      const n = c.k.judge.state().calls;
      send(c,'愛'+text+'。\n');
      assert.equal(c.k.judge.state().calls,n+1,text);
      assert.deepEqual(read(c).words,[],text+JSON.stringify(raw));
    };
    let i = 0;
    const bad = (values, word=warm('時綿'), reply) => reject(++i+'時綿',{...part(word),...values},reply);
    for (const values of [{gap:1},{gap:'0'},{gap:undefined},{surface:undefined},{surface:[]},{open:true},
      {open:undefined},{arc:'轉折'},{arc:undefined}]) bad(values);
    bad({},warm('時綿'),{para:{turn:1}});
    for (const values of [{role:'象'},{role:'轉'},{role:undefined},{f:'無'},{f:'哀'},{f:'瞎'},{v:0,a:1},{v:'89'},
      {v:undefined},{a:undefined},{c:undefined},{t:'沐嵐'}]) bad({},{...warm('時綿'),...values});
    for (const t of ['不時綿','我時綿','時綿嗎','東西','開心','很開心','時愛','happy','the','haha','時綿綺綿綿','時A綿','new word','xy','a'.repeat(25)]) reject(t,part(warm(t)));
    for (const neg of ['沒','不會','並非']) reject(neg+'時綿',part(warm('時綿')));
    for (const neg of ['not','hardly',"isn't"]) reject(neg+' Zenvora',part(warm('Zenvora')));

    // 5. Re-read before settlement, after a visibility flush, and across a delayed paragraph.
    const revise = () => uReply([uPart('哀',-90,40)],{revise:[{n:1,f:'哀',v:-90,a:40}]});
    for (const event of ['', 'visibilitychange', 'pagehide']) {
      c.k.reset(3); model(c);
      send(c,'春'+event+'愛時綿。');
      assert.equal(votes(c),0);
      if (event) {
        c.platform.document.hidden = true; c.dispatch(event); c.platform.document.hidden = false;
        assert.equal(votes(c),1);
      }
      c.k.judge.oracle(revise);
      send(c,'其實很難過。\n');
      assert.equal(votes(c),0);
    }
    let resolve;
    const delayed = () => c.k.judge.oracle(() => new Promise(done => { resolve = done; }));
    const answer = async () => { resolve(uReply([part(warm('時綿'))])); await Promise.resolve(); };
    delayed(); send(c,'遲來的時綿。\n'); await answer();
    assert.equal(votes(c),1);
    send(c,'過期的時綿。\n'); c.k.judge.mode(false); await answer();
    assert.equal(votes(c),1,'epoch invalidated the request');
    l.clear(); model(c); send(c,'推移愛時綿。'+'愛。'.repeat(12));
    assert.equal(votes(c),1,'shifted out of the paragraph');
    send(c,'換模式前愛時綿。'); c.k.judge.mode(false);
    assert.equal(votes(c),2,'settled');

    l.clear(); model(c);
    send(c,'尚未入帳愛時綿。');
    l.enable(false); l.enable(true); c.k.feed('\n');
    assert.equal(votes(c),0,'turning off discards pending evidence');
    delayed(); send(c,'尚在等待愛時綿。');
    l.enable(false); l.enable(true); await answer(); c.k.feed('\n');
    assert.equal(votes(c),0,'a prior request cannot resume collection');
    model(c,t=>part(uWord('時綿','喜',t.includes('春')?50:98,t.includes('夏')?99:0,'情',t.includes('秋')?'水':'無')));
    send(c,'春日愛時綿。\n夏日愛時綿。\n秋日愛時綿。\n');
    assert.deepEqual(JSON.parse(l.export()).w.時綿.g['1:1'],[3,5/3,2/3,1]);
    assert.deepEqual(read(c).words[0].reading,{v:2,a:1,c:1,f:1});

    // 6. Three of four is enough, three of five is not. New consensus revives the word.
    l.clear(); model(c,t=>part(t.includes('冷') ? uWord('時綿','哀',-80,40) : warm('時綿')));
    const vote = (n,side='暖') => send(c,n+side+'愛時綿。\n');
    for (let n=1;n<=3;n++) vote(n);
    vote(4,'冷'); assert.equal(read(c).active,1);
    vote(5,'冷'); assert.equal(read(c).active,0);
    c.k.judge.mode(false); c.k.reset(4); send(c,'時綿。'); assert.deepEqual(words(c),[]);
    c.k.judge.mode(true);
    for (let n=6;n<=8;n++) vote(n);
    assert.equal(read(c).active,1);
    assert.deepEqual(JSON.parse(l.export()).w.時綿.g,{'1:1':[6,2,1,2],'6:-1':[2,-2,1,0]});
    for (let n=9;n<=24;n++) vote(n);
    assert.equal(votes(c),24);
    send(c,'再愛時綿。'); c.dispatch('pagehide');
    assert.equal(votes(c),12);
    c.k.judge.oracle(revise); send(c,'其實受傷了。\n');
    assert.equal(votes(c),24,'revision restores the pre-halving counts');

    // 7. The same reader retains a paused Han prefix and withdraws a Latin preview.
    disk.set('keyfall.words',learnedDisk); c.k.judge.mode(false);
    const live = page(), {k} = live;
    const reset = (text='') => { k.reset(9); if (text) send(live,text); };
    reset('時'); k.advance(.8); send(live,'綿。');
    assert.deepEqual(words(live),['時綿']);
    for (const sep of ['\n','，','a','愛']) {
      reset('時'+sep+'綿。');
      assert(!words(live).includes('時綿'),sep);
    }
    for (const neg of ['不','沒有','並非']) {
      reset(neg+'時綿。');
      assert(!words(live).includes('時綿'),neg);
    }
    reset('雖然時綿，');
    assert.deepEqual(live.inspect.learnProse(),[.45,.45]);
    send(live,'但是時綿。');
    assert.deepEqual(live.inspect.learnProse(),[.45*.38*.88+2*1.9,.45*.38*.88+1.9]);
    reset('Zenvora'); k.advance(1);
    assert.deepEqual(words(live),['Zenvora']);
    send(live,'ble ');
    assert.deepEqual(words(live),[]);
    assert(!state(live).flowers.some(f=>f.sem.n));
    assert.deepEqual(live.inspect.learnProse(),[0,0]);
    reset('not Zenvora!'); assert.equal(state(live).flowers.find(f=>f.sem.n).sem.v,-2);
    reset('very Zenvora!'); assert.equal(state(live).flowers.find(f=>f.sem.n).sem.a,2);
    assert.deepEqual(k.read('時綿 Zenvora'),[]);
    assert.equal(k.prose('時綿 Zenvora').v,0);
    const keys = 'ji3rup wu0 cp3d9 vup ';
    const fixed = () => {
      reset('開心。愛。時綿 Zenvora。');
      return [k.zhuyin(keys),k.pot.words().slice(0,k.pot.words().indexOf('雨')+1),live.inspect.readerTables()];
    };
    const before = fixed();
    assert.equal(before[0].heard,'我今天很開心');
    assert.deepEqual(before[1],['時綿','愛','開心','雨']);
    k.judge.learn.enable(false); assert.deepEqual(fixed(),before);
    k.judge.learn.enable(true);
    model(live); reset(keys+'。'); k.advance(2);
    assert.equal(k.judge.state().calls,0);
    assert(state(live).zhuyin>0);
    reset('愛時綿。');
    assert.deepEqual(words(live),['時綿*'],'only the model played');
    k.judge.oracle(()=>null); reset('愛時綿！');
    assert.deepEqual(words(live).sort(),['愛','時綿'].sort(),'lexicon shadow played on failure');
    k.judge.mode(false);

    reset('Zenvora'); k.advance(1);
    assert.deepEqual(words(live),['Zenvora']);
    k.judge.learn.enable(false);
    assert.deepEqual(words(live),[],'a disabled personal preview is withdrawn');
    k.judge.learn.enable(true);
    const paste = text => live.dispatch('paste',{preventDefault(){},clipboardData:{getData:()=>text}});
    reset(); paste('時綿 Zenvora。'); k.advance(1);
    assert.deepEqual(words(live),[]);
    const prePaste = votes(live);
    model(live); paste('貼上的愛時綿。\n'); k.advance(.1);
    assert.equal(votes(live),prePaste,'pasting does not train the dictionary');
    k.judge.mode(false);
    put({asdfjkl:entry()});
    const noise = page(); model(noise);
    send(noise,'asdfjkl!');
    assert.equal(noise.k.judge.state().calls,0,'a personal match never sends a noise-only fragment');
    assert.deepEqual(words(noise),['asdfjkl']);
    noise.k.judge.mode(false);

    // 8. Exercise the real playback paths with a word in the first line of the demo.
    put({時綿:entry(),zenvora:entry(),時候:entry()});
    const text = '時綿 Zenvora。', play = async on => {
      disk.set('keyfall.learn',on?'1':'0');
      const p = page({sessionByte:42}), {k} = p, result = [];
      const capture = () => result.push([words(p),state(p).flowers.map(f=>f.sem),state(p).scenes,k.judge.read(),state(p).typed]);
      const initial = k.judge.learn.export();
      k.reset(9); k.scene('wave',0); send(p,text); capture();
      assert(state(p).scenes.length);
      k.reset(9); result.push(k.analyze(text));
      k.article(text,true); k.advance(9); assert(state(p).article.done); capture();
      k.demo('congcong'); k.advance(9); assert(state(p).demo.typed>=12); capture();
      k.demo(null);
      model(p); k.reset(9); k.scene('wave',0); send(p,'時綿。');
      assert.equal(k.judge.state().calls,0);
      assert(await k.judge.article(text,true)); k.advance(9);
      assert(state(p).article.done && k.judge.state().calls>0); capture();
      p.dispatch('pagehide');
      assert.equal(k.judge.learn.export(),initial);
      k.judge.mode(false);
      return result;
    };
    assert.deepEqual(await play(false),await play(true));
    const view = async on => {
      disk.set('keyfall.learn',on?'1':'0');
      const access = [], data = {v:1,t:text,seed:7,quick:true};
      const p = page({hash:'#s=u'+Buffer.from(JSON.stringify(data)).toString('base64url'),reads:access,mutations:access,network:access});
      for (let n=0;n<100 && !p.k.share.state().data;n++) await sleep(2);
      assert.equal(p.k.share.state().phase,'sealed');
      p.element('shareStart').onclick(); p.k.advance(12);
      assert(state(p).article.done);
      p.dispatch('pagehide'); p.dispatch('storage',{key:'keyfall.learn',newValue:'1'});
      assert.deepEqual(access,[]);
      assert.deepEqual(read(p),{on:false,active:0,pending:0,words:[]});
      return [words(p),state(p).flowers.map(f=>f.sem),p.k.judge.read()];
    };
    assert.deepEqual(await view(false),await view(true));
    const a=client();
    disk.set('keyfall.learn','0'); disk.delete('keyfall.words');
    const b=client();
    assert(read(a).active && !read(b).active);
    assert(await a.k.join(0,'小春')); assert(await b.k.watch());
    await type(a,text); await advance([a,b],1600);
    agree([a,b]); assert.equal(state(a).typed,Array.from(text).length);
    assert(!state(a).flowers.some(f=>f.sem.n));
    await b.k.leave(); await a.k.leave();

    // 9. Persistence, partial corruption, eviction, and storage events from a second tab.
    disk.set('keyfall.learn','1'); disk.set('keyfall.words','{');
    assert.equal(read(page()).active,0);
    put({時綿:entry(),沐嵐:entry(2,today-120),瓔珞:entry(3,today-180),東西:entry(),happy:entry(),
      'not a word':entry(),'<b>':entry(),曦綿:null,啁啾:entry(25),綺綿:{g:{'1:1':[3,9,0,0]},d:today},
      榛綿:{g:{'1:1':[3,1,1,99],'6:-1':[1,-1,0,0]},d:today},後綿:entry(3,today+1)});
    const valid = page();
    assert.deepEqual(read(valid).words.map(w=>w.word),['時綿','瓔珞','榛綿']);
    assert.equal(votes(valid,'榛綿'),1);
    const many = Object.fromEntries(Array.from({length:500},(_,n)=>['曦'+String.fromCodePoint(0x20000+n),entry()]));
    put({...many,時綿:entry(3,today-200),瓔珞:entry(1,today-1),沐嵐:entry(1,today-5)});
    const full = read(page());
    assert.equal(full.words.length,500);
    assert.equal(full.active,500);
    assert(!full.words.some(w=>w.word==='時綿'));
    put({時綿:entry(3,today-121),沐嵐:entry(1),瓔珞:entry(1,today-3),...Object.fromEntries(Object.entries(many).slice(0,498))});
    const trimmed = page();
    assert.equal(votes(trimmed,'沐嵐'),1);
    assert.equal(votes(trimmed,'瓔珞'),0);
    assert.equal(votes(trimmed),3);
    const denied = page({deny:true});
    denied.k.judge.learn.enable(true); model(denied);
    send(denied,'甲愛時綿。\n乙愛時綿。\n丙愛時綿。\n');
    assert.equal(read(denied).active,1);
    denied.k.judge.mode(false); denied.k.reset(9); send(denied,'時綿。');
    assert.deepEqual(words(denied),['時綿']);
    put({時綿:entry(1)});
    const tab = page(), second = page();
    model(tab); model(second);
    send(tab,'第一頁愛時綿。\n'); send(second,'第二頁愛時綿。\n');
    assert.equal(votes(second),3,'merge with the latest record');
    send(second,'提早入帳愛時綿。'); second.dispatch('pagehide');
    send(tab,'別頁愛時綿。\n');
    assert.equal(votes(tab),5);
    second.k.judge.oracle(revise); send(second,'其實很冷。\n');
    assert.equal(votes(second),4,'keep the other tab’s vote across revision');
    model(second);
    send(second,'等待入帳愛時綿。');
    tab.k.judge.learn.clear();
    second.dispatch('storage',{key:'keyfall.words',newValue:disk.get('keyfall.words')});
    second.k.feed('\n');
    assert.equal(votes(second),0);
    tab.k.judge.learn.enable(false);
    second.dispatch('storage',{key:'keyfall.learn',newValue:'0'});
    assert.equal(read(second).on,false);
    send(second,'不該儲存愛時綿。\n');
    assert.equal(read(second).words.length,0);
    second.k.judge.mode(false);

    // 10. UI deletion, pending and in-flight evidence, plain JSON export, and the seeded stream.
    disk.set('keyfall.learn','1'); put({沐嵐:entry(1),時綿:entry()});
    const downloads=[], ui=page({downloads}), {element}=ui;
    element('learnDetails').open=true; element('learnDetails').ontoggle();
    assert.match(element('learnList').children[0].children[0].textContent,/時綿.*喜.*冷暖\s2.*3\s次/);
    const del=element('learnList').children[0].children[1];
    assert.match(del.getAttribute('aria-label'),/時綿/);
    element('learnExport').onclick();
    assert.equal(downloads[0][0],'keyfall-words.json');
    assert.equal(ui.k.judge.learn.export(),disk.get('keyfall.words'));
    model(ui); send(ui,'這一句愛時綿。'); del.onclick(); ui.k.feed('\n');
    assert.equal(votes(ui),0);
    assert(!disk.get('keyfall.words').includes('時綿'));
    send(ui,'這一句也愛時綿。');
    ui.k.judge.oracle(()=>new Promise(done=>{resolve=done;})); send(ui,'尚未回來愛時綿。');
    element('learnClear').onclick(); assert.equal(read(ui).pending,1);
    element('learnClear').onclick(); await answer(); ui.k.feed('\n');
    assert.deepEqual(JSON.parse(disk.get('keyfall.words')),{v:1,w:{}});
    assert(element('learnClear').disabled && element('learnExport').disabled);
    ui.k.judge.mode(false); ui.k.reset(9); send(ui,'時綿。');
    assert.deepEqual(words(ui),[]);
    put({時綿:entry(),zenvora:entry()});
    const sequence = on => {
      const p = page(); p.k.judge.learn.enable(on); p.k.reset(42);
      const result = [];
      for (const s of ['愛時綿。','Zenvora!','時綿。','開心。']) {
        send(p,s);
        result.push([p.platform.draws,p.inspect.fallerStarts().map(f=>f.x)]);
      }
      assert.equal(p.k.judge.state().calls,0);
      assert.equal(words(p).includes('時綿'),on);
      return result;
    };
    assert.deepEqual(sequence(true),sequence(false));
    console.log('Passed learn: default off, evidence, deduplication, filters, revisions, consensus, live reading, isolation, storage, erasure and seeded draws.');
  } finally {
    disk.clear();
    for (const [key,value] of saved) disk.set(key,value);
  }
}

async function testUndertone() {
  const {k, element} = client(false, true, {benchmark: true});
  const J = () => k.judge.state(), L = () => k.life.state(), S = () => state({k});
  const asked = [];
  let answer = req => uReply(req.parts.map(() => uPart('無', 0, 0)));
  k.judge.mode('llm');
  k.judge.oracle(req => { asked.push(req); return answer(req); });
  k.reset(5);
  // 1. the finer scale: whole numbers for the lexicon's paths, the finer ones beside them
  let one = k.judge.one({f: '哀', v: -58, a: 42, c: '失去'}, true);
  assert.deepEqual([one.v, one.a, one.fv, one.fa, one.f], [-1, 1, -1.16, .84, 6], 'a hundredth scale: ' + JSON.stringify(one));
  one = k.judge.one({f: '失', v: -85, a: 66, c: '失去'}, true);
  assert.equal(one.v, -2, 'very cold is the lexicon\'s coldest, and grows thorns');
  one = k.judge.one({f: '哀', v: -1, a: 1, c: '無'});
  assert.equal(one.fv, undefined, 'an older answer keeps its own units');
  let part = k.judge.part(uPart('失', -58, 42, {surface: {f: '靜', v: 2}, gap: 2, blend: '念', arc: '轉折', tempo: '頓', words: [uWord('收進來', '失', -56, 40, '象')]}));
  assert.deepEqual([part.said, part.gap, part.blend, part.arc, part.tempo, part.words[0].role, part.surface.f], [true, 2, 5, '轉折', '頓', '象', 3]);
  part = k.judge.part({words: [], f: '喜', v: 2, a: 1, c: '無'});
  assert.deepEqual([part.said, part.gap, part.blend, part.arc, part.surface === part.reading], [false, 0, 0, '', true], 'an older part says what it means');
  part = k.judge.part(uPart('喜', 60, 30, {surface: {f: '喜', v: 70}, gap: 2}));
  assert.equal(part.gap, 0, 'the same feeling on both layers is no gap, whatever the model says');
  // 2. the paragraph so far goes with each sentence; a new line makes it background
  k.feed('媽媽的拖鞋還在門口。');
  k.feed('我每天出門都會跨過它。');
  assert.equal(asked.length, 2);
  assert.deepEqual([...asked[0].earlier], []);
  assert.deepEqual([...asked[1].earlier], ['媽媽的拖鞋還在門口。'], 'the sentence before goes with the next');
  assert.match(k.judge.request(asked[1]).input, /〔本段先前〕\np1\. 媽媽的拖鞋還在門口。/);
  k.feed('\n');
  assert.deepEqual(J().paragraph, [], 'a new line closes the paragraph');
  assert.match(J().prior, /拖鞋.*跨過/);
  k.feed('今天下雨。');
  assert.deepEqual([...asked[2].earlier], []);
  assert.match(asked[2].context, /跨過它/, 'the paragraph before is background now');
  k.reset(5);
  for (let i = 0; i < 10; i++) k.feed('第' + i + '句很平常。');
  assert.equal(asked.at(-1).earlier.length, 8, 'at most eight sentences before');
  assert.equal(asked.at(-1).earlier[0], '第1句很平常。', 'the oldest go first');
  // the same sentence after a different paragraph is read again, not taken from memory
  k.reset(5);
  let calls = asked.length;
  k.feed('他走了。今天下雨。');
  k.reset(5);
  k.feed('我們去野餐。今天下雨。');
  assert.equal(asked.length, calls + 4, 'what came before is part of what is remembered');
  // 3. a plain thing that carries the feeling counts for more, and seeps into its colour
  k.reset(5);
  answer = req => uReply([uPart('失', -62, 49, {surface: {f: '無', v: 0}, gap: 2, words: [uWord('兩杯咖啡', '失', -62, 49, '象')]})]);
  k.feed('點了兩杯咖啡。');
  k.advance(.12);
  let s = S(), tag = s.tags.find(t => t.word === '兩杯咖啡');
  assert(tag && tag.role === '象' && tag.ink < .4 && tag.bleeding, 'a carrier starts pale: ' + JSON.stringify(tag));
  let flower = s.flowers.find(f => f.sem.n);
  assert(Math.abs(flower.feel[9] - 1 / .6) < .01, 'and weighs more on its flower: ' + flower.feel[9]);
  k.advance(1.8);
  tag = S().tags.find(t => t.word === '兩杯咖啡');
  assert(tag.ink === 1 && !tag.bleeding && tag.hue === 357, 'then it shows the colour of loss: ' + JSON.stringify(tag));
  k.reset(5);
  answer = req => uReply([uPart('喜', 80, 40, {words: [uWord('開心', '喜', 80, 40)]})]);
  k.feed('好開心。');
  k.advance(.3);
  s = S(); tag = s.tags.find(t => t.word === '開心');
  assert(tag.ink === 1 && tag.hue === 46, 'a word that says its feeling wears its colour at once, the sunflower\'s gold: ' + JSON.stringify(tag));
  assert(Math.abs(s.flowers.find(f => f.sem.n).feel[1] - 1) < .01);
  k.card(s.flowers.findIndex(f => f.sem.n));
  // 4. what was said breathes over what was meant
  k.reset(5);
  answer = req => uReply([uPart('哀', -50, 40, {surface: {f: '喜', v: 60}, gap: 2, words: [uWord('笑著', '哀', -40, 30), uWord('謝謝', '哀', -40, 30)]})]);
  k.feed('我笑著說謝謝。');
  k.advance(2);
  flower = S().flowers.find(f => f.sem.n);
  assert(flower.face && Math.abs(flower.face.dis - .667) < .01 && flower.face.hue === 46, 'the flower carries the colour of the words: ' + JSON.stringify(flower.face));
  const hues = [];
  for (let i = 0; i < 40; i++) { k.advance(.05); hues.push(S().flowers.find(f => f.id === flower.id).hue); }
  const spread = Math.max(...hues) - Math.min(...hues);
  assert(spread > 4, 'and its petals breathe between the two: ' + spread.toFixed(2));
  assert.match(element('readMark').textContent, /^哀 · 冷暖 −1 · 張力 0\.8 · 字面喜 · 落差 2 ｜/);
  k.reset(5);
  answer = req => uReply([uPart('哀', -50, 40, {words: [uWord('難過', '哀', -50, 40)]})]);
  k.feed('我很難過。');
  k.advance(2);
  assert.equal(S().flowers.find(f => f.sem.n).face, null, 'no gap, one colour');
  // 5. the model's turn turns the garden at that sentence
  k.reset(5);
  answer = req => uReply(req.parts.map(t => /開心/.test(t) ? uPart('喜', 70, 40, {words: [uWord('開心', '喜', 70, 40)]}) : uPart('喜', 72, 40, {arc: '轉折', words: [uWord('可是', '喜', 70, 40, '轉')]})));
  k.feed('我很開心。'); k.feed('今天很開心。'); k.feed('我真的很開心。');
  k.advance(1);
  assert.equal(k.judge.kick(), 0);
  answer = req => uReply([uPart('失', -70, 60, {arc: '轉折', words: [uWord('走了', '失', -70, 60, '轉')]})]);
  k.feed('可是他走了。');
  k.advance(.2);
  assert(k.judge.kick() <= -.3, 'the turn kicks: ' + k.judge.kick());
  assert.equal(S().ecology.biome, 'dusk', 'and the garden turns towards dusk at once: ' + S().ecology.biome);
  assert.equal(L().cue.arc, '轉折');
  k.advance(5);
  assert.equal(k.judge.kick(), 0, 'for a few seconds');
  // 6. a later sentence re-reads an earlier one: its words change colour from the last back, its flowers move, the heart jumps
  k.reset(5);
  answer = req => uReply([uPart('喜', 60, 30, {words: [uWord('笑得好大聲', '喜', 60, 40)]})]);
  k.feed('我們笑得好大聲。');
  k.advance(1);
  const before = S().flowers.find(f => f.sem.n), firstPoint = L().flow[0];
  assert(firstPoint.v > 1);
  k.advance(8);
  answer = req => uReply([uPart('哀', -84, 72, {arc: '轉折', words: [uWord('哭了很久', '哀', -84, 72)]})], {revise: [{n: 1, f: '哀', v: -24, a: 30}]});
  k.feed('散場後，我在車上哭了很久。');
  k.advance(.2);
  assert.equal(asked.at(-1).earlier.length, 1);
  s = S();
  assert(s.tags.find(t => t.word === '笑得好大聲').bleeding, 'the earlier word takes its new colour');
  const after = s.flowers.find(f => f.id === before.id);
  assert(after.sem.v < before.sem.v, 'its flower takes half a reading more: ' + before.sem.v + ' → ' + after.sem.v);
  assert(L().flow[0].v < 0 && L().flow[0].ghost, 'its point on the compass moves: ' + JSON.stringify(L().flow[0]));
  assert(['原來剛才那句，不是那個意思。', '我又讀了一次前面。', '前面那句，現在聽起來不一樣了。'].includes(L().said), 'and the bouquet says so: ' + L().said);
  k.advance(2);
  assert.equal(S().tags.find(t => t.word === '笑得好大聲')?.hue ?? 216, 216);
  // at most three a time
  k.reset(5);
  answer = req => uReply(req.parts.map(() => uPart('喜', 40, 20, {words: [uWord('好', '喜', 40, 20)]})));
  for (const text of ['一切都好。', '天氣也好。', '工作也好。', '朋友也好。']) { k.feed(text); k.advance(1); }
  answer = req => uReply([uPart('哀', -60, 40)], {revise: [1, 2, 3, 4].map(n => ({n, f: '哀', v: -40, a: 30}))});
  k.feed('只是我很想你。');
  k.advance(.3);
  assert.deepEqual(L().flow.map(p => p.v < 0), [false, true, true, true, true], 'three sentences re-read, the oldest left: ' + L().flow.map(p => p.v));
  // 7. a sentence left open weighs less until the next one turns it
  k.reset(5);
  answer = req => uReply([uPart('哀', -58, 31, {open: true, arc: '鋪陳', tempo: '頓', words: [uWord('很累', '哀', -58, 31)]})]);
  k.feed('雖然很累，');
  k.advance(1.6);
  k.advance(.2);
  s = S();
  assert.equal(s.tags.find(t => t.word === '很累').dim, .7, 'an open sentence hangs its words lightly');
  assert.match(element('readMark').textContent, /…（等下一句）/);
  const openV = s.ecology.v;
  assert.equal(L().cue.arc, '鋪陳');
  assert.equal(L().cue.bud, .7, 'a setting-out holds the buds back');
  answer = req => uReply([uPart('喜', 79, 49, {arc: '轉折', words: [uWord('很開心', '喜', 82, 49)]})]);
  k.feed('但是很開心。');
  k.advance(.3);
  s = S();
  assert.equal(s.tags.find(t => t.word === '很累')?.dim ?? 1, 1, 'the next sentence lifts it');
  assert(L().flow[0].v > 0, 'and turns it: ' + JSON.stringify(L().flow));
  const closed = client(false, true, {benchmark: true});
  closed.k.judge.mode('llm');
  closed.k.judge.oracle(() => uReply([uPart('哀', -58, 31, {words: [uWord('很累', '哀', -58, 31)]})]));
  closed.k.reset(5);
  closed.k.feed('雖然很累。');
  closed.k.advance(.3);
  assert(state(closed).ecology.v < openV, 'a closed sentence of the same mind weighs more: ' + state(closed).ecology.v + ' ' + openV);
  // 8. a catch in the throat, a climax, a lingering close
  k.reset(5);
  answer = req => uReply([uPart('失', -60, 50, {arc: '高點', tempo: '頓', words: [uWord('空著', '失', -60, 50, '象')]})]);
  k.feed('那張椅子一直空著。');
  k.advance(.15);
  assert(L().hold > .5 && L().choke > .5, 'the bouquet holds its breath: ' + L().hold);
  k.advance(2);
  assert(L().choke < .1);
  answer = req => uReply([uPart('念', -20, 20, {arc: '餘韻', tempo: '延'})]);
  k.feed('風還在吹。');
  k.advance(.2);
  assert.deepEqual([L().cue.weather, L().cue.bpm], [1.6, -12], 'the weather lingers and the heart slows');
  k.advance(9);
  assert.equal(L().cue.arc, '', 'and the pace comes back by itself');
  // 9. two fragments in one request: the paragraph and its turn are applied with the last
  k.reset(5);
  const waiting = [];
  answer = req => new Promise(resolve => waiting.push({req, resolve}));
  for (const text of ['一。', '二。', '三。', '天氣很好。', '可是我一個人。']) k.feed(text);
  assert.equal(waiting.length, 3, 'three requests at a time');
  waiting[0].resolve(uReply([uPart('無', 0, 0)]));
  await sleep(5);
  assert.equal(waiting.length, 4);
  assert.deepEqual([...waiting[3].req.parts], ['天氣很好。', '可是我一個人。'], 'the two that waited go together');
  waiting[1].resolve(uReply([uPart('無', 0, 0)])); waiting[2].resolve(uReply([uPart('無', 0, 0)]));
  waiting[3].resolve(uReply([uPart('喜', 70, 30, {words: [uWord('很好', '喜', 70, 30)]}), uPart('哀', -50, 40, {surface: {f: '無', v: 0}, gap: 2, words: [uWord('一個人', '哀', -50, 40, '象')]})],
    {para: {f: '哀', v: -30, a: 40, c: '無', turn: 2}}));
  await sleep(5);
  k.advance(.2);
  assert(k.judge.kick() < 0, 'the paragraph names its turn, and the garden turns there: ' + k.judge.kick());
  // 10. an article: read in hindsight, paced by the model and the page together
  k.reset(5);
  asked.length = 0;
  const ART = '天氣很好，陽光很暖。\n我一個人去了我們常去的那家店。\n點了兩杯咖啡。';
  answer = req => uReply([uPart('喜', 76, 18, {arc: '鋪陳', tempo: '緩'}),
    uPart('念', -48, 43, {surface: {f: '無', v: -5}, gap: 2, arc: '轉折', tempo: '穩', words: [uWord('那家店', '念', -31, 30, '象')]}),
    uPart('失', -59, 49, {surface: {f: '無', v: 0}, gap: 2, arc: '高點', tempo: '急', words: [uWord('兩杯咖啡', '失', -62, 49, '象')]})], {para: {f: '失', v: -31, a: 41, c: '失去', turn: 2}, echo: '日光照著兩杯'});
  assert.equal(await k.judge.article(ART, true), true);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].hindsight, true, 'a paragraph is read knowing its end');
  assert.match(k.judge.request(asked[0]).input, /整段一次讀完/);
  const read = k.judge.read();
  assert.deepEqual(read.map(x => x.arc), ['鋪陳', '轉折', '高點']);
  assert.deepEqual(read.map(x => x.gap), [0, 2, 2]);
  assert(read[1].surface > read[1].feel, 'what the sentence said lies warmer than what it meant: ' + read[1].surface + ' ' + read[1].feel);
  assert.equal(read[1].turning, true);
  assert(read[2].pace < 1 && read[2].after < 1, 'a hurried sentence is written faster: ' + read[2].pace);
  assert(read[2].feel < 0 && read[0].feel > 0, 'warm, then cold: ' + read.map(x => x.feel));
  assert.notEqual(read[1].biome, read[0].biome);
  for (let i = 0; i < 200 && !S().article.done; i++) k.advance(.5);
  k.advance(4);
  k.arcView(1);
  assert.match(k.judge.note(), /底層念 · 字面平 · 落差 2/, 'looking back at a sentence names both layers: ' + k.judge.note());
  k.arcView(null);
  // 11. readings made ahead of time: the older rows and the longer ones
  const old = k.judge.presetPart(['9107', [['走了', '9107']]]);
  assert.deepEqual([old.reading.f, old.reading.v, old.said, old.words[0].role], [9, -1, false, '情']);
  const fresh = k.judge.presetPart(['9116', [['兩杯咖啡', '9117', '象']], '', '0222001' + 'a0' + '6b']);
  assert.deepEqual([fresh.said, fresh.surface, fresh.gap, fresh.blend, fresh.arc, fresh.tempo, fresh.open, fresh.words[0].role],
    [true, null, 2, 2, '鋪陳', '急', true, '象'], 'a plain surface is no feeling at all');
  assert(Math.abs(fresh.reading.fv - (0xa0 / 63.75 - 2)) < .002 && Math.abs(fresh.reading.fa - .839) < .002);
  // 12. the letter is told which sentences said one thing and meant another
  k.reset(5);
  answer = req => uReply([/笑/.test(req.parts[0]) ? uPart('哀', -50, 40, {surface: {f: '喜', v: 60}, gap: 3, arc: '轉折'}) : uPart('喜', 60, 30)]);
  k.feed('今天很好。');
  k.feed('我笑著說沒事。');
  k.advance(.5);
  assert.match(L().letterInput, /哀·冷（字面暖）/);
  assert.match(L().letterInput, /〔走勢〕轉折在第 2 句/);
  // 13. the same seed with the voice and the compass on or off grows the same bouquet
  const grown = [];
  for (const on of [true, false]) {
    const c = client(false, true, {benchmark: true});
    c.k.judge.mode('llm');
    c.k.judge.oracle(req => uReply(req.parts.map(t => /笑/.test(t) ? uPart('哀', -50, 40, {surface: {f: '喜', v: 60}, gap: 2, arc: '高點', tempo: '頓', words: [uWord('笑著', '哀', -40, 30)]}) :
      uPart('失', -60, 50, {arc: '轉折', words: [uWord('空著', '失', -60, 50, '象')]})), {revise: req.earlier.length ? [{n: 1, f: '失', v: -40, a: 30}] : []}));
    c.k.life.set('voice', on); c.k.life.set('compass', on);
    c.k.reset(5);
    c.k.feed('我笑著說謝謝。'); c.k.advance(1); c.k.feed('椅子一直空著。'); c.k.advance(3);
    grown.push(state(c).flowers.map(f => [f.kind, f.sem, f.feel, f.face]));
  }
  assert.deepEqual(grown[0], grown[1], 'the voice and the compass only show; they change nothing');
  k.judge.oracle(null);
  k.judge.mode('lexicon');
  disk.delete('keyfall.judge'); disk.delete('keyfall.voice'); disk.delete('keyfall.compass');
  console.log('Passed the feeling under the words: the finer scale, the paragraph so far, carriers that seep, petals that breathe, the turn, re-reading, open sentences, the pace of a sentence, articles in hindsight, longer presets, the letter, and nothing changed by showing it.');
}
// The bouquet's own life: its voice, the path of the sentences, its heart, what it remembers, its letter.
async function testLife() {
  disk.delete('keyfall.memory'); disk.delete('keyfall.voice'); disk.delete('keyfall.compass');
  const {k, element} = client(false, false, {benchmark: true});
  const L = () => k.life.state(), settle = (seconds = 1.2) => k.advance(seconds);
  k.reset(5);
  // 1. asleep until the first key; then a greeting, spoken a character at a time
  assert.equal(L().awake, false);
  assert.equal(L().said, '');
  assert.equal(L().compassShown, false, 'nothing to show before anything is read');
  assert.equal(L().glow, 1, 'the light is left alone until the bouquet has been woken');
  k.feed('a');
  assert.equal(L().awake, true);
  const hello = L().said;
  assert.match(hello, /我聽見了。$|我也醒著。$/, 'the first key is answered: ' + hello);
  k.advance(.02);
  assert(L().shown.length >= 1 && L().shown.length < hello.length, 'the line is being spoken: ' + L().shown);
  settle();
  assert.equal(L().shown, hello, 'and is spoken to its end');
  k.advance(9);
  assert.equal(L().said, '', 'a line fades by itself');
  assert.equal(L().shown, '');
  // 2. every sentence is one point on the path; a sudden turn makes the heart jump
  k.feed('i am so happy and i love this joy. ');
  settle(.3);
  let flow = L().flow;
  assert.equal(flow.length, 1, 'a full stop closes a sentence');
  assert(flow[0].v > 1 && flow[0].by === 'lexicon' && flow[0].f > 0, 'a warm sentence with a feeling of its own: ' + JSON.stringify(flow[0]));
  assert.equal(L().compassShown, true, 'the compass appears with the first sentence');
  k.advance(8);
  k.feed('i hate this pain and i cry. ');
  flow = L().flow;
  assert.equal(flow.length, 2);
  assert(flow[1].v < -1 && flow[0].v - flow[1].v >= 3, 'the turn: ' + flow.map(p => p.v));
  assert.equal(L().said, '變得好快。', 'the bouquet notices a sudden turn');
  assert(L().glow > 1.2, 'and its light jumps: ' + L().glow);
  k.advance(3);
  assert(L().glow < 1.25);
  assert(L().heart.v < flow[0].v && L().heart.a >= 0, 'its own mood follows behind: ' + JSON.stringify(L().heart));
  // 3. a word that keeps coming back is noticed, and remembered
  k.advance(8);
  k.feed('sad ');
  k.feed('sad ');
  assert.notEqual(L().said, '你又寫了「sad」。');
  k.feed('sad ');
  assert.equal(L().said, '你又寫了「sad」。');
  assert.deepEqual(L().heard.find(([word]) => word === 'sad'), ['sad', 3]);
  assert(k.judge.stateLine().includes('sad×3') && /心情：冷暖 -?\d/.test(k.judge.stateLine()), 'what it would tell the model about itself: ' + k.judge.stateLine());
  // 4. a paragraph closes with where it began and where it ended
  k.reset(5);
  assert.deepEqual(L().flow, [], 'a reset clears the path');
  assert.deepEqual(L().heard, []);
  k.feed('i am so happy. ');
  k.feed('we laugh with joy. ');
  k.feed('then i cry in grief. ');
  k.advance(7);
  k.feed('\n');
  settle(.2);
  assert.match(L().said, /^這一段，從「喜」走到了「哀」。$/, 'the paragraph in a line: ' + L().said + ' ' + JSON.stringify(L().flow));
  // 5. left alone it muses, then dozes; a key wakes it
  k.advance(10);
  const mused = L().said;
  assert(mused && !/^這一段/.test(mused), 'a line into the silence: ' + mused);
  k.advance(20); k.advance(18.5);
  assert.equal(L().asleep, true, 'most of a minute and it dozes');
  assert.equal(L().said, '我瞇一下，你寫我就醒。');
  k.advance(4);
  const dim = L().glow;
  assert(dim < .95, 'its light sinks while it sleeps: ' + dim);
  k.feed('x');
  assert.equal(L().asleep, false);
  assert.match(L().said, /^(我醒了。|嗯，我在。|你回來了。)$/);
  // 6. the letter: put together on the page from the record, nothing sent
  const calls = k.judge.state().calls;
  k.life.letter();
  assert.match(L().letter, /^你寫了三句，我一句一句跟著。從「喜」開始，停在「哀」。/, L().letter);
  assert(L().letter.includes('現在我是「'), L().letter);
  assert(L().letter.includes('第三句忽然冷下來'), 'the turn is counted as an ordinal: ' + L().letter);
  assert.match(L().letterBy, /沒有連網/);
  assert.equal(element('letterCard').hidden, false);
  assert.equal(k.judge.state().calls, calls, 'the lexicon\'s letter never leaves the page');
  k.feed('y');
  assert.equal(L().letter, '', 'writing on puts the letter away');
  assert.equal(element('letterCard').hidden, true);
  // 7. the voice and the compass can each be turned off
  k.life.set('voice', false);
  assert.equal(disk.get('keyfall.voice'), '0');
  assert.equal(k.life.say('測試'), false);
  assert.equal(L().shown, '');
  k.life.set('compass', false);
  k.advance(.2);
  assert.equal(L().compassShown, false);
  k.life.set('voice', true); k.life.set('compass', true);
  k.advance(.2);
  assert.equal(L().compassShown, true);
  assert.equal(k.life.say('測試'), true);
  // 8. with the model reading, the bouquet's line is the model's, and it holds its breath while it waits
  let answer = () => new Promise(() => {});
  const asked = [];
  k.judge.oracle(req => { asked.push(req); return answer(req); });
  k.judge.mode('llm');
  k.reset(5);
  k.feed('比心還醜惡的，是你的花心。');
  k.advance(.6);
  assert(L().hold > .8, 'it holds still while the model reads: ' + L().hold);
  assert.equal(L().flow.length, 0);
  k.reset(5);
  answer = req => req.letter ? {letter: '我的葉尖還涼著，可是根裡有水了。'} :
    {...judgeReply(judgePart('怒', -2, 2, '草木', judgeWord('醜惡', '怒', -2, 2), judgeWord('花心', '怒', -2, 1, '草木'))), echo: '刺從葉子底下長出來'};
  k.advance(8);
  k.feed('比心還醜惡的，是你的花心。');
  k.advance(.4);
  assert.equal(L().said, '刺從葉子底下長出來', 'the model speaks for the bouquet');
  assert.deepEqual(L().flow, [{v: -2, a: 2, f: 7, by: 'model'}]);
  assert(L().hold < .3);
  assert.equal(L().strong, '醜惡');
  k.feed('可是我還是愛你。');
  k.advance(.4);
  assert(asked.at(-1).state.includes('最近幾句的情感：怒'), 'the model is told where the bouquet has been: ' + asked.at(-1).state);
  k.life.letter();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(L().letter, '我的葉尖還涼著，可是根裡有水了。');
  assert.match(L().letterBy, /^模型替花束寫的/);
  assert.match(asked.at(-1).letter, /^〔來源〕對方當場打的字\n\n〔一路〕怒·很冷 → /, 'the letter is written from the record: ' + asked.at(-1).letter);
  assert(asked.at(-1).letter.includes('〔此刻〕此刻的生態：') && asked.at(-1).letter.includes('〔最近〕'));
  answer = req => req.letter ? null : judgeReply(judgePart('無', 0, 0, '無'));
  k.life.letter();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(L().letter, /^你寫了/, 'no answer, and the bouquet writes from its own record');
  assert.match(L().letterBy, /^模型沒有回應/);
  k.life.letter(false);
  k.judge.mode('lexicon');
  k.judge.oracle(null);
  // 9. what it keeps between visits: the last biome and the time, never a word
  const kept = JSON.parse(disk.get('keyfall.memory') || 'null');
  assert(kept && typeof kept.b === 'string' && Number.isSafeInteger(kept.t) && Object.keys(kept).length === 2, 'only where it was and when: ' + disk.get('keyfall.memory'));
  for (const key of ['keyfall.memory', 'keyfall.voice', 'keyfall.compass']) assert(!/happy|sad|醜惡|花心|grief/.test(String(disk.get(key))), 'no written text in ' + key);
  k.life.remember('rain', 3);
  k.feed('z');
  assert.equal(L().said, '3 個小時了。你走的時候，我這裡還在下雨。', 'it says how long it has been, and how it was left');
  // 9b. a piece the page writes out: each paragraph is summed up as it closes, and the whole at the end
  k.reset(5);
  k.article('I am so happy. We laugh with joy. The sun is warm and bright.\n\nThen I cry in grief. I hate this pain. I am sad and alone.', true);
  const lines = new Set();
  for (let i = 0; i < 400 && !state({k}).article.done; i++) { k.advance(.25); if (L().said) lines.add(L().said); }
  for (let i = 0; i < 32; i++) { k.advance(.25); if (L().said) lines.add(L().said); }
  assert.equal(L().count, 6, 'six sentences on the path: ' + JSON.stringify(L().flow));
  assert([...lines].some(line => /^這一段，/.test(line)), 'a paragraph is summed up: ' + [...lines]);
  assert([...lines].some(line => /^從「.」到「.」，我都聽見了。$/.test(line)), 'and the whole piece at its end: ' + [...lines]);
  assert.match(k.life.local(), /^你寫了六句，/);
  k.demo('kangqiao');
  for (let i = 0; i < 40; i++) k.advance(.5);
  assert(L().count >= 2, 'the demonstration is on the path as well: ' + L().count);
  assert.match(k.life.local(), /^這一篇有/, 'a demonstration is not taken for the visitor\'s own writing');
  k.demo(null);
  // 10. a room hears none of it
  disk.delete('keyfall.memory'); disk.delete('keyfall.voice'); disk.delete('keyfall.compass'); disk.delete('keyfall.judge');
  const seat = client();
  await seat.k.join(0, '阿明');
  seat.k.feed('happy sad happy sad ');
  seat.k.advance(1);
  assert.equal(seat.k.life.state().said, '');
  assert.equal(seat.k.life.state().compassShown, false);
  assert.equal(seat.k.life.say('不會說'), false, 'the voice belongs to the bouquet you tend alone');
  assert.equal(seat.k.life.state().glow, 1);
  console.log('Passed the bouquet\'s own life: its greeting, the path of sentences, the sudden turn, the word that returns, the paragraph, dozing and waking, the letter from either reader, and the little it remembers.');
}
// 花靈 (v2.3): weather motes gather into a tilted ASCII face on a few moments, hold, then scatter along the wind.
async function testFace() {
  for (const key of ['keyfall.memory', 'keyfall.voice', 'keyfall.compass', 'keyfall.face', 'keyfall.judge']) disk.delete(key);
  const {k, element} = client(false, false, {benchmark: true});
  const F = () => k.life.state().face, sets = k.life.faces();
  const inSet = (list, text) => list.some(entry => entry[0] === text);
  k.reset(5);
  // 1. on by default; before the first key, nothing has gathered
  assert.equal(F().on, true);
  k.advance(.3);
  assert.equal(F().count, 0, 'no face before the first key');
  assert.equal(F().shown, false, 'not shown before the first key');
  // 2. a warm sentence gathers a react: face, passes gather -> hold -> scatter, ends within ~3.5s, and leaves no permanent face
  k.feed('i am so happy and i love this joy. ');
  k.advance(.1);
  let f0 = F();
  assert.equal(f0.shown, true, 'a warm sentence gathers a face');
  assert.equal(f0.phase, 'gather', 'starts in gather: ' + f0.phase);
  assert.match(f0.key, /^react:/, 'answers with a react: face: ' + f0.key);
  const felt = f0.key.slice(6), fi = ['', '喜', '愛', '靜', '望', '念', '哀', '怒', '懼', '失', '驚'].indexOf(felt);
  assert(fi > 0 && inSet(sets.react[fi], f0.text), 'face in matching FACE_REACT set: ' + f0.key + ' ' + f0.text);
  assert(f0.motes >= 100 && f0.motes <= 130, 'phone motes in 100-130: ' + f0.motes);
  assert.match(element('faceLabel').textContent, /^花靈：/);
  // desktop viewport samples 170-210 motes
  const desk = client(false, false, {benchmark: true, width: 1280, height: 760});
  desk.k.reset(5);
  desk.k.advance(.2);
  desk.k.feed('i am so happy and i love this joy. ');
  desk.k.advance(.1);
  const df = desk.k.life.state().face;
  assert(df.motes >= 170 && df.motes <= 210, 'desktop motes in 170-210: ' + df.motes);
  const phases = [f0.phase];
  let finishedAt = -1;
  for (let i = 1; i <= 40; i++) {
    k.advance(.1);
    const cur = F();
    if (cur.phase && phases.at(-1) !== cur.phase) phases.push(cur.phase);
    if (!cur.shown && cur.phase === '' && finishedAt < 0) finishedAt = i * .1;
  }
  assert.deepEqual(phases, ['gather', 'hold', 'scatter'], 'passes gather -> hold -> scatter: ' + phases.join(' -> '));
  assert(finishedAt > 0 && finishedAt <= 3.6, 'ends within ~3.5s: ' + finishedAt);
  assert.equal(F().shown, false, 'not shown after scattering');
  assert.equal(F().phase, '', 'phase cleared after scattering');
  k.advance(2);
  assert.equal(F().shown, false, 'no permanent face remains');
  // 3. cooldown: another emotional sentence within 3s of a face starting does not trigger a new one
  k.reset(5);
  k.feed('i am so happy and i love this joy. ');
  k.advance(.2);
  const c1 = F().count;
  assert.equal(c1, 1);
  k.advance(2.0);
  k.feed('i am so happy and i love this joy. ');
  k.advance(.3);
  assert.equal(F().count, c1, 'cooldown blocks a second sentence face within 9s');
  // 4. season change gathers a biome: face regardless of cooldown
  k.feed('calm quiet water peace still gentle tea. ');
  k.advance(.2);
  let seasonFace = F();
  for (let i = 0; i < 25 && !seasonFace.key.startsWith('biome:'); i++) { k.advance(.1); seasonFace = F(); }
  assert.match(seasonFace.key, /^biome:/, 'season change gathers a biome: face even during cooldown: ' + seasonFace.key);
  assert(seasonFace.count > c1, 'count increased on season change');
  const season = seasonFace.key.slice(6);
  assert(inSet(sets.biomes[season], seasonFace.text), 'face in biome set ' + season + ': ' + seasonFace.text);
  // 5. left alone until asleep: key === 'asleep' and hold lasts at least 2.5s
  k.advance(4);
  let asleepHold = 0, asleepSeen = false;
  for (let i = 0; i < 700; i++) {
    k.advance(.1);
    const cur = F();
    if (cur.key === 'asleep' && cur.shown) {
      asleepSeen = true;
      if (cur.phase === 'hold') asleepHold += .1;
    }
    if (asleepSeen && cur.phase === 'scatter') break;
  }
  assert.equal(k.life.state().asleep, true, 'bouquet fell asleep');
  assert(asleepSeen, 'asleep triggered a face');
  assert.equal(F().key, 'asleep');
  assert(inSet(sets.states.asleep, F().text), 'asleep face in FACE_STATES.asleep: ' + F().text);
  assert(asleepHold >= 2.5, 'asleep hold lasts at least 2.5s: ' + asleepHold.toFixed(2));
  // 6. waiting for the model (hold) does not trigger a new face
  k.judge.oracle(() => new Promise(() => {}));
  k.judge.mode('llm');
  k.reset(5);
  k.feed('a');
  k.advance(.2);
  const beforeHold = F().count;
  k.feed('比心還醜惡的，是你的花心。');
  k.advance(1.0);
  assert(k.life.state().hold > .5, 'bouquet is waiting for model');
  assert.equal(F().count, beforeHold, 'hold does not trigger a face');
  assert.equal(F().shown, false, 'no face shown while waiting for model');
  k.judge.mode('lexicon');
  k.judge.oracle(null);
  // 7. mashing into weeds uses chaff material
  k.reset(5);
  k.feed('a');
  k.advance(.2);
  for (let i = 0; i < 3; i++) { k.feed('asdf jkl; qwer uiop zxcv bnm '); k.advance(.4); }
  k.advance(.5);
  assert.equal(k.life.state().biome, 'weeds');
  assert.equal(F().material, 'chaff', 'weeds face uses chaff material: ' + F().material);
  assert.equal(F().key, 'biome:weeds');
  assert(inSet(sets.biomes.weeds, F().text), F().text);
  // 8. deterministic: same writing twice yields identical text, key, x, y, count (and fallback fake canvas does not throw)
  const run = (bench) => {
    const c = client(false, false, bench ? {benchmark: true} : {});
    c.k.reset(9);
    c.k.feed('i am so happy and i love this joy. ');
    c.k.advance(1.2);
    const face = c.k.life.state().face;
    return [face.text, face.key, face.x, face.y, face.count];
  };
  assert.deepEqual(run(true), run(true), 'the same writing gives the same face every time');
  const fallback = run(false);
  assert.equal(fallback[4], 1, 'fallback without canvas ink still triggers without throwing');
  // 9. switch off: no trigger, shown === false, keyfall.face === '0', persists across reload
  k.reset(5);
  k.life.set('face', false);
  k.feed('i am so happy and i love this joy. ');
  k.advance(.5);
  assert.equal(F().on, false);
  assert.equal(F().shown, false);
  assert.equal(F().count, 0, 'no trigger while switched off');
  assert.equal(disk.get('keyfall.face'), '0');
  const again = client(false, false, {benchmark: true});
  assert.equal(again.k.life.state().face.on, false, 'still off after reload');
  k.life.set('face', true);
  assert.equal(disk.get('keyfall.face'), '1');
  for (const key of ['keyfall.face', 'keyfall.memory']) assert(!/happy|grief|asdf/.test(String(disk.get(key))), 'no written text in ' + key);
  // 10. reduced motion: shown === false, but #faceLabel still updates
  const still = client(false, false, {benchmark: true, reduced: true});
  still.k.reset(5);
  still.k.feed('i am so happy and i love this joy. ');
  still.k.advance(.5);
  assert.equal(still.k.life.state().face.shown, false, 'reduced motion does not draw any apparition');
  assert.match(still.element('faceLabel').textContent, /^花靈：/, '#faceLabel still updates in reduced motion');
  // 11. room mode: count === 0
  disk.delete('keyfall.face');
  const seat = client();
  await seat.k.join(0, '阿明');
  seat.k.feed('i am so happy and i love this joy. ');
  seat.k.advance(1.2);
  assert.equal(seat.k.life.state().face.count, 0, 'room mode never triggers a face');
  assert.equal(seat.k.life.state().face.shown, false, 'room mode never shows a face');
  console.log('Passed the face: weather-mote gather/hold/scatter, cooldown, season change, slow asleep hold, no hold trigger, weeds chaff, deterministic output, switch, reduced motion label and no face in a room.');
}
// 意象語法 (v2.4): seven imagery burst motions, sparse ambient imagery weather, seven throttled voices.
async function testImagery() {
  const beforeKeys = new Set(disk.keys());
  const desk = client(false, false, { width: 1280, height: 760 });
  const phone = client(false, false, { width: 375, height: 812 });
  const dk = desk.k, pk = phone.k;
  const mean = arr => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const outsideBox = (x, y, box) => x < box.l || x > box.r || y < box.t || y > box.b;
  const boxDepth = (x, y, box) => Math.min(x - box.l, box.r - x, y - box.t, box.b - y);

  // 1. Before typing, bursts is empty.
  dk.reset(5);
  assert.equal(dk.imagery.state().bursts.length, 0, 'no bursts before typing');
  assert.equal(dk.imagery.state().voiced, 0);
  assert.equal(dk.imagery.state().played, 0);

  // 2. Seven test words each spawn the matching category, inside canvas, with desktop 9-12 & mobile 6-8 motes.
  const cases = [
    ['雨', 1, '水'],
    ['火', 2, '光與火'],
    ['森林', 3, '草木與土'],
    ['風', 4, '風與天空'],
    ['心跳', 5, '身體與人'],
    ['記憶', 6, '時間與記憶'],
    ['失去', 7, '失去']
  ];
  for (const [word, cat, name] of cases) {
    dk.reset(5);
    dk.feed(word + ' ');
    dk.advance(.1);
    const dst = dk.imagery.state(), dm = dk.imagery.motes(), dbox = dk.imagery.box();
    assert.equal(dst.bursts.length, 1, word + ' spawns one desktop burst');
    assert.equal(dst.bursts[0].c, cat, word + ' -> cat ' + cat);
    assert.equal(dst.bursts[0].name, name, word + ' -> name ' + name);
    assert(outsideBox(dst.bursts[0].x, dst.bursts[0].y, dbox), word + ' desktop origin outside bouquet box');
    assert(dst.bursts[0].x >= 24 && dst.bursts[0].x <= 1280 - 24, word + ' desktop x >= 24px from edge: ' + dst.bursts[0].x);
    assert(dst.bursts[0].y >= 24 && dst.bursts[0].y <= 760 - 24, word + ' desktop y >= 24px from edge: ' + dst.bursts[0].y);
    assert(dm.length >= 9 && dm.length <= 12, word + ' desktop motes 9-12: ' + dm.length);
    assert.equal(dst.voiced, 1, word + ' voiced once');
    assert.equal(dst.lastVoice.c, cat);

    pk.reset(5);
    pk.feed(word + ' ');
    pk.advance(.1);
    const pst = pk.imagery.state(), pm = pk.imagery.motes(), pbox = pk.imagery.box();
    assert.equal(pst.bursts.length, 1, word + ' spawns one mobile burst');
    assert.equal(pst.bursts[0].c, cat);
    assert(outsideBox(pst.bursts[0].x, pst.bursts[0].y, pbox), word + ' mobile origin outside bouquet box');
    assert(pst.bursts[0].x >= 24 && pst.bursts[0].x <= 375 - 24, word + ' mobile x >= 24px from edge: ' + pst.bursts[0].x);
    assert(pst.bursts[0].y >= 24 && pst.bursts[0].y <= 812 - 24, word + ' mobile y >= 24px from edge: ' + pst.bursts[0].y);
    assert(pm.length >= 6 && pm.length <= 8, word + ' mobile motes 6-8: ' + pm.length);

    // Check hard caps (alpha <= 0.78, max distance <= 80px or 110px for wind, box intrusion <= 12px) mid-flight on desktop and mobile.
    dk.advance(.9);
    const b0 = dk.imagery.state().bursts[0];
    const mid = dk.imagery.motes(), midBox = dk.imagery.box();
    const maxDist = cat === 4 ? 110 : 80;
    for (const m of mid) {
      assert(m.alpha >= 0 && m.alpha <= .7801, word + ' desktop alpha <= 0.78: ' + m.alpha);
      assert(Math.hypot(m.x - b0.x, m.y - b0.y) <= maxDist + .5, word + ' desktop dist <= ' + maxDist);
      if (m.visible) assert(boxDepth(m.x, m.y, midBox) <= 12.01, word + ' desktop mote box depth <= 12: ' + boxDepth(m.x, m.y, midBox));
    }

    pk.advance(.9);
    const pb0 = pk.imagery.state().bursts[0];
    const pmid = pk.imagery.motes(), pmidBox = pk.imagery.box();
    for (const m of pmid) {
      assert(m.alpha >= 0 && m.alpha <= .7801, word + ' mobile alpha <= 0.78: ' + m.alpha);
      assert(Math.hypot(m.x - pb0.x, m.y - pb0.y) <= maxDist + .5, word + ' mobile dist <= ' + maxDist);
      if (m.visible) assert(boxDepth(m.x, m.y, pmidBox) <= 12.01, word + ' mobile mote box depth <= 12: ' + boxDepth(m.x, m.y, pmidBox));
    }
  }

  // 3. Motion verification across 0.8s advance.
  // Water: average y increases (downward).
  dk.reset(5);
  dk.feed('雨 ');
  const w0 = dk.imagery.motes();
  dk.advance(.8);
  const w1 = dk.imagery.motes();
  assert(mean(w1.map(m => m.y)) > mean(w0.map(m => m.y)) + 15, 'water falls downward');

  // Fire/Light: average y decreases (upward).
  dk.reset(5);
  dk.feed('火 ');
  const f0 = dk.imagery.motes();
  dk.advance(.8);
  const f1 = dk.imagery.motes();
  assert(mean(f1.map(m => m.y)) < mean(f0.map(m => m.y)) - 8, 'fire rises upward');

  // Wind: average |dx| >= 3 * average |dy|.
  dk.reset(5);
  dk.feed('風 ');
  const g0 = dk.imagery.motes();
  dk.advance(.8);
  const g1 = dk.imagery.motes();
  const avgDx = mean(g1.map((m, i) => Math.abs(m.x - g0[i].x)));
  const avgDy = mean(g1.map((m, i) => Math.abs(m.y - g0[i].y)));
  assert(avgDx > 10 && avgDx >= 3 * avgDy, 'wind horizontal >= 3x vertical: dx=' + avgDx.toFixed(2) + ' dy=' + avgDy.toFixed(2));

  // Time: visible mote count grows over time (0.3s < 1.0s).
  dk.reset(5);
  dk.feed('記憶 ');
  dk.advance(.3);
  const vis03 = dk.imagery.motes().filter(m => m.visible).length;
  const st03 = dk.imagery.state().bursts[0].motes;
  dk.advance(.7);
  const vis10 = dk.imagery.motes().filter(m => m.visible).length;
  const st10 = dk.imagery.state().bursts[0].motes;
  assert(vis03 > 0 && vis03 < vis10, 'time releases motes one by one: ' + vis03 + ' -> ' + vis10);
  assert.equal(st03, vis03);
  assert.equal(st10, vis10);

  // Loss: at 1.7s at least half of motes have visible === false, while the burst is still alive.
  dk.reset(5);
  dk.feed('失去 ');
  dk.advance(1.7);
  const lst = dk.imagery.state(), lm = dk.imagery.motes();
  assert.equal(lst.bursts.length, 1, 'loss burst still alive at 1.7s');
  assert(lm.filter(m => !m.visible).length >= lm.length / 2, 'at least half of loss motes vanished by 1.7s');

  // 4. Lifespan: after 3.5s, bursts is empty for every category (including longest Time = 3.2s).
  for (const [word] of cases) {
    dk.reset(5);
    dk.feed(word + ' ');
    dk.advance(3.5);
    assert.equal(dk.imagery.state().bursts.length, 0, word + ' expires within 3.5s');
  }

  // 5. Caps: rapidly feeding 8 words keeps bursts <= 4, desktop motes <= 48, mobile motes <= 28.
  dk.reset(5);
  dk.feed('雨 火 森林 風 心跳 記憶 失去 ');
  dk.advance(.65);
  dk.feed('海 ');
  assert(dk.imagery.state().bursts.length <= 4, 'desktop bursts <= 4');
  assert(dk.imagery.motes().length <= 48, 'desktop motes <= 48: ' + dk.imagery.motes().length);
  const capBoxD = dk.imagery.box();
  for (const m of dk.imagery.motes()) {
    if (m.visible) assert(boxDepth(m.x, m.y, capBoxD) <= 12.01, 'desktop cap mote depth <= 12');
  }

  pk.reset(5);
  pk.feed('雨 火 森林 風 心跳 記憶 失去 ');
  pk.advance(.65);
  pk.feed('海 ');
  assert(pk.imagery.state().bursts.length <= 4, 'mobile bursts <= 4');
  assert(pk.imagery.motes().length <= 28, 'mobile motes <= 28: ' + pk.imagery.motes().length);
  const capBoxP = pk.imagery.box();
  for (const b of pk.imagery.state().bursts) {
    assert(b.x >= 24 && b.x <= 375 - 24 && b.y >= 24 && b.y <= 812 - 24, 'mobile multi-burst origin >= 24px from edge');
  }
  for (const m of pk.imagery.motes()) {
    if (m.visible) assert(boxDepth(m.x, m.y, capBoxP) <= 12.01, 'mobile cap mote depth <= 12');
  }

  // 6. Per-category throttle: 600ms for bursts, 900ms for voice.
  dk.reset(5);
  dk.feed('雨 ');
  dk.advance(.3);
  dk.feed('下雨 ');
  const throttled = dk.imagery.state();
  assert.equal(throttled.bursts.filter(b => b.c === 1).length, 1, 'only one water burst within 600ms');
  assert.equal(throttled.voiced, 1, 'voiced throttled within 900ms');
  dk.advance(.7);
  dk.feed('海 ');
  assert.equal(dk.imagery.state().voiced, 2, 'voiced increments again after 900ms');

  // 7. Word without imagery (開心, c = 0): no burst, voiced unchanged.
  dk.reset(5);
  assert.equal(dk.sem('開心').c, 0);
  dk.feed('開心 ');
  dk.advance(.1);
  assert.equal(dk.imagery.state().bursts.length, 0, 'c=0 word spawns no burst');
  assert.equal(dk.imagery.state().voiced, 0, 'c=0 word does not increment voiced');

  // 8. Reduced motion: no burst, but voiced still increments.
  const still = client(false, false, { width: 1280, height: 760, reduced: true });
  still.k.reset(5);
  still.k.feed('雨 ');
  still.k.advance(.1);
  assert.equal(still.k.imagery.state().bursts.length, 0, 'reduced motion spawns no burst');
  assert.equal(still.k.imagery.motes().length, 0);
  assert.equal(still.k.imagery.state().voiced, 1, 'reduced motion still voices imagery');

  // 9. Determinism: same seed, same input, same advance -> identical motes().
  const runOnce = () => {
    const c = client(false, false, { width: 1280, height: 760 });
    c.k.reset(11);
    c.k.feed('雨 火 森林 ');
    c.k.advance(.75);
    return c.k.imagery.motes();
  };
  const detA = runOnce(), detB = runOnce();
  assert(detA.length > 0);
  assert.equal(JSON.stringify(detA), JSON.stringify(detB), 'deterministic imagery motes');

  // 10. Petals unaffected: same seed & phrase produces exact pre-v2.4 baseline landX & landZ.
  const baselinePetals = [
    { word: '風', rank: 2, x: 0.560668, z: 0.354786 },
    { word: '森林', rank: 2, x: 0.731459, z: 0.241761 },
    { word: '風', rank: 4, x: 0.521295, z: 0.820365 },
    { word: '雨', rank: 4, x: 0.171135, z: 0.680091 },
    { word: '雨', rank: 0, x: 0.869809, z: -0.484219 },
    { word: '雨', rank: 5, x: 0.051698, z: 0.965663 },
    { word: '雨', rank: 2, x: 0.850026, z: 0.071032 },
    { word: '火', rank: 1, x: 0.665223, z: -0.068043 },
    { word: '火', rank: 3, x: 0.865237, z: 0.471484 },
    { word: '森林', rank: 5, x: 0.239829, z: 0.702293 },
    { word: '風', rank: 3, x: 0.561455, z: 0.734635 },
    { word: '風', rank: 0, x: 0.627280, z: -0.148767 }
  ];
  const baseCheck = client(false, false);
  baseCheck.k.reset(7);
  baseCheck.k.feed('雨火森林風 ');
  baseCheck.k.advance(14);
  const actualPetals = Array.from(baseCheck.k.state().rested, r => ({
    word: r.word, rank: r.rank, x: +r.x.toFixed(6), z: +r.z.toFixed(6)
  }));
  assert.deepEqual(actualPetals, baselinePetals, 'word-petal landing coordinates unchanged by v2.4');

  // 11. Ambient imagery weather: water-heavy prose draws ambient cat=1; weeds draws 0.
  dk.reset(5);
  dk.feed('雨 海 眼淚 下雨 雨 海 眼淚 下雨 ');
  dk.advance(1.0);
  assert.equal(dk.state().ecology.cat, 1, 'water-heavy text sets eco.cat === 1');
  const amb = dk.imagery.state().ambient;
  assert.equal(amb.c, 1, 'ambient.c === 1');
  assert(amb.count > 0 && amb.count <= 6, 'desktop ambient count in 1..6: ' + amb.count);
  pk.reset(5);
  pk.feed('雨 海 眼淚 下雨 雨 海 眼淚 下雨 ');
  let mobAmbMax = 0, mobAmbCat = 0;
  for (let i = 0; i < 8; i++) {
    pk.advance(.3);
    const pa = pk.imagery.state().ambient;
    assert(pa.count >= 0 && pa.count <= 3, 'mobile ambient count in 0..3: ' + pa.count);
    if (pa.count > mobAmbMax) { mobAmbMax = pa.count; mobAmbCat = pa.c; }
  }
  assert.equal(mobAmbCat, 1, 'mobile ambient.c === 1');
  assert(mobAmbMax > 0, 'mobile ambient draws at least once outside box');
  // Weeds biome suppresses ambient imagery weather.
  dk.reset(5);
  for (let i = 0; i < 4; i++) { dk.feed('asdf jkl; qwer uiop zxcv bnm '); dk.advance(.3); }
  dk.advance(.4);
  assert.equal(dk.state().ecology.biome, 'weeds');
  assert.equal(dk.imagery.state().ambient.count, 0, 'weeds suppresses ambient imagery weather');

  // Also verify room mode generates local imagery bursts & voice on both seats.
  disk.delete(roomKey);
  const seat = client(true, true, { width: 1280, height: 760 });
  const peer = client(true, true, { width: 1280, height: 760 });
  assert(await seat.k.join(0, '意象'));
  assert(await peer.k.join(1, '同桌'));
  await type(seat, '雨 ');
  await advance([seat, peer], 1300);
  assert(seat.k.imagery.state().bursts.some(b => b.c === 1), 'room mode spawns local imagery burst');
  assert(seat.k.imagery.state().voiced >= 1, 'room mode voices imagery');
  assert(peer.k.imagery.state().bursts.some(b => b.c === 1), 'peer sees local imagery burst too');
  await peer.k.leave();
  await seat.k.leave();

  // 12. Math.random count in src/keyfall-bouquet.html is 12, and no new localStorage keys were added.
  const srcHtml = fs.readFileSync(__dirname + '/../src/keyfall-bouquet.html', 'utf8');
  const randLines = srcHtml.split('\n').filter(line => line.includes('Math.random')).length;
  assert.equal(randLines, 12, 'grep -c Math.random count stays 12: ' + randLines);
  const allowedNew = new Set(['keyfall.shape.v1', 'keyfall.memory', 'keyfall.name', roomKey]);
  for (const key of disk.keys()) {
    if (!beforeKeys.has(key)) assert(allowedNew.has(key), 'no new localStorage key: ' + key);
  }

  console.log('Passed imagery grammar: seven bursts and motions, lifespans, caps, per-category throttles, reduced motion, determinism, unchanged petal landings, ambient weather, room mode, and zero new storage or Math.random.');
}
// 空間聲景 (v2.5): spatialization, biome beds & reverb, nine new triggers (C1-C9), density cap & determinism.
async function testSoundscape() {
  const beforeKeys = new Set(disk.keys());
  const c = client(false, false, { width: 1280, height: 760 });
  const k = c.k;
  const S = () => k.soundscape.state();
  const L = (n = 200) => k.soundscape.log(n);

  // Verify initial state & schema after reset
  k.reset(5);
  const init = S();
  assert.equal(init.bed.biome, 'seed');
  assert.equal(init.bed.level, 0);
  assert.equal(init.played, 0);
  assert.deepEqual(Object.keys(init.counts).sort(), [
    'ambient', 'box', 'creak', 'echo', 'faceGather', 'faceHold', 'faceScatter',
    'hold', 'hush', 'link', 'petal', 'season', 'sleep', 'snap', 'startle', 'thorn', 'turn', 'wake'
  ]);

  // 1. 轉動音盒 (C1): grow flowers, stop typing, advance 20s -> counts.box >= 3, intervals >= 0.9s, pan has + and -;
  //    idle < 3s (just typed a key) -> does not ring; reduced motion -> counts.box === 0.
  k.reset(5);
  k.feed('happy joy warm bright spring bloom smile sunshine ');
  k.advance(2.5);
  assert.equal(S().counts.box, 0, 'music box silent before 3s idle');
  k.advance(20);
  const boxEvents = L(200).filter(e => e.kind === 'box');
  assert(S().counts.box >= 3 && boxEvents.length >= 3, 'counts.box >= 3 over 20s idle: ' + S().counts.box);
  for (let i = 1; i < boxEvents.length; i++) {
    assert(boxEvents[i].t - boxEvents[i - 1].t >= 899, 'adjacent box interval >= 0.9s: ' + (boxEvents[i].t - boxEvents[i - 1].t));
  }
  assert(boxEvents.some(e => e.pan < 0) && boxEvents.some(e => e.pan > 0), 'box pan has both negative and positive: ' + boxEvents.map(e => e.pan));
  // Typing a key resets idle < 3s so box pauses
  const boxBeforeKey = S().counts.box;
  k.feed('a');
  k.advance(2.5);
  assert.equal(S().counts.box, boxBeforeKey, 'box does not ring within 3s of typing a key');
  // Reduced motion: counts.box === 0
  const still = client(false, false, { width: 1280, height: 760, reduced: true });
  still.k.reset(5);
  still.k.feed('happy joy warm bright spring bloom ');
  still.k.advance(20);
  assert.equal(still.k.soundscape.state().counts.box, 0, 'reduced motion: counts.box === 0');

  // 2. 花瓣落桌 (C2): one meaningful word -> counts.petal in 1..6, intervals >= 150ms, depth in 0..1,
  //    and depth > .5 has lower cutoff than depth < .5.
  k.reset(7);
  k.feed('love ');
  k.advance(14);
  const singlePetals = L(200).filter(e => e.kind === 'petal');
  assert(S().counts.petal >= 1 && S().counts.petal <= 6, 'single word counts.petal in 1..6: ' + S().counts.petal);
  for (let i = 1; i < singlePetals.length; i++) {
    assert(singlePetals[i].t - singlePetals[i - 1].t >= 149, 'adjacent petal interval >= 150ms');
  }
  for (const e of singlePetals) assert(e.depth >= 0 && e.depth <= 1, 'petal depth in 0..1: ' + e.depth);
  // Check front vs back cutoff across petals (add more words if single word happened to fall all on one side)
  k.reset(7);
  k.feed('love ');
  k.advance(2);
  k.feed('rain ');
  k.advance(2);
  k.feed('wind ');
  k.advance(14);
  const allPetals = L(200).filter(e => e.kind === 'petal');
  const frontP = allPetals.filter(e => e.depth < .5);
  const backP = allPetals.filter(e => e.depth > .5);
  assert(frontP.length > 0 && backP.length > 0, 'both front (depth<.5) and back (depth>.5) petals observed');
  const maxBackCut = Math.max(...backP.map(e => e.cutoff));
  const minFrontCut = Math.min(...frontP.map(e => e.cutoff));
  assert(maxBackCut < minFrontCut, 'depth>.5 cutoff (' + maxBackCut + ') < depth<.5 cutoff (' + minFrontCut + ')');

  // 3. 關鍵字越來越重 (C3 & C4): repeat same keyword 8 times -> 6 creaks (2nd-7th) with decreasing pitch, 8th -> 1 snap.
  k.reset(42);
  k.feed('book ');
  k.advance(.45);
  for (let repeat = 1; repeat <= 8; repeat++) {
    k.feed('book ');
    k.advance(.5);
  }
  const creaks = L(200).filter(e => e.kind === 'creak');
  const snaps = L(200).filter(e => e.kind === 'snap');
  assert.equal(S().counts.creak, 6, '6 creaks on repeats 2..7: ' + S().counts.creak);
  assert.equal(creaks.length, 6);
  for (let i = 1; i < creaks.length; i++) {
    assert(creaks[i].pitch < creaks[i - 1].pitch, 'creak pitch decreases: ' + creaks.map(e => e.pitch));
  }
  assert.equal(S().counts.snap, 1, '1 snap on 8th repeat: ' + S().counts.snap);
  assert.equal(snaps.length, 1);

  // 4. 換季 (C5): first transition from seed does NOT count; changing biome -> counts.season === 1,
  //    bed.biome & bed.reverb update; another change within 8s does not increment.
  k.reset(5);
  k.feed('happy joy love warm spring bright ');
  k.advance(.3);
  const firstBiome = S().bed.biome;
  assert(firstBiome !== 'seed', 'entered first biome from seed: ' + firstBiome);
  assert.equal(S().counts.season, 0, 'first biome from seed does not trigger season sound');
  k.feed('雨 下雨 眼淚 哭 悲傷 哀傷 雨 細雨 ');
  k.advance(.3);
  assert.equal(S().bed.biome, 'rain', 'switched to rain biome: ' + S().bed.biome);
  assert.equal(S().bed.reverb, 1.4, 'rain reverb is 1.4s');
  assert.equal(S().counts.season, 1, 'season change increments counts.season to 1');
  // Change again within 8s (e.g. to weeds) -> bed updates, counts.season stays 1
  for (let i = 0; i < 4; i++) { k.feed('asdf jkl; qwer uiop zxcv bnm '); k.advance(.2); }
  k.advance(.3);
  assert.equal(S().bed.biome, 'weeds');
  assert.equal(S().bed.reverb, 1.2);
  assert.equal(S().counts.season, 1, 'second season change within 8s is throttled');

  // 5. 臉的聚散 (C6): trigger weather face -> faceGather, faceHold, faceScatter in order; pan sign matches face.x side.
  k.reset(5);
  k.feed('i am so happy and i love this joy. ');
  k.advance(.1);
  const faceX = k.life.state().face.x;
  assert(k.life.state().face.shown, 'face triggered');
  k.advance(4.2);
  const faceKinds = L(200).filter(e => e.kind === 'faceGather' || e.kind === 'faceHold' || e.kind === 'faceScatter');
  assert.deepEqual(Array.from(faceKinds, e => e.kind), ['faceGather', 'faceHold', 'faceScatter'], 'face sequence: ' + faceKinds.map(e => e.kind));
  const expectedSign = faceX < 640 ? -1 : faceX > 640 ? 1 : 0;
  for (const e of faceKinds) {
    assert.equal(Math.sign(e.pan), expectedSign, 'face pan sign matches face.x (' + faceX + '): pan=' + e.pan);
  }

  // 6. 嚇一跳、屏息、睡著、醒來 (C7)
  k.reset(5);
  k.feed('i am so happy. ');
  k.advance(.2);
  k.feed('then i cry in grief. ');
  k.advance(.1);
  assert(S().counts.startle >= 1, 'startle counted');
  assert(S().bed.gainScale <= .35, 'within 0.2s of startle bed.gainScale <= .35: ' + S().bed.gainScale);
  k.advance(1.0);
  assert(S().bed.gainScale >= .9, '1s after startle bed.gainScale >= .9: ' + S().bed.gainScale);
  // Hold (waiting for LLM oracle)
  k.judge.oracle(() => new Promise(() => {}));
  k.judge.mode('llm');
  k.reset(5);
  k.feed('比心還醜惡的，是你的花心。');
  k.advance(.6);
  assert(k.life.state().hold > .3, 'bouquet holding breath for model');
  assert(S().bed.cutoff <= 1200, 'hold bed.cutoff <= 1200: ' + S().bed.cutoff);
  assert(S().counts.hold >= 1, 'counts.hold >= 1');
  k.judge.mode('lexicon');
  k.judge.oracle(null);
  // Sleep & Wake
  k.reset(5);
  k.feed('i am so happy and i love this joy. ');
  k.advance(25);
  k.advance(25);
  k.advance(10);
  assert.equal(k.life.state().asleep, true, 'bouquet fell asleep');
  assert(S().bed.cutoff <= 900, 'sleep bed.cutoff <= 900: ' + S().bed.cutoff);
  assert.equal(S().counts.sleep, 1, 'counts.sleep === 1');
  k.feed('x');
  k.advance(.1);
  assert.equal(k.life.state().asleep, false, 'key woke bouquet');
  assert.equal(S().counts.wake, 1, 'counts.wake === 1');
  k.advance(1.5);
  assert(S().bed.cutoff >= 8000, '1.5s after wake bed.cutoff >= 8000: ' + S().bed.cutoff);

  // 7. 長刺 (C8): raise bramble one level -> counts.thorn increments by 1.
  k.reset(5);
  const thornBefore = S().counts.thorn;
  k.feed('hate ');
  k.advance(.1);
  assert(k.state().bramble.value > 0, 'bramble rose');
  assert.equal(S().counts.thorn, thornBefore + 1, 'counts.thorn incremented by 1');

  // 8. 共感連線 (C9): room resonance -> counts.link + 1, log has two distinct starting pans.
  disk.delete(roomKey);
  const a = client(true, true, { width: 1280, height: 760 });
  const b = client(true, true, { width: 1280, height: 760 });
  assert(await a.k.join(0, '阿明'));
  assert(await b.k.join(1, '小芸'));
  await type(a, 'not happy ');
  await type(b, '難過 ');
  await advance([a, b], 1300);
  assert.equal(a.k.soundscape.state().counts.link, 1, 'room resonance counts.link === 1');
  const linkEntry = a.k.soundscape.log(50).find(e => e.kind === 'link');
  assert(linkEntry && Array.isArray(linkEntry.pans) && linkEntry.pans.length === 2, 'link entry records two starting pans');
  assert(linkEntry.pans[0] !== linkEntry.pans[1], 'two starting pans differ: ' + JSON.stringify(linkEntry.pans));
  await b.k.leave();
  await a.k.leave();

  // 9. 底聲 (B): seed has bed.level === 0; rain-heavy text -> bed.biome === 'rain', bed.level > 0, advance 5s -> counts.ambient >= 3.
  k.reset(5);
  assert.equal(S().bed.biome, 'seed');
  assert.equal(S().bed.level, 0, 'seed has bed.level === 0');
  k.feed('雨 下雨 眼淚 哭 悲傷 哀傷 雨 細雨 ');
  k.advance(.2);
  assert.equal(S().bed.biome, 'rain', 'rain biome active: ' + S().bed.biome);
  assert(S().bed.level > 0, 'rain bed.level > 0: ' + S().bed.level);
  const ambBefore = S().counts.ambient;
  k.advance(5);
  assert(S().counts.ambient - ambBefore >= 3, 'rain advance 5s produces counts.ambient >= 3: ' + (S().counts.ambient - ambBefore));

  // 10. 密度 (Section 4): any 1s window has <= 4 new sound intents; fast typing (tempo >= 8) has no box or ambient.
  k.reset(5);
  k.feed('雨 下雨 眼淚 哭 悲傷 哀傷 雨 細雨 恨 痛苦 悲痛 ');
  for (let i = 0; i < 6; i++) {
    k.feed('恨 ');
    k.advance(.45);
  }
  k.advance(10);
  const fullLog = L(200);
  for (let i = 0; i < fullLog.length; i++) {
    let inWin = 0;
    for (let j = i; j < fullLog.length && fullLog[j].t - fullLog[i].t <= 1000; j++) inWin++;
    assert(inWin <= 4, 'at most 4 intents in any 1s window, saw ' + inWin + ' at t=' + fullLog[i].t);
  }
  // Fast typing (tempo >= 8): zero box and zero ambient while rushing
  k.reset(5);
  k.feed('雨 下雨 眼淚 哭 悲傷 哀傷 雨 細雨 ');
  k.advance(.2);
  assert.equal(S().bed.biome, 'rain');
  const rushChars = 'abcdefghijklmnopqrstuvwxyz'.repeat(2);
  for (let i = 0; i < 16; i++) { k.feed(rushChars[i]); k.advance(.08); }
  assert(k.state().rhythm.tempo >= 8, 'tempo reached >= 8: ' + k.state().rhythm.tempo);
  const boxAtRush = S().counts.box, ambAtRush = S().counts.ambient;
  for (let i = 16; i < 40; i++) { k.feed(rushChars[i]); k.advance(.08); }
  assert.equal(S().counts.box, boxAtRush, 'no box during fast typing (tempo >= 8)');
  assert.equal(S().counts.ambient, ambAtRush, 'no ambient during fast typing (tempo >= 8)');

  // 11. 確定性: same seed, same input, same advance -> identical log().
  const runDet = () => {
    const x = client(false, false, { width: 1280, height: 760 });
    x.k.reset(11);
    x.k.feed('雨 下雨 眼淚 哭 悲傷 哀傷 雨 細雨. ');
    x.k.advance(12);
    return x.k.soundscape.log(200);
  };
  const logA = runDet(), logB = runDet();
  assert(logA.length > 0, 'determinism run produced intents');
  assert.equal(JSON.stringify(logA), JSON.stringify(logB), 'identical seed/input/advance produces identical log()');

  // Verify reset clears counts, log, and bed
  k.reset(5);
  assert.equal(S().bed.biome, 'seed');
  assert.equal(S().bed.level, 0);
  assert.equal(L(20).length, 0);
  assert.equal(Object.values(S().counts).reduce((a, b) => a + b, 0), 0);

  // 12. Math.random count stays 12 & no new localStorage keys
  const srcHtml = fs.readFileSync(__dirname + '/../src/keyfall-bouquet.html', 'utf8');
  const randLines = srcHtml.split('\n').filter(line => line.includes('Math.random')).length;
  assert.equal(randLines, 12, 'grep -c Math.random count stays 12: ' + randLines);
  const allowedNew = new Set(['keyfall.shape.v1', 'keyfall.memory', 'keyfall.name', 'keyfall.judge', roomKey]);
  for (const key of disk.keys()) {
    if (!beforeKeys.has(key)) assert(allowedNew.has(key), 'no new localStorage key: ' + key);
  }
  disk.delete('keyfall.judge');

  console.log('Passed soundscape: music box, petal touchdown depth/cutoff, keyword creak & snap, season crossfade & throttle, face gather/hold/scatter, startle/hold/sleep/wake, thorn, room resonance link, biome bed & ambient, 4/s density cap & fast-typing pause, determinism, and zero new storage or Math.random.');
}
function rainBeforeTurn(width, height, dpr) {
  const x = client(false, false, {width,height,dpr,benchmark:true,inspect:true,deny:true});
  x.k.reset(7); x.k.extreme.enable(false);
  x.k.feed('雨水和淚水，好悲傷好孤單。'); x.k.advance(.7);
  x.k.feed('河水冷雨，好難過好寂寞。'); x.k.advance(.7);
  assert.equal(x.k.state().ecology.biome, 'rain');
  assert.equal(x.k.drama.state().kind, '');
  return x;
}

const moteTurns = {
  autumn: ['雨下著，好難過，好寂寞。','冷雨淚水，好悲傷，好孤單。','可是我好快樂，好幸福。'],
  blaze: ['我好快樂，好幸福。','我好開心，好喜悅。','可是我好難過，好孤單。']
};
function moteBeforeTurn(biome, width, height, dpr) {
  const x = client(false,false,{width,height,dpr,benchmark:true,inspect:true,deny:true});
  x.k.reset(7); x.k.extreme.enable(false);
  const [first,second,last] = moteTurns[biome];
  function type(text) {
    for (const ch of text) { x.k.feed(ch); x.k.advance(.1); }
  }
  type(first); type(second);
  assert.equal(x.k.state().ecology.biome,biome);
  assert.equal(x.k.drama.state().kind,'');
  // Leave the clock on the exact frame of the final stop.
  function turn() {
    type(last.slice(0,-1)); x.k.feed(last.at(-1));
    assert.equal(x.k.drama.state().from,biome);
    assert.equal(x.k.drama.state().phase,'brake');
  }
  return {x,turn};
}

async function testDrama() {
  const beforeKeys = new Set(disk.keys());
  const c = client(false, false, {benchmark:true, inspect:true, deny:true}), {k, element} = c;
  const D = () => k.drama.state(), L = () => k.drama.log();
  const warm = '快樂幸福。', warm2 = '溫暖喜悅。', cold = '悲傷痛苦。';
  const echoLines = ['雨快樂幸福。', '平靜。', '安靜。', '雨悲傷痛苦。'];
  const reset = () => { k.reset(71); k.extreme.enable(false); k.drama.enable(true); };
  const sentence = (text, wait = 1.3) => { k.feed(text); k.advance(wait); };
  const lines = list => list.forEach(t => sentence(t));
  const turns = () => L().filter(e => e.kind === 'turn');
  const echoes = () => L().filter(e => e.kind === 'echo');
  // 1. Real lexicon readings, no lowered thresholds; the previous sentence retains its season.
  reset();
  for (const text of [warm, warm2, cold]) assert.equal(k.read(text).filter(r => r.f).length, 2);
  lines([warm, warm2]);
  const from = k.state().ecology.biome, oldFace = k.life.state().face.count;
  assert(k.life.state().face.phase, 'a pre-existing face is on screen');
  k.feed(cold);
  assert.equal(turns().length, 1); assert.equal(D().from, from); assert.equal(D().phase, 'brake');
  assert.equal(k.life.state().face.phase, 'scatter', '8: existing face scatters immediately');
  assert.notEqual(k.life.state().said, '變得好快。', '8: the reversing sentence has no ordinary turn whisper');
  const phases = [D().phase], shiftStart = D().shift; let previousShift = shiftStart, backwards = false;
  for (let i = 0; i < 45; i++) {
    k.advance(.1);
    if (D().phase !== phases.at(-1)) phases.push(D().phase);
    assert(D().rate >= 0 && D().rate <= 1, 'rate only brakes');
    assert(D().shift <= previousShift + 1e-12, 'rewind shift never increases');
    if (D().shift < previousShift) backwards = true;
    previousShift = D().shift;
    if (D().kind) {
      assert.equal(k.life.state().face.count, oldFace, '8: no new face during turn');
      assert.equal(k.life.say('一般心語'), false, '8: ordinary whisper is suppressed');
    }
  }
  assert.deepEqual(phases, ['brake', 'hang', 'rewind', 'release', '']);
  assert(backwards); assert(Math.abs(D().shift - shiftStart + .35) < .01); assert.equal(D().rate, 1); assert.notEqual(D().offset, 0);
  assert.equal(k.drama.sounds().turn, 1);
  const offset = D().offset, shifted = D().shift; k.advance(1);
  assert.equal(D().offset, offset, 'offset stays where the weather left it'); assert.equal(D().shift, shifted);
  // A live third sentence has already changed season before its full stop.
  k.reset(7);
  const typedSentence = text => { for (const char of text) { k.feed(char); k.advance(.1); } };
  const [firstCold,secondCold,turnWarm] = moteTurns.autumn;
  typedSentence(firstCold); typedSentence(secondCold);
  const coldEco = c.inspect.drama().sents.at(-1).eco;
  assert(k.life.state().flow.at(-1).v < 0);
  typedSentence(turnWarm);
  assert.equal(D().from, coldEco.biome); assert.notEqual(D().from, 'blaze');
  assert.deepEqual(c.inspect.drama().old, coldEco, 'retain the entire sentence-end ecology snapshot');
  assert.equal(turns()[0].from, coldEco.biome); assert.equal(turns()[0].to, 'blaze');
  assert.equal(turns()[0].to, k.state().ecology.biome);
  const layers = c.inspect.ecologyLayers();
  assert.equal(layers.length,2); assert.equal(layers[0].eco.biome,coldEco.biome);
  assert(layers[0].alpha > 0 && layers[0].alpha < .5, 'braking fades back to the old weather');
  assert.equal(layers[1].eco.biome,'blaze'); assert.equal(layers[0].alpha + layers[1].alpha,1);
  k.advance(.5); assert.equal(D().phase,'hang');
  const full = [{eco:coldEco,alpha:1,focus:2.6,dens:3}];
  assert.deepEqual(c.inspect.ecologyLayers(),full, 'hanging draws only old weather');
  k.advance(.6); assert.equal(D().phase,'rewind');
  assert.deepEqual(c.inspect.ecologyLayers(),full, 'rewinding draws only old weather');
  k.advance(1.8); assert.equal(D().phase,'release');
  const released = c.inspect.ecologyLayers(); assert.equal(released.length,2);
  assert(released[0].alpha < 1 && released[1].alpha > 0, 'release fades from old to current weather');
  assert.equal(c.inspect.moteSeeds.length, 96);
  assert.deepEqual(c.inspect.moteSeeds.slice(0,36), Array.from({length:36}, (_,i) => ({
    x:((i+1)*.61803399)%1, y:((i+1)*.75487767)%1, size:.7+(i%4)*.24, rate:.017+.002*(i%5)
  })));
  function trackWeather(x) {
    const ctx = x.element('view').getContext();
    let alpha = ctx.globalAlpha;
    Object.defineProperty(ctx,'globalAlpha',{
      get: () => alpha,
      set(value) { assert(value >= 0 && value <= 1, 'invalid globalAlpha: ' + value); alpha = value; }
    });
    // Only count strokes with a line segment, excluding the ellipses around scenes.
    return function particles(draw = x.inspect.drawEcology) {
      const calls = [], {fillRect,stroke,moveTo,lineTo} = ctx;
      let start, end, length;
      ctx.shadowBlur = 0;
      ctx.fillRect = (x,y,w,h) => calls.push({x,y,w,h,alpha,blur:ctx.shadowBlur});
      ctx.moveTo = (x,y) => { start = {x,y}; };
      ctx.lineTo = (x,y) => { end = {x,y}; length = Math.hypot(x-start.x,y-start.y); };
      ctx.stroke = () => {
        if (length) calls.push({start,end,length,trail:!!ctx.strokeStyle.addColorStop,width:ctx.lineWidth,alpha,blur:ctx.shadowBlur,color:ctx.shadowColor});
        length = 0;
      };
      try { draw(); } finally { Object.assign(ctx,{fillRect,stroke,moveTo,lineTo}); }
      assert.equal(ctx.shadowBlur,0);
      return calls;
    };
  }
  for (const [width,height,dpr] of [[1280,760,2],[390,844,3]]) {
    for (const biome of ['autumn','blaze']) {
      const {x,turn} = moteBeforeTurn(biome,width,height,dpr);
      const particles = trackWeather(x), before = particles();
      const leaf = biome === 'autumn', spanY = Math.min(height * .68,width * .72);
      assert(before.length > 0 && before.every(p => !p.length), 'no idle trails');
      before.forEach((p,i) => {
        const size = x.inspect.moteSeeds[i].size;
        assert.equal(p.w,size * (leaf ? 2.3 : 2));
        assert.equal(p.h,size * (leaf ? 1.15 : 2.2));
      });
      turn();
      for (let frame = 1; frame <= 253; frame++) {
        x.k.advance(1/60);
        const calls = particles(), phase = x.k.drama.state().phase;
        if (phase === 'hang') assert(calls.every(p => !p.length), 'stationary motes have no trails');
        if (frame === 42) {
          assert.equal(phase,'hang');
          assert(calls.length >= before.length);
          before.forEach((p,i) => {
            assert(Math.abs(calls[i].w / p.w - 2.5) < 1e-12);
            assert(Math.abs(calls[i].h / p.h - 2.5) < 1e-12);
          });
        }
        if (frame === 108) {
          assert.equal(phase,'rewind');
          assert(calls.some(p => p.trail), biome + ' must leave trails');
          // Recover phase from the top of the rectangle, including particles near the wrap.
          calls.forEach((p,i) => {
            if (p.length) return;
            const phase = leaf ? (p.y - height * .26) / spanY : (height * .62 - p.y) / spanY;
            assert.equal(!!calls[i-1]?.trail, phase + .35 * 1.5 / 1.6 * .15 < 1);
          });
        }
        calls.forEach((p,i) => {
          if (!p.trail) return; // The incoming storm has its own plain strokes.
          const rect = calls[i+1], dy = p.end.y - p.start.y;
          assert(p.length >= 2 && p.length < height * .25, 'short or wrapped trail');
          assert.equal(p.start.x,rect.x + rect.w / 2);
          assert.equal(p.start.y,rect.y + rect.h / 2);
          assert.equal(p.width,.6 * Math.min(rect.w,rect.h));
          assert.equal(p.alpha,.55 * rect.alpha);
          if (phase === 'rewind') assert(leaf ? dy > 0 : dy < 0, biome + ' trail direction');
          if (frame === 108) {
            // smooth'(0.5) = 1.5 at peak rewind speed.
            assert(Math.abs(Math.abs(dy) - spanY * .35 * 1.5 / 1.6 * .15) < 1e-8);
          }
        });
      }
      assert.equal(x.k.drama.state().kind,'');
    }
    const x = rainBeforeTurn(width,height,dpr), particles = trackWeather(x);
    const {drawEcologyWeather,ecologyLayers} = x.inspect;
    const mobile = width <= 620, cap = mobile ? 40 : 84;
    const [idle] = ecologyLayers(), before = particles();
    assert.equal(idle.dens,1); assert.equal(idle.focus,1);
    assert(before.length > 0 && before.every(p => p.width === 1.05 && !p.blur));
    x.k.feed('可是我好快樂，好幸福。');
    for (let frame = 1; frame <= 253; frame++) {
      x.k.advance(1/60);
      const [old,current] = ecologyLayers();
      if (frame === 1 || frame === 251) {
        assert(current && old.dens > 1 && old.dens < 1.01, 'density eases in and out');
        assert(particles().every(p => !p.blur));
      }
      if (current) {
        assert.equal(current.dens,1); assert.equal(current.focus,1);
        assert.equal(old.dens,1 + 2 * old.alpha);
      }
      if (frame === 42 || frame === 108) {
        assert.equal(x.k.drama.state().phase,frame === 42 ? 'hang' : 'rewind');
        assert(old.dens >= 2.9 && old.focus >= 2.5);
        const held = particles();
        assert(held.length >= 2.5 * before.length);
        assert.equal(held.length,Math.min(cap,3 * before.length));
        assert(held.every(p => p.width === 1.05 * 1.8 && p.blur === (mobile ? 0 : 8)));
        assert(Math.abs(held[0].length / before[0].length - 1.4) < 1e-10);
        if (!mobile) assert.equal(held[0].color,idle.eco.color);
      }
    }
    assert.equal(x.k.drama.state().kind,'');
    // At the maximum level, embers would exceed 1 without clamping.
    const fire = {...idle.eco,biome:'blaze',flourish:1.25};
    const plain = particles(() => drawEcologyWeather(fire));
    const bright = particles(() => drawEcologyWeather(fire,1,{oldAlpha:1,focus:2.6,dens:3}));
    assert.equal(bright.length,cap); assert(bright.some(p => p.alpha === 1));
    assert.equal(bright[0].w,plain[0].w * 2.5);
    // Mist stays narrow, and stars pulse in place even at peak rewind speed.
    for (const biome of ['mist','star']) {
      const eco = {...fire,biome};
      const idle = particles(() => drawEcologyWeather(eco));
      const moving = particles(() => drawEcologyWeather(eco,1,{oldAlpha:1,focus:2.6,dens:3,shiftRate:-.328125}));
      const rect = moving.find(p => p.w);
      assert.equal(moving.some(p => p.length),biome === 'mist');
      assert(Math.abs(rect.w / idle[0].w - (biome === 'mist' ? 1.5 : 2.5)) < 1e-12);
      assert(Math.abs(rect.h / idle[0].h - 2.5) < 1e-12);
    }
    // Compare identical phases below saturation. Only the extra motes get smooth(.25).
    const dim = particles(() => drawEcologyWeather(fire,.25,{oldAlpha:.25,focus:1.4,dens:1.5}));
    const reference = particles(() => drawEcologyWeather(fire,.25,{oldAlpha:1,focus:1.4,dens:3}));
    assert(dim.length > plain.length);
    dim.forEach((p,i) => {
      const fade = i < plain.length ? 1 : .15625;
      assert(Math.abs(p.alpha - reference[i].alpha * fade) < 1e-12);
    });
  }
  // 2. The small swing is +2/3,+2/3,-2/3: all |v| >= .6, but difference < 1.4.
  for (const list of [
    ['快樂幸福孤獨。', '快樂幸福孤獨。', '悲傷痛苦快樂。'],
    ['快樂。', '幸福。', '悲傷。'],
    [warm, warm2 + '\n', cold],
    [warm, cold, warm2, cold]
  ]) { reset(); lines(list); assert.equal(turns().length, 0, 'no reversal: ' + list.join('')); }
  reset(); lines(['快樂幸福孤獨。', '快樂幸福孤獨。', '悲傷痛苦快樂。']);
  const weak = k.life.state().flow;
  assert(weak.every(p => Math.abs(p.v) >= .6)); assert(Math.abs(weak[2].v - weak[0].v) < 1.4);
  // 3. A word returns after two intervening sentences, then cannot echo again in this paragraph.
  reset(); lines(echoLines);
  assert.equal(echoes().length, 1); assert.equal(D().kind, 'echo');
  assert.deepEqual([D().k, D().c, D().word], [1, 4, '雨']);
  assert.equal(k.life.state().face.text, '雨'); assert.equal(k.life.state().face.key, 'echo:雨');
  assert(!k.life.state().said.includes('你又寫了「雨」'));
  k.advance(.4); assert.equal(D().phase, 'hold');
  const wordInk = () => c.inspect.apparitionInk().find(call => call.name === 'fillText' && call.args[0] === '雨' && call.args[1] === 0 && call.args[2] === 0);
  const fadingIn = wordInk(); assert(fadingIn && fadingIn.alpha > 0 && fadingIn.alpha < .55, 'word fades in over first .4s');
  const oldRGB = c.inspect.drama().rgb; k.advance(1); assert.notDeepEqual(c.inspect.drama().rgb, oldRGB, 'echo changes colour during hold');
  const ink = c.inspect.apparitionInk(), wordAt = ink.findIndex(call => call.name === 'fillText' && call.args[0] === '雨' && call.args[1] === 0 && call.args[2] === 0);
  assert.equal(ink[0].name,'createRadialGradient'); assert.equal(ink[1].name,'fill');
  assert(ink.findIndex(call => call.name === 'strokeText') < wordAt);
  assert(wordAt < ink.findIndex(call => call.name === 'fillRect'), 'shade and outlined word sit under the particles');
  assert.equal(ink[wordAt].alpha,.55); assert.match(ink[wordAt].font,/^700 /);
  assert.equal(ink[wordAt].fill,'rgb(' + c.inspect.drama().rgb.join(',') + ')');
  assert.equal(ink.find(call => call.name === 'strokeText').stroke,'rgba(0,0,0,.6)');
  k.advance(.8); assert.equal(D().phase, 'scatter');
  const fadingOut = wordInk(); assert(fadingOut && fadingOut.alpha > 0 && fadingOut.alpha < .55, 'word fades out over first .4s');
  k.advance(.3); assert.equal(wordInk(),undefined, 'word has faded while particles still scatter');
  k.advance(.8); assert.equal(D().kind, '');
  k.advance(20); lines(['平靜。', '安靜。', '雨平靜安靜。']); assert.equal(echoes().length, 1);
  reset();
  for (const text of echoLines) { for (const char of text) { k.feed(char); k.advance(.6); } k.advance(.1); }
  k.advance(.6);
  const echoSounds = k.soundscape.log(100).filter(e => e.kind === 'echo');
  assert.equal(echoSounds.length, 2); assert.equal(k.drama.sounds().echo, 2);
  assert.equal(echoSounds[0].pitch, echoSounds[1].pitch); assert(Math.abs(echoSounds[1].t - echoSounds[0].t - 500) < 1);
  assert.equal(echoSounds[1].harmony, 3); assert(echoSounds.every(e => e.gain <= .045));
  for (const reduced of [false,true]) {
    const x = client(false,false,{deny:true,benchmark:true,reduced}); x.k.reset(71); x.k.extreme.enable(false);
    x.k.life.set('face',false);
    for (const text of echoLines) { for (const char of text) { x.k.feed(char); x.k.advance(.6); } x.k.advance(.1); }
    x.k.advance(.6); assert.equal(x.k.drama.log().length,0); assert.equal(x.k.drama.sounds().echo,0);
    assert.equal(x.k.drama.state().cooldown,0, 'disabled echo cannot consume cooldown');
    assert.equal(x.k.life.state().face.shown,false); assert.equal(x.k.life.state().face.motes,0);
  }
  for (const [width,height] of [[1024,768],[1280,800],[375,812]]) {
    const x = client(false,false,{width,height,deny:true,benchmark:true}); x.k.reset(7); x.k.extreme.enable(false);
    for (const text of echoLines) { x.k.feed(text); x.k.advance(1.3); }
    x.k.advance(.6);
    const face = x.k.life.state().face;
    assert.equal(face.phase,'hold'); assert.equal(face.key,'echo:雨');
    assert(face.x - face.width / 2 >= 0 && face.x + face.width / 2 <= width, 'echo stays inside viewport ' + width);
    assert(face.y - face.width / 2 >= 64, 'echo clears top controls ' + width);
  }
  // 4. Nearby, unchanged and forgotten words do not echo. Five sentences can bridge unchanged meaning.
  for (const list of [
    [echoLines[0], '平靜。', echoLines[3]],
    [echoLines[0], '平靜。', '安靜。', echoLines[0]],
    [echoLines[0], ...Array(8).fill('平靜。'), echoLines[3]]
  ]) { reset(); lines(list); assert.equal(echoes().length, 0, 'no echo: ' + list.join('')); assert(D().sents <= 8); }
  reset(); lines([echoLines[0], ...Array(4).fill('平靜。'), echoLines[0]]); assert.equal(echoes().length, 1);
  // 5. Punctuation holds, letters (including committed IME text) release, silence lets go without sound.
  reset(); k.feed('憤怒生氣……'); assert.equal(D().kind, 'hush'); k.advance(.4); assert(D().rate <= .01);
  assert.equal(k.life.state().hold, 1); assert(k.soundscape.state().bed.gainScale <= .3);
  const frozen = c.inspect.drama().weatherTime; k.advance(.2);
  assert(Math.abs(c.inspect.drama().weatherTime - frozen) < 1e-10, 'fast-typing drift cannot move frozen weather');
  k.feed(' ，!'); k.advance(1.1); assert.equal(D().phase, 'hold');
  const typed = k.state().typed;
  const hushShift = D().shift;
  element('kb').handlers.compositionend({data:'花'});
  assert.equal(D().phase, 'release'); assert.equal(D().rate, 0); assert.equal(k.state().typed, typed + 1);
  assert.equal(k.drama.sounds().hush, 1);
  let lastShift = hushShift, lastRate = D().rate;
  for (let i = 0; i < 8; i++) {
    k.advance(.1); assert(D().shift >= lastShift); assert(D().rate >= lastRate && D().rate <= 1);
    lastShift = D().shift; lastRate = D().rate;
  }
  assert(Math.abs(D().shift - hushShift - .22) < .01); assert.equal(D().rate, 1); assert.equal(D().kind, '');
  k.advance(1); assert.equal(D().shift,lastShift, 'release shift stays put');
  reset(); k.feed('憤怒生氣……'); k.advance(11.9); assert.equal(D().phase, 'hold');
  const timeoutShift = D().shift;
  k.advance(.2); assert.equal(D().phase, 'release'); assert.equal(D().shift, timeoutShift);
  k.advance(2.9); assert.equal(D().kind, ''); assert.equal(D().shift, timeoutShift);
  assert.equal(D().rate, 1); assert.equal(k.drama.sounds().hush, 0);
  reset(); k.feed('快樂幸福...'); assert.equal(D().kind, 'hush', 'current tension 1.0 survives sentence punctuation');
  reset(); k.feed('快樂幸福。……'); assert.equal(L().length, 0, 'previous sentence needs tension 1.2');
  reset(); k.feed('平靜……'); k.advance(.5); assert.equal(L().length, 0);
  for (const mark of ['…', '...', '——', '--']) {
    reset(); k.feed('憤怒生氣' + mark); assert.equal(D().kind, 'hush', mark);
  }
  reset(); k.feed('憤怒生氣 --'); assert.equal(L().length, 0, 'spaced hyphens are not hush');
  // 6. Priority and shared cooldown; hush has a separate cooldown.
  reset(); lines([echoLines[3], warm, warm2]); k.feed(echoLines[3] + '……');
  assert.equal(L().length, 1); assert.equal(D().kind, 'turn', 'turn wins over both echo and hush');
  k.advance(4.3); lines([warm, warm2, cold]); assert.equal(L().length, 1, 'turn cooldown');
  lines(['平靜。', '安靜。', echoLines[0]]); assert.equal(L().length, 1, 'echo shares the cooldown');
  k.feed('憤怒生氣……'); assert.equal(D().kind, 'hush', 'hush uses its own cooldown');
  k.advance(1.1); k.feed('花'); k.advance(.8); k.feed('憤怒生氣……'); assert.equal(L().filter(e => e.kind === 'hush').length, 1);
  // 7. Bigger events, drought, rooms and scripted readings take precedence.
  reset(); k.extreme.enable(true); k.feed('死'.repeat(40)); k.advance(1.5);
  assert(k.extreme.state().phase); lines([warm, warm2, cold]); assert.equal(L().length, 0);
  reset(); k.extreme.enable(true); k.feed('我好想死。'); assert(k.extreme.state().care.on);
  lines([warm, warm2, cold]); assert.equal(L().length, 0);
  reset(); lines([warm, warm2]); k.feed(cold); k.advance(1.5);
  k.extreme.enable(true); k.feed('死'.repeat(40));
  for (let i = 0; i < 40 && !k.extreme.state().phase; i++) k.advance(.05);
  k.advance(.3);
  assert(k.extreme.state().phase); assert.equal(D().kind, ''); assert.equal(D().rate, 1);
  reset(); lines([warm, warm2]); k.feed(cold); k.energy(1); k.advance(.3);
  assert(k.state().grand); assert.equal(D().kind, ''); assert.equal(D().rate, 1);
  const dryClient = client(false, true, {deny:true, benchmark:true});
  dryClient.k.reset(71); dryClient.k.extreme.enable(false); dryClient.k.feed('x'.repeat(30)); dryClient.k.advance(25);
  assert(dryClient.k.state().dry >= .5);
  dryClient.k.feed(warm + warm2 + cold); assert.equal(dryClient.k.drama.log().length, 0);
  const room = client(true, false); assert(await room.k.join(0, '劇'));
  await type(room, warm + warm2 + cold + '憤怒生氣……'); await advance([room], 1400);
  assert.equal(room.k.drama.log().length, 0); assert.equal(room.k.drama.state().offset, 0); assert.equal(room.k.drama.state().shift, 0); await room.k.leave();
  reset(); k.demo('kangqiao'); for (let i = 0; i < 4; i++) k.advance(20);
  assert.equal(L().length, 0); k.demo(null);
  reset(); k.article(warm + warm2 + cold + echoLines.join('') + '憤怒生氣……', true);
  for (let i = 0; i < 5; i++) k.advance(20);
  assert.equal(L().length, 0); k.arcView(1); k.advance(.5); assert.equal(L().length, 0); assert.equal(D().offset, 0);
  // 9. Same seeds, keystrokes and frames: all growth numbers and the biome sequence are identical.
  const run = enabled => {
    const x = client(false, false, {deny:true, benchmark:true}); x.k.reset(81); x.k.extreme.enable(false); x.k.drama.enable(enabled);
    const samples = [];
    for (const [text, wait] of [[warm,1.3],[warm2,1.3],[cold,5],['\n',20], ...echoLines.map(t => [t,1.3]),
      ['平靜。',5], ['憤怒生氣……',1.2], ['花',1]]) {
      x.k.feed(text);
      for (let t = 0; t < wait; t += .1) {
        x.k.advance(.1); const st = x.k.state();
        samples.push({flowers:st.flowers.map(f => [f.s, f.steps]), charge:st.energy, biome:st.ecology.biome});
      }
    }
    return {samples, log:x.k.drama.log(), sounds:x.k.drama.sounds()};
  };
  const on = run(true), off = run(false);
  assert.deepEqual(on.samples, off.samples); assert.equal(off.log.length, 0);
  assert.deepEqual([...new Set(on.log.map(e => e.kind))].sort(), ['echo','hush','turn']);
  // 10. No event: the drawing clock is exactly the old clock, even after long ordinary writing.
  reset(); lines(Array(10).fill('平靜安靜。')); k.advance(10); assert.equal(L().length, 0); assert.equal(D().offset, 0); assert.equal(D().shift, 0);
  const controls = [true,false].map(enabled => {
    const x = client(false,false,{benchmark:true,inspect:true,deny:true}); x.k.reset(71); x.k.drama.enable(enabled);
    x.k.feed('平靜安靜。溫柔安心。'); x.k.advance(3); assert.equal(x.k.drama.log().length,0); return x.inspect.weatherInk();
  });
  assert(controls[0].length > 0); assert.deepEqual(controls[0], controls[1], 'idle weather drawing calls are identical');
  reset();
  k.feed('happy'); k.advance(.2); assert.equal(D().sents, 0, 'provisional word is not a recorded sentence');
  lines(Array(10).fill('平靜。')); assert.equal(D().sents,8);
  assert(c.inspect.drama().sents.every(p => p.bases.length <= 16));
  reset(); sentence('快樂幸福溫暖喜悅悲傷痛苦孤獨難過平靜安靜憤怒生氣希望失望恐懼害怕感謝愛情。');
  const bounded = c.inspect.drama().sents[0]; assert(bounded.n > 16); assert.equal(bounded.bases.length,16);
  k.reset(71); k.feed(warm + warm2 + cold);
  assert.equal(D().from,c.inspect.drama().sents[1].eco.biome, 'batch input also uses sentence snapshot, not stale rendered seed');
  assert.equal(D().from,'star'); k.advance(2.6);
  assert(Math.abs(c.inspect.drama().starOffset + 2.5) < .01, 'star pulse rewinds 2.5 seconds');
  assert(Math.abs(D().shift + .35) < .01); k.advance(2);
  assert.equal(c.inspect.drama().starOffset,-2.5, 'star pulse does not snap back');
  // 11. Reduced motion records and sounds the events, but never draws their word particles.
  const reduced = client(false, false, {reduced:true, deny:true, benchmark:true, inspect:true});
  const rk = reduced.k; rk.reset(71); rk.extreme.enable(false);
  for (const text of [warm, warm2, cold]) { rk.feed(text); rk.advance(1.3); }
  assert.equal(rk.drama.log()[0].kind, 'turn'); assert.equal(rk.drama.sounds().turn, 1);
  assert.deepEqual(reduced.inspect.weatherInk(), []);
  assert.equal(reduced.element('faceLabel').textContent, '天氣倒轉了。'); assert.equal(rk.life.state().face.shown, false);
  rk.reset(71);
  for (const text of echoLines) { rk.feed(text); rk.advance(1.3); }
  assert.equal(rk.drama.log()[0].kind, 'echo'); assert.equal(rk.life.state().face.motes, 0);
  assert.equal(rk.life.state().face.shown, false); assert.match(reduced.element('faceLabel').textContent, /「雨」回來了，第 1 句。/);
  rk.reset(71); rk.feed('憤怒生氣……'); rk.advance(1.1);
  assert.equal(reduced.element('faceLabel').textContent, '停住了。'); rk.feed('花'); assert.equal(rk.drama.sounds().hush, 1);
  // 12. Only confirmed model sentences count; turns additionally need an arc or a turning word.
  for (const [arc, role, expected] of [['轉折','情',1], ['推進','情',0], ['推進','轉',1]]) {
    const model = client(false, false, {deny:true, benchmark:true}), mk = model.k;
    mk.reset(71); mk.extreme.enable(false); mk.judge.mode('llm');
    let answer;
    mk.judge.oracle(req => new Promise(resolve => { answer = () => resolve(uReply(req.parts.map(t => {
      const cold = t.includes('冷'); return uPart(cold ? '哀' : '喜', cold ? -80 : 80, 40,
        {arc:cold ? arc : '推進', words:[uWord(cold ? '冷' : '暖', cold ? '哀' : '喜', cold ? -80 : 80, 40, cold ? role : '情')]});
    }))); }));
    for (const text of ['暖快樂。','暖幸福。','冷悲傷。']) {
      mk.feed(text); mk.advance(.2); assert.equal(mk.drama.log().length, 0, 'pending readings never trigger');
      for (let i = 0; !answer && i < 20; i++) await sleep(5);
      assert(answer, 'model request was sent'); const respond = answer; answer = null; respond(); await sleep(0); mk.advance(.1);
    }
    assert.equal(mk.drama.log().filter(e => e.kind === 'turn').length, expected, arc + '/' + role);
    mk.judge.mode('lexicon'); mk.judge.oracle(null);
  }
  // 13. Logs are deterministic and returned by value, and reset clears clocks, memory and counters.
  assert.deepEqual(run(true).log, on.log);
  reset(); lines([warm,warm2,cold]); const copy = L(); copy[0].kind = 'changed'; assert.equal(L()[0].kind, 'turn');
  reset(); assert.deepEqual([D().offset,D().shift,D().cooldown,D().hushCooldown,D().sents,L().length], [0,0,0,0,0,0]);
  assert.deepEqual({...k.drama.sounds()}, {turn:0,echo:0,hush:0}); assert.equal(D().rate, 1);
  // 14. Source and runtime both keep the original random/storage footprint.
  const src = fs.readFileSync(__dirname + '/../src/keyfall-bouquet.html', 'utf8');
  assert.equal(src.split('\n').filter(line => line.includes('Math.random')).length, 12);
  assert.deepEqual([...new Set([...src.matchAll(/localStorage\.\w+\(\s*([^,\n)]+)/g)].map(m => m[1]))].sort(),
    ["'keyfall.' + name", "'keyfall.compass'", "'keyfall.face'", "'keyfall.judge'", "'keyfall.llmKey'", "'keyfall.memory'", "'keyfall.name'", "'keyfall.voice'", 'SHAPE_KEY', 'this.path'].sort());
  const allowed = new Set(['keyfall.shape.v1','keyfall.memory','keyfall.name','keyfall.judge',roomKey]);
  for (const key of disk.keys()) if (!beforeKeys.has(key)) assert(allowed.has(key), 'new storage key: ' + key);
  console.log('Passed drama: turn/echo/hush thresholds and phases, priority/cooldowns, interruptions, faces/whispers, unchanged growth/ecology, zero idle offset, reduced motion, confirmed model readings, determinism and unchanged random/storage footprint.');
}

async function testLiving() {
  const make=(options={})=>{
    const x=client(false,false,{benchmark:true,inspect:true,deny:true,width:1280,height:800,...options});
    const ctx=x.element('view').getContext();
    let alpha=1;
    Object.defineProperty(ctx,'globalAlpha',{get:()=>alpha,set:v=>{assert(v>=0&&v<=1,'alpha '+v);alpha=v;}});
    x.k.reset(7);
    return Object.assign(x,{L:x.k.living,I:x.inspect});
  };
  const c=make(),{k,L,I}=c,h=L.constants(),near=(a,b,e=1e-6)=>assert(Math.abs(a-b)<=e,a+' != '+b);
  const events=(kind,l=L)=>l.log().filter(r=>r.kind===kind), vals=(s,fields)=>fields.split(' ').map(f=>s[f]);
  const check=(s,t,keys='k R P G H E')=>assert.deepEqual(vals(s,keys),vals(t,keys));
  const frames=(n,x=c)=>x.k.advance(n/60);
  const common='清晨，朋友回來，見面點頭，牽手，擁抱，一起散步，開心，快樂，幸福。';
  const route=(x,warm,slow)=>{
    const {k,L}=x;
    k.reset(7);
    const lines=warm?['美好。','平安。']:['難過。','難過。'];
    lines.push('\n',common);
    if (slow) for (const line of lines) { for(const ch of line){k.feed(ch);k.advance(.1);} k.advance(1); }
    else k.feed(lines.join(''));
    k.advance(10);
    const s=L.state(),m=k.state();
    assert.equal(m.ecology.biome,'spring'); near(m.ecology.v,warm?1.710:1.477,.001);
    assert.deepEqual(vals(m.mood,'v a turn'),[19/12,5/12,0]);
    const v=warm?2:-2,rows=[{v},{v,ends:true},{v:19/12,a:5/12},{v:2},{v:2},{v:2}];
    const samples=L.sample(rows), reversed=L.sample(rows.map(r=>({...r,v:-r.v})));
    samples.forEach((r,i)=>{near(r.H,-reversed[i].H);assert.equal(r.D,reversed[i].D);});
    for(const z of [s,samples[2]])assert.deepEqual(vals(z,'R P G H'),warm?[.958333,1,.930556,.9625]:[-.641667,-1,-.402778,-.6775]);
    assert.equal(samples[3].D,warm?120:472); assert.equal(samples[3].H,warm?.968854:-.377146);
    const precise=x.I.history().s;
    const a=L.pose(0),b=L.pose(3),t=L.rings(),wood=x.I.timber();
    assert.equal(a.q,1);assert.equal(b.q,0);assert.equal(a.u,warm?.96875:-.6875);
    assert.equal(t.radii.length,13);t.radii.forEach((v,i)=>near(v,.56+1.48*i/12));
    assert(wood.counts.every(n=>n===192));near(t.target[0],h.core*s.G);
    assert.deepEqual(t.target.slice(9,11),[v*h.ring/2,v*h.ring/2]);near(t.target[11],19/24*h.ring);
    assert.deepEqual(t.shown,t.target);
    const seq=events('sentence',L).map(r=>vals(r,'v a H D para'));
    assert.equal(seq.length,3);assert.equal(events('word',L).length,14);
    k.advance(30);assert.equal(L.state().H,s.H);
    k.feed('溫'); k.advance(.1);k.feed('柔');k.advance(.1);k.feed('。');
    check(L.state(),samples[3],'D H H0'); frames(1,x);assert.notEqual(L.pose(3).C,b.C);
    frames(17,x);assert.notEqual(L.pose(3).C,b.C);assert.equal(a.O!==L.pose(0).O,warm);
    frames(18,x); assert.notEqual(a.O,L.pose(0).O);
    for(const i of [4,5]) { k.feed('溫柔。');check(L.state(),samples[i]); }
    if(!warm)assert.deepEqual(samples.slice(4).map(r=>r.H),[-.11425,.122365]);
    return {a,b,s:precise,seq,wood:wood.colors};
  };

  for(const phone of [false,true]){
    const x=phone?make({width:375,height:812}):c;
    const pair=[true,false].map(w=>route(x,w,true)),[p,n]=pair;
    assert.equal(p.b.C,n.b.C);assert.equal(p.a.O,n.a.O);
    assert(p.a.angle-n.a.angle>=(phone?.22:.25));near(p.a.boxDecay-n.a.boxDecay,.3252);
    assert.notDeepEqual(p.wood[9],n.wood[9]);
    // The tint of a cell must come from the ring actually under it, on both screens.
    for(const [wx,wz] of [[0,.7],[0,1.25],[0,1.95],[1.6,0],[-1.1,-1.1],[.4,-1.7]]){
      const [got,want]=x.I.tableRadius(wx,wz);
      assert(Math.abs(got-want)<.09,(phone?'phone':'desktop')+' ring radius at '+wx+','+wz+': '+got+' vs '+want);
    }
    pair.forEach((z,i)=>assert.deepEqual(route(x,!i,false).seq,z.seq));
    const copies=pair.map(({s},i)=>{
      const x=make(phone?{width:375,height:812}:{});
      x.k.feed('美好。平安。\n'+common);x.k.advance(10);x.I.historyAt(s);
      const a=x.L.pose(0),{notes,filters,intents}=x.I.listen('on');
      assert.equal(notes.length,1);near(notes[0][4],a.boxDecay);assert.equal(notes[0][6],a.boxCutoff);
      assert.equal(filters[0][0],a.bedCutoff);assert.equal(filters[0][2],.08);
      for(const mode of ['locked','muted']){const t=x.I.listen(mode);assert.deepEqual(t.intents,intents);assert.deepEqual(t.notes.concat(t.filters),[]);}
      const ink=x.I.weatherInk(),ref=x.I.reflection(),geom=x.I.geometry(),m=x.k.state();
      const weather=['spring','rain','storm','dawn','dusk'].map(b=>x.I.backdrop(b));
      x.I.historyAt({...s,H:0});const plain=['spring','rain','storm','dawn','dusk'].map(b=>x.I.backdrop(b));
      weather.forEach((calls,j)=>{
        assert.equal(calls.length,plain[j].length);assert(calls.length);
        calls.forEach(({args,color,a:alpha,name},z)=>{
          const p=plain[j][z],streak=name!=='fillRect',dye=(streak?z>>1:z)%3===0;
          assert.deepEqual(args.slice(0,2),p.args.slice(0,2));
          const mix=dye?Math.abs(a.u):0;
          if (!streak)for(const dim of [2,3])near(args[dim],p.args[dim]*(1+h.size*mix));
          near(alpha,Math.min(1,p.a*(1+h.alpha*mix)));
          const rgb=parseInt(p.color.slice(1),16),paint=i?h.cool:h.warm;
          const expected=[16,8,0].map(n=>Math.round((rgb>>n&255)*(1-h.weather*mix)+(paint>>n&255)*h.weather*mix));
          assert.deepEqual([1,3,5].map(j=>parseInt(color.slice(j,j+2),16)),expected);
        });
      });
      const neutral=x.I.reflection();
      x.I.historyAt(s);assert.deepEqual(x.I.reflection(),ref);
      x.k.feed('溫柔。');assert.equal(x.L.state().D,i?472:120);assert.equal(x.L.state().H,i?-.377146:.968854);
      x.L.enable(false);x.I.historyAt({...s,H:0,x:0});
      assert.equal(x.L.pose(0).angle,0);
      assert.deepEqual(x.I.backdrop('spring'),plain[0]);
      return {geom,eco:m.ecology,mood:m.mood,neutral,ref,ink,note:notes[0].slice(0,4),a,off:x.L.pose(0)};
    });
    for(const key of ['geom','mood','eco','note','neutral','off'])assert.deepEqual(copies[0][key],copies[1][key],key);
    for(const key of ['ink','ref','a'])assert.notDeepEqual(copies[0][key],copies[1][key]);

  }
  const [first,second]=[[2,-2,1],[-2,2,1]].map(v=>L.sample(v.map(v=>({v}))).at(-1));
  assert.equal(first.G,second.G);assert.notEqual(first.H,second.H);
  const reset=(text='')=>{k.judge.mode(false);k.reset(7);k.life.set('face',false);if(text)k.feed(text);};
  reset('雖然難過，可是開心，');near(I.history().acc.sumW,2.35);assert.equal(I.history().acc.n,2);
  k.feed('。');near(events('sentence')[0].v,3.35/2.35);assert.equal(k.life.state().flow[0].v,.5);
  assert.deepEqual(events('word').map(r=>r.weight),[.45,1.9]);
  for(const [text,v] of [['不開心。',-2],['哈哈哈。',1],['雨。',0],['su3cl3 。',1]]){
    reset(text);assert.deepEqual(events('word').map(w=>w.v),[v]);assert.equal(L.state().k,1);
  }
  reset('美好。平安。。');assert.equal(L.state().E,1);k.feed('天。');assert.equal(L.state().E,0);assert.equal(L.state().k,2);
  reset('美好。\n\n平安。\n難過。\n\n溫柔。\n美好。\n');assert.deepEqual(vals(L.state(),'k para i'),[5,5,0]);
  assert.deepEqual(events('sentence').map(r=>r.para),[0,1,2,3,4]);
  const ime=c.element('kb').handlers;
  reset();ime.compositionstart();k.advance(3);ime.compositionend({data:''});assert.equal(L.state().k,0);
  ime.compositionstart();ime.compositionend({data:'開心。'});assert.equal(L.state().k,1);
  reset('love');k.advance(3);assert.equal(events('word').length,0);k.feed('ly ');frames(155);assert.equal(L.state().k,0);
  frames(1);assert.equal(L.state().k,1);near(events('sentence')[0].at,5600);const lovely=L.state();
  reset('lovely ');k.advance(2.6);check(L.state(),lovely);k.feed('。\n');assert.equal(L.state().k,1);
  reset('美好');k.tap(.04);k.tap(.04);k.feed('。');assert.equal(events('word').length,2);assert.equal(L.state().para,0);
  k.scene('wave',0);k.feed('難過。');assert.equal(L.state().k,1);assert.equal(events('word').length,2);
  reset('美好。平安。');k.advance(5);k.feed('溫柔，');
  const slot=events('word').at(-1).slot;assert.equal(L.pose(slot).local,0);
  frames(6);const peak=L.pose(slot).local;assert(peak>0);k.feed('溫柔，');frames(1);assert(L.pose(slot).local>peak);
  frames(15);assert(L.pose(slot).local>0 && L.pose(slot).local<peak);frames(6);assert.equal(L.pose(slot).local,0);
  reset('難過。難過。');k.advance(5);k.feed('難過，');frames(6);assert(L.pose(I.history().local.slot).local<0);
  reset('測');k.advance(.1);assert.equal(I.tie(),0);assert.equal(I.local(0,-2),0);
  assert.equal(I.local(1,2),1);frames(6);assert(L.pose(1).local>0);
  reset();I.phases({hook:1});assert.equal(I.local(0,2),null);I.phases({hook:0});
  assert.equal(I.local(0,2,{born:999}),null);assert.equal(I.local(-1,2),null);
  for(const v of [.799,.8]) {
    const path=L.sample([{v},{v},{v:-v}]);assert.equal(path[1].E,+(v===.8));
    const sep=L.sample([{v},{v,ends:true},{v:-v}]);assert.equal(path[2].D-sep[2].D,v===.8?240:0);
  }
  assert.equal(L.sample([{v:2},{v:2},{v:-2,gap:3}]).at(-1).D,1000);
  reset('美好。平安。');k.advance(4);assert.equal(events('prepare').length,1);
  const at=events('prepare')[0].at;assert(at>=h.wait && at<=h.latest);assert.equal(L.pose(3).prepare,0);
  reset('美好。平安。');k.advance(.85);for(let i=0;i<90&&!events("prepare").length;i++)frames(1);k.advance(h.rise/1000);near(L.pose(3).prepare,h.prepare);
  k.feed('字');frames(8);assert.equal(L.pose(3).prepare,0);
  for(const opts of [{sleep:true},{face:'hold'},null]){
    reset();if(opts?.face)k.life.set('face',true);k.feed('美好。平安。');if(opts?.sleep)I.phases(opts);if(!opts) k.feed('\n');
    k.advance(4);assert.equal(events('prepare').length,0);
  }
  reset('美好。平安。');k.advance(.9);I.phases({phase:.06});frames(1);assert.equal(events('prepare').length,0);

  // The old reader owns acceptance, order, cache and the three-revision limit.
  const model=fn=>{k.judge.mode(true);k.judge.oracle(fn);k.reset(7);};
  const warm=uPart('喜',80,30),cold=uPart('哀',-60,30),empty=uPart('無',0,0),pending=[];
  const send=text=>{k.feed(text);frames(1);};
  model(()=>new Promise(resolve=>pending.push(resolve)));k.feed('第一句。\n第二句。');
  pending[1](uReply([warm]));await Promise.resolve();k.advance(.5);assert.equal(L.state().k,0);
  assert(L.pose(0).bedCutoff<=1200);pending[0](uReply([cold]));await Promise.resolve();frames(1);
  assert.deepEqual(events('sentence').map(r=>[r.v,r.para]),[[-1.2,0],[1.6,1]]);
  assert(L.pose(3).C>0 && L.pose(0).O===0,'the center starts on the delivery frame');
  assert.equal(events('word').length,0);
  const gapRun=gap=>{
    const {k,L}=make();k.judge.mode(true);k.judge.oracle(()=>uReply([uPart('哀',-60,30,{gap,surface:{f:'喜',v:80},words:[uWord('很好','哀',-60,30)]})]));
    k.feed('我很好，真的。');k.advance(1);
    assert.equal(L.pose(3).C,-.6);assert.equal(events('word',L).length,1);
    assert.equal(k.state().flowers.some(f=>f.face?.dis===1),!!gap);
    return L.state().D;
  };
  assert.equal(gapRun(3)-gapRun(0),240);
  model(()=>uReply([uPart('喜',60,25,{gap:3})]));send('甲同號。');assert.equal(L.state().gap,0);
  model(()=>judgeReply(judgePart('哀',-1,1,'無')));send('舊欄位。');assert.equal(L.state().x,-.5);
  model(()=>uReply([empty]));send('模型空白。');assert.equal(L.state().k,0);
  model(req=>uReply([req.parts[0].includes('折')?{...cold,arc:'轉折'}:{...warm,open:true}]));
  send('沒寫完甲；');assert.deepEqual(vals(L.state(),'pending k E'),[1,0,0]);
  send('沒寫完乙；');assert.deepEqual(vals(L.state(),'pending k E'),[1,1,0]);
  send('折回。');assert.deepEqual(vals(L.state(),'pending k E'),[0,3,-1]);
  check(L.state(),L.sample([1.6,-1.2,-1.2].map(v=>({v}))).at(-1));
  assert(k.life.state().flow[1].ghost);
  send('不再續；\n');assert.deepEqual(vals(L.state(),'pending k E'),[0,3,0]);
  model(req=>uReply([warm],{revise:req.parts[0].startsWith('改')?[1,2,3].map(n=>({...cold,n})):[]}));
  for(const t of ['甲句。','乙句。','丙句。','改三句。'])send(t);
  assert.deepEqual(k.life.state().flow.map(p=>p.v),[-1.2,-1.2,-1.2,1.6]);
  check(L.state(),L.sample([-1.2,-1.2,-1.2,1.6].map(v=>({v}))).at(-1));
  assert.deepEqual(events('revise').map(e=>e.revised),[1,2,3]);assert.equal(events('word').length,0);
  assert.equal(k.drama.log().length,0);assert(!k.soundscape.log(40).some(e=>e.kind==='imagery'));
  k.feed('\n');send('改開心。');assert.equal(events('revise').length,3);assert.equal(L.state().k,5);
  model(req=>uReply([req.parts[0].includes('改')?empty:warm],{revise:req.parts[0].includes('改')?[6,7,8].map(n=>({...cold,n})):[]}));
  for(let i=0;i<40;i++)send('溫柔'+i+'。');
  const old=L.rings().target;send('改平安。');
  assert.deepEqual(vals(L.state(),'k rows missed'),[40,16,0]);assert.equal(L.log().length,40);
  assert.equal(events('revise').length,3);assert.deepEqual(L.rings().target.slice(1,9),old.slice(1,9));
  assert(L.rings().target.slice(9).every(x=>x<0));
  check(L.state(),L.sample(Array.from({length:40},(_,i)=>({v:i<37?1.6:-1.2}))).at(-1),'k R P G H');assert.equal(L.state().E,0);
  model(()=>null);send('平安。');send('天。');k.feed('\n');I.late(-2);
  assert.deepEqual(vals(L.state(),'k P para i'),[2,0,1,0]);
  model(()=>null);send('難過。\n');assert.equal(L.state().by,'lexicon');I.late(2);
  assert.deepEqual(vals(L.state(),'k H P para'),[1,0,0,1]);
  send('天。\n');I.late(2);assert.deepEqual(vals(L.state(),'k H0 P para'),[2,0,1,2]);
  let late;
  model(()=>new Promise(r=>late=r));k.feed('幸福。');I.phases({timeout:true});frames(1);
  assert.equal(L.state().k,1);late(uReply([cold]));await Promise.resolve();frames(1);assert.equal(L.state().x,1);
  model(()=>uReply([warm]));send('快取溫柔。');const calls=k.judge.state().calls;
  k.reset(7);send('快取溫柔。');assert.equal(k.judge.state().calls,calls);assert.equal(L.state().k,1);
  model(null);send('美好。');assert.equal(L.state().by,'lexicon');assert.equal(L.state().k,1);
  model(()=>new Promise(r=>late=r));k.feed('溫柔。');k.judge.mode(false);assert.equal(L.state().k,1);
  late(uReply([cold]));await Promise.resolve();frames(1);assert.equal(L.state().H,1);
  model(()=>new Promise(r=>late=r));k.feed('上次難過。');k.reset(7);late(uReply([warm]));await Promise.resolve();frames(1);assert.equal(L.state().k,0);
  const finish=(x=c)=>{for(let i=0;i<30 && x.k.state().demo;i++)x.k.advance(30);assert(!x.k.state().demo);};
  const summary=()=>vals(L.state(),'k R P G H E');
  const book='難過。難過。\n\n美好。平安。',long='難過。'+'天'.repeat(43)+'難過。\n\n美好。平安。';
  reset();
  for(const text of [book,long,'美好。'.repeat(9),'天。天。','美好。'+('天'.repeat(49)+'。').repeat(31)]){
    let slow;
    for(const quick of [false,true]){
      k.article(text,quick);assert.equal(L.mark(0),null);
      const rows=I.own();assert.equal(k.state().article.truncated,text.length>1500);
      if(text===long){
        for(let i=0;i<100 && k.state().article.at<1;i++)k.advance(.2);
        assert.equal(k.state().article.at,1);assert.equal(L.state().k,1);assert.equal(L.mark(1),null);
      }
      finish();const read=rows.filter(r=>r.read);
      if(read.length) { read.at(-1).endPiece=true;check(L.state(),L.sample(read).at(-1)); }
      else assert.equal(L.state().H,0);
      if(!quick)slow=summary();else assert.deepEqual(summary(),slow);
      assert.equal(L.mark(rows.length-1).k,read.length);
      if(rows.length===9)assert.equal(L.state().para,2);
      if(text===book) {
        assert.equal(L.mark(2).H,-.64);assert.equal(L.mark(3).H,.024);assert.equal(events('end').length,1);
        assert.equal(k.state().article.bloomed,true);assert.equal(I.history().b.ms,quick?3120:5200);
      }
    }
  }
  k.article(book,true);finish();const mark=L.mark(0),live=summary(),views=[];
  for(const i of [0,3,0]){
    k.arcView(i);frames(1);const m=L.mark(i),p=L.pose(0);assert.equal(L.state().view,i);
    assert.deepEqual([p.C,p.O,p.B,p.light],[m.x,m.x,m.H,m.light]);assert.deepEqual(summary(),live);
    views.push([I.reflection(),p,L.rings().shown,m]);
  }
  assert.deepEqual(views[0],views[2]);assert.notDeepEqual(views[0][0],views[1][0]);
  k.arcView(0);frames(1);assert.equal(L.state().view,null);
  k.feed('溫柔。');assert.equal(L.mark(0),null);assert.equal(L.state().H0,.024);
  k.article('難過。難過。\n\n悲傷。悲傷。',true);finish();assert.deepEqual(L.mark(0),mark);
  k.article(long,true);k.advance(3);assert.equal(L.state().k,1);k.demo(null);assert.equal(L.state().para,1);assert.equal(events('end').length,0);
  k.feed('溫柔。');assert.equal(L.state().k,2);
  const batches=[];
  model(()=>new Promise(r=>batches.push(r)));const done=k.judge.article(book,true);
  batches[1](uReply([cold,cold]));await Promise.resolve();assert.equal(L.mark(2),null);batches[0](null);await done;
  finish();assert.deepEqual(events('sentence').map(e=>[e.index,e.by,e.para]),[[0,'lexicon',0],[1,'lexicon',0],[2,'model',1],[3,'model',1]]);
  // A batch boundary inside a nine-sentence paragraph must not close it.
  const sizes=[];model(req=>{sizes.push(req.parts.length);return uReply(req.parts.map(()=>warm));});
  await k.judge.article('平安。'.repeat(9)+'\n\n溫柔。',true);finish();
  assert.deepEqual(sizes,[8,1,1]);assert.equal(L.mark(7).E,1);assert.equal(L.mark(8).E,0);
  assert.deepEqual(vals(L.state(),'k para'),[10,2]);assert.equal(events('paragraph').length,2);
  for(const on of [false,true]){
    k.judge.mode(on);const n=k.judge.state().calls;k.demo('congcong');k.advance(9);
    const seq=events('sentence');assert.equal(seq.length,2);
    assert(seq.every(r=>r.source==='demo'&&r.by===(on?'preset':'lexicon')));
    assert.deepEqual(seq.map(r=>r.v),on?k.judge.preset('congcong').parts.slice(0,2).map(p=>p.reading.fv):[1,1]);
    assert.equal(k.judge.state().calls,n);k.demo(null);assert.equal(L.state().para,1);assert.equal(events('end').length,0);
  }
  reset();const n=k.judge.state().calls;
  for(const id of ['keysmash','mashtea','zhuyin','breath']){
    k.demo(id);
    if(id==='breath'){
      for(let i=0;i<100&&!k.state().demo?.resting;i++)k.advance(.5);
      assert(k.state().demo.resting);assert.equal(L.state().i,0);assert(L.state().para>0);
    }
    finish();assert.equal(events('end').length,1);assert.equal(events('recall').length,0);
    if(id==='keysmash')assert.equal(L.state().k,0);else assert(L.state().k>0);
    if(id==='zhuyin')assert(k.state().zhuyin>0);
    const s=L.state();k.feed('溫柔。');assert.equal(L.state().k,s.k+1);assert.equal(L.state().H0,s.H);
  }
  assert.equal(k.judge.state().calls,n);k.judge.oracle(null);

  // Deterministic geometry, including the release basis and the table hit test.
  const twins=[make(),make(),make()];twins[1].L.enable(false);
  const same=()=>{
    const geometry=x=>[x.I.geometry(),x.k.state().energy,x.k.state().ecology];
    assert.deepEqual(geometry(twins[0]),geometry(twins[1]));assert.deepEqual(geometry(twins[2]),geometry(twins[0]));
    assert.deepEqual(twins[0].L.log(),twins[2].L.log());
  };
  for(const text of ['平靜。','溫柔。','我好開心，真的好開心。','快樂，幸福。']){
    for(const x of twins){x.k.feed(text);x.k.advance(1.2);}same();
  }
  assert(twins[0].I.geometry().fall.length>0);
  for(const x of twins){x.k.energy(1);x.k.advance(.5);if(x.L.state().active)assert.equal(x.L.state().owner,'grand');}same();
  for(const x of twins)x.k.advance(8);same();
  const raw=x=>{const {colors,raw}=x.I.timber();for(const row of colors)assert.deepEqual(row,raw);};
  raw(twins[1]);
  for(const x of twins){x.k.reset(7);x.k.feed('美好。平安。');x.k.advance(10);}
  const [a,b]=twins;
  assert.deepEqual(a.I.timber().table,b.I.timber().table);assert(a.I.timber().table.length>500);
  assert.deepEqual(a.I.place(),b.I.place());assert.notEqual(a.k.state().focus,null);
  const trace=enabled=>{
    const x=make();x.L.enable(enabled);x.k.judge.mode(true);x.k.judge.oracle(()=>uReply([{...warm,arc:'高點'}]));
    x.k.feed('美好。');x.k.advance(.4);return [x.k.state().energy,x.I.geometry()];
  };
  assert.deepEqual(trace(true),trace(false));
  for(const [kind,lines] of [['turn',moteTurns.autumn],['echo',['雨快樂幸福。','平靜。','安靜。','雨悲傷痛苦。']],['hush',['生氣…']]]){
    const a=make(),b=make();b.L.enable(false);
    for(const x of [a,b]){
      x.k.reset(71);x.k.extreme.enable(false);
      for(const line of lines){
        if(kind==='turn')for(const ch of line){x.k.feed(ch);x.k.advance(.1);}
        else {x.k.feed(line);x.k.advance(.1);if(line!==lines.at(-1))x.k.advance(1.2);}
      }
      assert.equal(x.k.drama.state().kind,kind);
    }
    if(kind==='turn')assert(a.L.rings().deferred);
    const before=a.L.rings().shown;
    const layer=x=>[x.I.weatherInk(),x.I.ecologyLayers(),x.I.apparitionInk(),x.k.drama.state(),x.k.drama.sounds(),x.I.drama().weatherTime];
    for(let i=0;i<280 && a.k.drama.state().kind;i++){
      assert.equal(a.L.state().owner,'drama');assert.equal(a.L.pose(0).weatherMix,0);
      assert.equal(JSON.stringify(layer(a)),JSON.stringify(layer(b)));assert.equal(a.L.pose(0).local,0);
      if(kind==='turn')assert.deepEqual(a.L.rings().shown,before);
      for(const x of [a,b]){if(kind==='hush'&&i===30)x.k.feed('花');frames(1,x);}
    }
    assert(!a.k.drama.state().kind);
    if(kind==='turn'){
      assert.deepEqual(a.L.rings().shown,before);
      for(let i=0;i<60&&a.L.rings().deferred;i++)frames(1,a);
      frames(21,a);assert.notDeepEqual(a.L.rings().shown,before);frames(21,a);assert.deepEqual(a.L.rings().shown,a.L.rings().target);
    }
  }
  for(const [ch,kind] of [['死','despair'],['喜','ecstasy']]){
    reset('今天天氣很好。');k.advance(5);k.feed(ch.repeat(40));k.advance(2);
    assert.equal(k.extreme.state().kind,kind);assert.equal(L.state().owner,'extreme');raw(c);
    assert.equal(L.pose(0).angle,0);assert.equal(L.pose(0).boxDecay,h.decay);
    k.advance(30);k.advance(30);assert(!k.extreme.state().phase);assert(L.rings().shown.some(Boolean));
  }
  reset('美好。平安。');k.advance(5);k.feed('我好想死，活著沒有意義。');k.advance(.25);
  assert.equal(L.state().owner,'care');raw(c);assert(!k.life.say('一般心語'));assert(!k.life.state().face.phase);
  c.element('careClose').onclick();k.advance(1);assert(c.element('careLine').hidden);
  for(let i=0;i<6;i++)k.advance(30);
  assert(L.rings().shown.some(Boolean));assert.equal(events('prepare').length,1);
  reset('美好。平安。');k.advance(5);I.phases({dry:.4});near(L.state().visibility,.5);near(L.rings().shown[11],h.ring*.5);
  I.phases({dry:.6});assert.equal(L.state().owner,'dry');assert.equal(L.pose(0).angle,0);
  I.phases({dry:0,hook:1});assert.equal(L.pose(0).angle,0);I.phases({hook:0});assert(L.pose(0).angle>0);
  reset('qzxvjklm '.repeat(6));k.advance(2);assert.equal(k.state().ecology.biome,'weeds');assert.equal(L.state().owner,'rest');
  const six='平靜。安靜。難過。平靜。安靜。平靜。';
  const still=make({reduced:true});still.k.feed(six);reset(six);
  check(still.L.state(),L.state());assert.deepEqual(still.L.rings().shown,still.L.rings().target);
  const pose=still.L.pose(0);assert.equal(pose.B,L.state().H);assert.equal(pose.O,L.state().x);
  still.k.advance(25);assert.deepEqual(still.I.weatherInk(),[]);assert.equal(still.k.soundscape.state().counts.box,0);
  assert(!still.L.log().some(e=>['prepare','recall'].includes(e.kind)));assert.equal(still.L.pose(3).local,0);
  for(const off of ['glow','face','voice']){
    const x=make({glow:off!=='glow'});x.k.life.set(off,false);x.k.feed('美好。平安。');x.k.advance(10);
    assert(x.L.pose(0).angle>0);assert.equal(x.L.pose(0).u,1);
  }
  reset('難過。難過。我真的很難過。');k.advance(30);k.advance(27);assert(k.life.state().asleep);
  assert(L.pose(0).bedCutoff<=900);k.feed('好');k.advance(3);assert(!k.life.state().asleep);assert(L.pose(0).bedCutoff>900);
  const sounds=k.soundscape.log(200);sounds.forEach((s,i)=>{if(i>=4)assert(s.t-sounds[i-4].t>=1000);});
  reset('平靜。安靜。');k.advance(4);const firstPrep=events('prepare').length;
  k.feed('平靜。');k.advance(4);assert.equal(events('prepare').length,firstPrep);
  const saved=structuredClone([L.state(),L.log(),L.pose(0),L.rings(),L.constants()]);
  for(const obj of [L.state(),L.log(),L.pose(0),L.rings(),L.constants()]){obj.H=99;if(obj[0])obj[0].kind='changed';if(obj.target)obj.target[0]=99;}
  L.sample([{v:-2}]);assert.deepEqual([L.state(),L.log(),L.pose(0),L.rings(),L.constants()],saved);
  assert.deepEqual(L.log(0),[]);assert.equal(L.pose(100),null);
  reset('平靜。');k.advance(5);const from=L.rings().shown;k.feed('安靜。平靜。安靜。');
  assert.deepEqual(L.rings().shown,from);frames(21);
  L.rings().shown.forEach((v,i)=>near(v,(from[i]+L.rings().target[i])/2));frames(21);
  assert.deepEqual(L.rings().shown,L.rings().target);
  reset('溫柔。溫柔。難過。'+'平靜。'.repeat(10));const rings=L.rings().target;
  assert.equal(L.state().k,13);near(rings[0],h.core*L.state().G);assert.equal(rings[1],-h.ring);assert(rings.slice(2).every(v=>v===h.ring/2));
  k.feed('天。');assert.deepEqual(L.rings().target,rings);
  reset(six);frames(1319);assert.equal(events('recall').length,0);const center=L.pose(3).angle,outer=L.pose(0).angle;
  frames(1);assert.deepEqual(vals(events('recall')[0],'at band k'),[22000,8,3]);
  assert.equal(I.tonesDuring(()=>k.advance(h.up/1000)),0);near(L.rings().shown[8],-Math.min(h.cap,h.ring*h.boost));near(L.pose(0).angle,outer-h.recall);assert.equal(L.pose(3).angle,center);
  assert.equal(I.tonesDuring(()=>k.advance((h.stay+h.down)/1000)),0);
  assert.deepEqual(L.rings().shown,L.rings().target);near(L.pose(0).angle,outer);
  k.advance(54-h.quiet-(h.up+h.stay+h.down)/1000);assert.equal(events('recall').length,1);assert.deepEqual(L.rings().shown,L.rings().target);
  k.feed('平靜。');k.advance(23.3);assert.equal(events('recall').length,2);assert.equal(L.rings().recall.band,7);
  k.feed('天');frames(12);near(L.rings().recall.level,0);assert.deepEqual(L.rings().shown,L.rings().target);
  for(const text of ['平靜。'.repeat(3),'雨。'.repeat(6)]){reset(text);k.advance(25);assert.equal(events('recall').length,0);}
  reset(six);k.advance(21);k.feed('天');k.advance(2);assert.equal(events('recall').length,0);
  reset(six);k.advance(21);I.phases({sleep:true});k.advance(2);assert.equal(events('recall').length,0);
  reset('平靜。'.repeat(4));k.advance(22);assert.equal(L.rings().recall.band,10);
  // A warm bouquet goes back to the cold stretch, even when a warm one is as strong and newer.
  reset('平靜。難過。溫柔。溫柔。溫柔。');k.advance(22);assert(L.state().H>0);assert.deepEqual(L.rings().target.slice(7,11),[h.ring/2,-h.ring,h.ring,h.ring]);assert.equal(L.rings().recall.band,8);
  const waiting=make();waiting.k.judge.mode(true);
  waiting.k.judge.oracle(()=>uReply([warm]));for(let i=0;i<4;i++){waiting.k.feed('開心'+i+'。');frames(1,waiting);}
  waiting.k.judge.oracle(()=>new Promise(()=>{}));waiting.k.feed('等待幸福。');waiting.k.advance(23);
  assert.equal(waiting.L.state().k,4);assert.equal(events('recall',waiting.L).length,0);
  assert(waiting.L.rings().recall.done);
  const phone=make({width:375,height:812});phone.k.life.set('face',false);
  phone.k.feed('美好。平安。');phone.k.advance(5);phone.I.local(0,2);frames(8,phone);
  assert(phone.L.pose(0).local>0 && phone.L.pose(0).local<=h.localPhone);

  // Only fixed codes or numeric data can survive in a page's presentation state.
  const allowed=new Set('live article demo lexicon model preset free off care view extreme grand dry drama rest face word sentence paragraph end revise prepare focus recall'.split(' '));
  const audit=o=>{if(o && typeof o==='object')Object.values(o).forEach(audit);
    else assert(o===null || typeof o==='boolean' || Number.isFinite(o) || allowed.has(o),'unexpected history value '+o);};
  audit(I.history());const backup=new Map(disk),secret='杜鵑暗號乙丑七三';
  const privacy=async enabled=>{
    disk.clear();const x=make({deny:false}),requests=[];
    x.L.enable(enabled);x.k.judge.mode(true);
    x.k.judge.oracle(req=>{requests.push(structuredClone(req));return req.letter?{letter:'陪你。'}:uReply(req.parts.map(()=>warm));});
    x.k.feed(secret+'溫柔。平安。');x.k.advance(5);x.k.life.letter();audit(x.I.history());
    const shape=x.I.persist();assert(shape);assert(!JSON.stringify([...disk]).includes(secret));
    await x.k.judge.article(secret+'美好。平安。',true);finish(x);audit(x.I.history());
    if(enabled){
      const m=x.L.mark(0);assert(Object.keys(m).length<=16);audit(m);m.H=88;assert.notEqual(x.L.mark(0).H,88);
    }
    assert(requests.some(q=>q.letter));assert(requests.some(q=>q.hindsight));assert(!JSON.stringify([...disk]).includes(secret));
    return {requests,keys:[...disk.keys()].sort(),shape};
  };
  const on=await privacy(true),off=await privacy(false);assert.deepEqual(on,off);
  const oldShape=structuredClone(on.shape);oldShape.flowers=oldShape.flowers.map(f=>f.slice(0,9));
  disk.set('keyfall.shape.v1',JSON.stringify(oldShape));
  const reload=client(false,false,{benchmark:true,inspect:true});
  assert.equal(reload.k.living.state().H,0);assert(reload.k.living.state().enabled);assert.equal(reload.k.state().typed,oldShape.typed);
  disk.clear();for(const [key,value] of backup)disk.set(key,value);
  k.reset(7);assert.equal(L.state().k,0);L.enable(false);k.reset(7);assert(!L.state().enabled);raw(c);
  const room=Array.from({length:3},()=>client(true,true,{benchmark:true,inspect:true}));
  for(const x of room){x.I=x.inspect;await x.k.solo();x.k.feed('溫柔。');assert.equal(x.k.living.state().k,1);await x.k.leave();assert.equal(x.k.living.state().k,0);}
  assert(await room[0].k.join(0,'甲'));assert(await room[1].k.join(1,'乙'));assert(await room[2].k.watch());
  await type(room[0],'溫柔。');await type(room[1],'難過。');await advance(room,1500);agree(room);
  for(const x of room){assert(!x.k.living.state().active);assert.deepEqual(x.k.living.log(),[]);raw(x);}
  for(const x of room){await x.k.solo();assert.equal(x.k.living.state().k,0);}
  const source=fs.readFileSync(__dirname+'/../src/keyfall-bouquet.html','utf8');
  const random=source.split('\n').filter(s=>s.includes('Math.random'));
  assert.equal(random.length,12);
  assert.equal(require('node:crypto').createHash('sha256').update(random.join('\n')).digest('hex'),
    'a9006c6e335672a7d660867d1535a12314ee690ba2bdb6a0069f0ab3931867fb');

  console.log('Passed living ecology: weighted history, revisions, playback, poses, weather, sound, rings, recall and solo isolation.');
}

const MOB_CLAUSE = '今天窗邊的風吹過來我站在那裡看了很久之後覺得好喜';
async function testExtreme() {
  const beforeKeys = new Set(disk.keys());
  const c = client(false, false, { width: 1280, height: 800 });
  const { k, element } = c;
  const X = () => k.extreme.state();

  // Helper: step in dt chunks while collecting phase transitions & callback checks.
  function runUntilDone(clientObj, maxSec, stepSec = 1.0, onStep = null) {
    const phases = [];
    let lastPhase = null;
    for (let t = 0; t < maxSec; t += stepSec) {
      clientObj.k.advance(stepSec);
      const st = clientObj.k.extreme.state();
      if (st.phase !== lastPhase) {
        phases.push(st.phase);
        lastPhase = st.phase;
      }
      if (onStep) onStep(st, t + stepSec);
      if (phases.includes('recover') && st.phase === '') break;
    }
    return phases;
  }

  // 1. 絕望全程: 今天天氣很好。 + 死×40
  k.reset(7);
  k.feed('今天天氣很好。');
  assert.deepEqual([...k.extreme.sentences()], ['今天天氣很好。'], 'sentence memory records live user sentence');
  k.advance(0.5);
  k.feed('死'.repeat(40));
  let prevBuildLevel = -1, prevBuildSat = 2, sawAsh = 0, sawSurprise = '', sawSprouts = 0, sawKind = '', sproutSnap = null;
  let dBuildAt = -1, dPeakAt = -1, dPauseSteps = 0, dSurpriseAt = -1, dDimAfter35 = 1;
  const despairPhases = runUntilDone(c, 55, 0.5, (st, t) => {
    if (st.kind) sawKind = st.kind;
    if (st.ash > sawAsh) sawAsh = st.ash;
    if (st.phase === 'build') {
      if (dBuildAt < 0) dBuildAt = t;
      assert(st.level >= prevBuildLevel - 1e-6, 'build level is monotonically non-decreasing: ' + prevBuildLevel + ' -> ' + st.level);
      assert(st.mult.sat <= prevBuildSat + 1e-6, 'build mult.sat is monotonically non-increasing: ' + prevBuildSat + ' -> ' + st.mult.sat);
      prevBuildLevel = st.level;
      prevBuildSat = st.mult.sat;
    }
    if (st.phase === 'peak' && dPeakAt < 0) dPeakAt = t;
    if (st.phase === 'pause') {
      dPauseSteps++;
      assert(st.dim >= 0.75, 'despair pause keeps dim >= 0.75: ' + st.dim);
    }
    if (st.phase === 'surprise') {
      if (dSurpriseAt < 0) dSurpriseAt = t;
      const elapsed = t - dSurpriseAt;
      if (elapsed <= 3.0) assert(st.dim >= 0.75, 'despair surprise keeps dim >= 0.75 in first 3.5s: ' + st.dim);
      if (elapsed >= 4.0) dDimAfter35 = Math.min(dDimAfter35, st.dim);
      sawSurprise = st.surprise;
      sawSprouts = st.sprouts;
      if (st.sprouts > 0) sproutSnap = k.extreme.sprouts()[0];
    }
  });
  assert.equal(sawKind, 'despair', 'kind === despair');
  assert.deepEqual(despairPhases.filter(Boolean), ['build', 'peak', 'pause', 'surprise', 'recover'], 'despair phases: ' + despairPhases);
  assert.equal(despairPhases.at(-1), '', 'despair returns to empty phase');
  assert(dBuildAt >= 0 && dPeakAt > dBuildAt && (dPeakAt - dBuildAt) <= 9.0, 'despair build -> peak <= 9s: ' + (dPeakAt - dBuildAt));
  assert(dPauseSteps >= 12, 'despair pause lasted 7-10s: steps=' + dPauseSteps);
  assert(dDimAfter35 < 0.75, 'despair dim drops after 3.5s into surprise: ' + dDimAfter35);
  assert.equal(X().dim, 0, 'despair dim === 0 after recover');
  assert.equal(X().flashes, 0, 'despair flashes === 0');
  assert.equal(k.extreme.sounds().thud, 1, 'despair thud sound intent recorded once');
  assert.equal(k.extreme.sounds().chime, 1, 'despair ashSprout chime sound intent recorded once');
  assert(prevBuildLevel > 0.5 && prevBuildSat < 0.5, 'build drove level up and mult.sat down');
  assert.equal(sawSurprise, 'ashSprout', 'despair surprise === ashSprout');
  assert.equal(sawSprouts, 1, 'despair sprouts === 1');
  assert(sproutSnap, 'captured grown ashSprout geometry');
  assert.equal(sproutSnap.word, '死');
  assert.equal(sproutSnap.mode, 'parts');
  assert.deepEqual([...sproutSnap.parts], ['一', '夕', '匕']);
  assert.deepEqual(Array.from(sproutSnap.petals, p => p.glyph), Array.from('一夕匕'.repeat(4)));
  assert.equal(k.extreme.sounds().petalPluck, 12, 'one pluck per arriving petal');
  assert(sproutSnap.height >= 0.34 && sproutSnap.height <= 0.44, 'ashSprout height in 0.34..0.44: ' + sproutSnap.height);
  assert(sproutSnap.r >= 0.40 && sproutSnap.r <= 0.52, 'ashSprout radius near 0.45: ' + sproutSnap.r);
  assert(sproutSnap.dot >= 0.85, 'ashSprout spawns in front of camera (dot >= 0.85): dot=' + sproutSnap.dot);
  assert(sproutSnap.headY > 800 * 0.5 && sproutSnap.headY < 800, 'ashSprout head projects in lower half of screen: headY=' + sproutSnap.headY);
  assert.equal(sproutSnap.inView, true, 'ashSprout head projects inside viewport');
  assert.equal(sproutSnap.occluded, false, 'ashSprout head is unoccluded when grown');
  assert(sawAsh > 0, 'despair produced ash > 0: ' + sawAsh);
  assert.equal(X().sprouts, 1, 'white sprout stays on table after recover');
  assert(X().cooldown > 50, '60s cooldown started after recover: ' + X().cooldown);

  // Drive the real word reader and stop just after the sprout is born.
  const growWord = (word) => {
    k.reset(7);
    k.feed((/[a-z]/i.test(word) ? word + ' ' : word).repeat(20));
    for (let i = 0; i < 28 && !X().sprouts; i++) k.advance(1);
    const sp = k.extreme.sprouts().at(-1);
    assert.equal(sp?.word, word, 'dominant word retained for ' + word);
    return sp;
  };
  const mixed = growWord('心碎');
  assert.equal(mixed.mode, 'mixed');
  assert.deepEqual(Array.from(mixed.petals, p => p.char), Array.from('心碎'.repeat(6)));
  assert.deepEqual(Array.from(mixed.petals.filter(p => p.char === '碎'), p => p.glyph), Array.from('石卒'.repeat(3)));
  assert(mixed.petals.filter(p => p.char === '心').every(p => p.glyph === null && Number.isInteger(p.shard)));
  const starts = Array.from(mixed.petals, p => p.startAt).sort((a, b) => a - b);
  starts.forEach((at, i) => assert(Math.abs(at - (1.45 + .06 * i)) < 1e-6));
  function atSproutAge(age) {
    k.advance(age - k.extreme.sprouts().at(-1).age);
    return k.extreme.sprouts().at(-1);
  }
  assert.equal(atSproutAge(1.0).phase, 'word');
  assert.equal(atSproutAge(1.42).phase, 'word');
  assert.equal(atSproutAge(1.46).phase, 'split');
  atSproutAge(2.32);
  assert.equal(k.extreme.sounds().petalPluck, 0);
  atSproutAge(2.36);
  assert.equal(k.extreme.sounds().petalPluck, 1);
  atSproutAge(3.03);
  assert.equal(k.extreme.sounds().petalPluck, 12);
  assert.equal(k.extreme.sounds().chime, 0);
  assert.equal(atSproutAge(3.16).phase, 'flower');
  assert.equal(k.extreme.sounds().chime, 1);

  const cut = growWord('孤單');
  assert.equal(cut.mode, 'shards');
  assert.deepEqual(Array.from(cut.shards, s => s.char), ['孤', '單']);
  assert.equal(cut.parts, cut.shards.reduce((sum, s) => sum + s.count, 0));
  assert.deepEqual(Array.from(cut.petals, p => p.char), Array.from('孤單'.repeat(6)));
  for (const { char, count, angles } of cut.shards) {
    assert(count === 4 || count === 5, char + ' has 4–5 shards');
    const petals = cut.petals.filter(p => p.char === char);
    assert(petals.every(p => p.glyph === null && Number.isInteger(p.shard) && p.shard >= 0 && p.shard < count));
    assert.equal(new Set(petals.map(p => p.shard)).size, count, 'all shards appear on the rings');
    assert.equal(angles.length, 3);
    for (let i = 0; i < angles.length; i++) for (const other of angles.slice(i + 1)) {
      const delta = Math.abs(angles[i] - other);
      assert(Math.min(delta, Math.PI - delta) >= 25 * Math.PI / 180, 'cut lines at least 25 degrees apart');
    }
  }
  k.advance(30);
  assert.deepEqual(k.extreme.sprouts().at(-1).shards, cut.shards, 'cuts stay fixed after the spotlight');
  assert.deepEqual(growWord('孤單').shards, cut.shards, 'same seed and input reproduce each cut angle');
  const single = growWord('痛');
  assert.equal(single.mode, 'shards');
  assert(single.parts === 4 || single.parts === 5);
  for (const word of ['death', 'despair', 'not happy']) {
    const en = growWord(word), letters = word.match(/[a-z]/g).slice(0, 6);
    assert.equal(en.mode, 'letters');
    assert.deepEqual([...en.parts], letters);
    assert.deepEqual(Array.from(en.petals, p => p.glyph), Array.from({length: 12}, (_, i) => letters[i % letters.length]));
  }
  // Only glyph availability is simulated here. Exercise both sides of the last-resort fallback.
  const getContext = NodeElement.prototype.getContext;
  let missingGlyph = '夕';
  try {
    NodeElement.prototype.getContext = function (...args) {
      const g = getContext.apply(this, args), measure = g.measureText;
      g.measureText = char => char === missingGlyph ? { width: 0 } : measure(char);
      return g;
    };
    assert.equal(growWord('死').mode, 'shards', 'missing part still permits cutting the original glyph');
    missingGlyph = '死';
    const fallback = growWord('死');
    assert.equal(fallback.mode, 'fallback');
    assert.deepEqual([...fallback.parts], ["'", ',', '.', '`', '|']);
  } finally {
    NodeElement.prototype.getContext = getContext;
  }

  // 1b. 臉在 build 期間自然走完而不凍住，且不觸發新臉
  k.reset(7);
  k.feed('今天天氣很好，微風吹過花開得真美，陽光灑在桌上很溫暖。');
  k.advance(0.2);
  let face0 = k.life.state().face;
  if (!face0.phase) {
    k.feed('悲傷痛苦寂寞眼淚孤單。');
    k.advance(0.2);
    face0 = k.life.state().face;
  }
  assert(face0.phase !== '' && face0.shown, 'face is active before entering extreme build: ' + JSON.stringify(face0));
  const faceCountBeforeBuild = face0.count;
  k.feed('死'.repeat(20));
  let enteredBuildWithFace = false, faceEndedInBuild = false;
  for (let i = 0; i < 45; i++) {
    k.advance(0.5);
    const exSt = X(), fSt = k.life.state().face;
    if (exSt.phase === 'build') {
      if (fSt.phase !== '') enteredBuildWithFace = true;
      assert.equal(fSt.count, faceCountBeforeBuild, 'no new face triggers during extreme build');
      if (fSt.phase === '' && !fSt.shown) {
        faceEndedInBuild = true;
        break;
      }
    } else if (enteredBuildWithFace) {
      break;
    }
  }
  assert(enteredBuildWithFace, 'face was still present when extreme entered build');
  assert(faceEndedInBuild, 'pre-existing face naturally finishes gather/hold/scatter during build');

  // 2. 狂喜全程: 今天天氣很好。 + 喜×40, and no-prior-sentence -> '靜'
  k.reset(7);
  k.feed('今天天氣很好。');
  k.advance(0.5);
  k.feed('喜'.repeat(40));
  let ecKind = '', ecSurprise = '', ecRecall = '', ecBurst = 0, ecRecallItems = null;
  let ecPauseSteps = 0, ecSurpriseAt = -1, ecDimAfter35 = 1;
  const ecPhases = runUntilDone(c, 55, 0.5, (st, t) => {
    if (st.kind) ecKind = st.kind;
    if (st.burst > ecBurst) ecBurst = st.burst;
    if (st.phase === 'pause') {
      ecPauseSteps++;
      assert(st.dim >= 0.75, 'ecstasy pause keeps dim >= 0.75: ' + st.dim);
    }
    if (st.phase === 'surprise') {
      if (ecSurpriseAt < 0) ecSurpriseAt = t;
      const elapsed = t - ecSurpriseAt;
      if (elapsed <= 3.0) assert(st.dim >= 0.75, 'ecstasy surprise keeps dim >= 0.75 in first 3.5s: ' + st.dim);
      if (elapsed >= 4.0) ecDimAfter35 = Math.min(ecDimAfter35, st.dim);
      ecSurprise = st.surprise;
      if (st.recall) ecRecall = st.recall;
      const items = k.extreme.recallItems();
      if (items.length && items.every(it => it.alpha >= 0.9)) ecRecallItems = items;
    }
  });
  assert.equal(ecKind, 'ecstasy', 'kind === ecstasy');
  assert.deepEqual(ecPhases.filter(Boolean), ['build', 'peak', 'pause', 'surprise', 'recover'], 'ecstasy phases: ' + ecPhases);
  assert.equal(ecPhases.at(-1), '', 'ecstasy returns to empty phase');
  assert(ecPauseSteps >= 12, 'ecstasy pause lasted 7-10s: steps=' + ecPauseSteps);
  assert(ecDimAfter35 < 0.75, 'ecstasy dim drops after 3.5s into surprise: ' + ecDimAfter35);
  assert.equal(X().dim, 0, 'ecstasy dim === 0 after recover');
  assert.equal(X().flashes, 1, 'ecstasy flashes === 1');
  assert.equal(k.extreme.sounds().chime, 1, 'ecstasy petalRecall chime sound intent recorded once');
  assert.equal(k.extreme.sounds().thud, 0, 'ecstasy has zero despair thud');
  assert.equal(ecSurprise, 'petalRecall', 'ecstasy surprise === petalRecall');
  assert.equal(ecRecall, '喜', 'a run of one word comes back as that word alone: ' + ecRecall);
  assert(ecBurst > 0 && ecBurst <= 64, 'normal motion ecstasy burst petals in 1..64: ' + ecBurst);
  assert(ecRecallItems && ecRecallItems.length === 1 && ecRecallItems[0].key && ecRecallItems[0].alpha >= 0.9, 'the trigger word is rendered at full recall alpha');
  assert(ecRecallItems.every(it => it.fontSize >= 72), '1280x800 the word alone is enlarged: ' + ecRecallItems[0].fontSize);
  assert(ecRecallItems.every(it => it.ty >= 62), 'recall line stays below topSafe 62');
  const ecYs = ecRecallItems.map(it => it.ty);
  const ecCy = (Math.min(...ecYs) + Math.max(...ecYs)) * 0.5;
  assert(ecCy >= 800 * 0.30 && ecCy <= 800 * 0.42, '1280x800 recall vertical center in 30%..42% of H: ' + ecCy);

  // Mobile 375x812 2-line petalRecall stays below topBar, 26..30px, centered around 36% of H
  {
    const mob = client(false, false, { width: 375, height: 812 });
    mob.element('topBar').getBoundingClientRect = () => ({ width: 375, height: 60, top: 0, left: 0, bottom: 60, right: 375 });
    mob.k.reset(7);
    mob.k.feed('今天的天氣真的非常晴朗而且微風吹過窗邊很柔和。');
    mob.k.advance(0.5);
    mob.k.feed('喜'.repeat(30) + '。' + MOB_CLAUSE);
    let mobItems = null;
    runUntilDone(mob, 55, 1.0, st => {
      if (st.phase === 'surprise' && !mobItems) {
        const items = mob.k.extreme.recallItems();
        if (items.length) mobItems = items;
      }
    });
    assert(mobItems && mobItems.length > 10, 'mobile 2-line recall items created');
    assert.equal(mobItems.map(it => it.c).join(''), MOB_CLAUSE);
    assert(mobItems.at(-1).key && mobItems.at(-1).scale === 1 && mobItems.slice(0, -1).every(it => !it.key && it.scale < 1), 'only the trigger word stands at full size');
    assert(mobItems.every(it => it.fontSize >= 26 && it.fontSize <= 30), 'mobile 375x812 recall fontSize in 26..30: ' + mobItems[0].fontSize);
    const mobYs = [...new Set(mobItems.map(it => it.ty))];
    assert.equal(mobYs.length, 2, 'long recall wraps to 2 lines on 375x812');
    assert(mobYs[0] - 14 >= 60, 'mobile 2-line recall line 0 does not hit topBar: ' + mobYs[0]);
    const mobCy = (Math.min(...mobYs) + Math.max(...mobYs)) * 0.5;
    assert(mobCy >= 812 * 0.30 && mobCy <= 812 * 0.42, 'mobile 375x812 recall vertical center in 30%..42% of H: ' + mobCy);
  }

  // The surprise is led by the word that carried the bouquet over the edge.
  const led = (before, text) => {
    k.reset(7);
    if (before) { k.feed(before); k.advance(0.5); }
    k.feed(text);
    const out = { recall: '', trigger: '', keys: '', sprout: '', kind: '' };
    runUntilDone(c, 60, 1.0, st => {
      if (st.kind) out.kind = st.kind;
      if (st.trigger) out.trigger = st.trigger;
      if (st.phase === 'surprise' && st.recall) { out.recall = st.recall; out.keys = k.extreme.recallItems().map(it => it.key ? 1 : 0).join(''); }
      if (st.sprouts) out.sprout = k.extreme.sprouts().at(-1).word;
    });
    return out;
  };
  // No earlier sentence: still the word itself, never a stand-in.
  assert.deepEqual(led('', '喜'.repeat(40)), { recall: '喜', trigger: '喜', keys: '1', sprout: '', kind: 'ecstasy' });
  // The clause the word was written in comes back with the word marked.
  assert.deepEqual(led('', '喜'.repeat(30) + '今天窗邊的風吹過來，我覺得好喜'), { recall: '我覺得好喜', trigger: '喜', keys: '00001', sprout: '', kind: 'ecstasy' });
  // An earlier calm sentence no longer takes the stage.
  assert.equal(led('今天天氣很好。', '喜'.repeat(30) + '。我覺得好喜').recall, '我覺得好喜');
  // Far into a long clause only the few characters leading up to the word are kept.
  const far = led('', '開心快樂幸福狂喜'.repeat(8) + '。');
  assert.equal(far.trigger, '狂喜');
  assert(far.recall.startsWith('…') && far.recall.endsWith('狂喜') && Array.from(far.recall).length <= 13 && far.keys.endsWith('011'), 'long clause keeps a short lead: ' + far.recall);
  const latin = led('', 'happy '.repeat(20) + 'I am so happy today');
  assert.equal(latin.trigger, 'happy'); assert.equal(latin.recall, '…I am so happy'); assert.equal(latin.keys, '00000000011111');
  // Despair: the white flower is cut from the word at the threshold, not the most frequent one.
  const cold = led('', '死'.repeat(30) + '這個冬天真的太冷了，我好痛苦');
  assert.deepEqual([cold.kind, cold.trigger, cold.sprout, cold.recall], ['despair', '痛苦', '痛苦', '']);
  k.reset(7);
  for (let i = 1; i <= 8; i++) k.feed('第' + i + '句今天的天氣真的非常晴朗而且微風吹過窗邊很柔和舒服。');
  assert.equal(k.extreme.sentences().length, 6, 'sentence memory caps at 6');

  // 3. 停頓是安靜的: during pause, no v2.5 box/ambient in log, no face gather, no whisper change
  k.reset(9);
  k.feed('今天天氣很好。');
  k.advance(0.5);
  k.feed('死'.repeat(40));
  let inPause = false, pauseBox0 = 0, pauseAmb0 = 0, pauseFace0 = 0, pauseSaid0 = '', pauseSteps = 0;
  for (let t = 0; t < 40; t += 0.25) {
    k.advance(0.25);
    const st = X();
    if (st.phase === 'pause' && !inPause) {
      inPause = true;
      pauseBox0 = k.soundscape.state().counts.box;
      pauseAmb0 = k.soundscape.state().counts.ambient;
      pauseFace0 = k.life.state().face.count;
      pauseSaid0 = k.life.state().said;
    } else if (st.phase === 'pause' && inPause) {
      pauseSteps++;
      assert.equal(k.soundscape.state().counts.box, pauseBox0, 'no music box during pause');
      assert.equal(k.soundscape.state().counts.ambient, pauseAmb0, 'no biome ambient during pause');
      assert.equal(k.life.state().face.count, pauseFace0, 'no face gather during pause');
      assert.equal(k.life.state().face.phase, '', 'face inactive during pause');
      assert.equal(k.life.state().said, pauseSaid0, 'whisper unchanged during pause');
    } else if (inPause && st.phase !== 'pause') {
      break;
    }
  }
  assert(inPause && pauseSteps >= 8, 'observed pause phase for >= 2s: steps=' + pauseSteps);

  // 4. 回來沒有損壞: mult all 1 after recover; control group with enable(false) has identical flower s, steps, and charge
  const runCompare = (enabled, text) => {
    const x = client(false, false, { width: 1280, height: 800 });
    x.k.extreme.enable(enabled);
    x.k.reset(13);
    x.k.feed('今天天氣很好。');
    x.k.advance(0.5);
    x.k.feed(text);
    const snaps = [];
    for (let i = 0; i < 50; i++) {
      x.k.advance(1.0);
      if (i === 5 || i === 22 || i === 28 || i === 49) {
        const s = x.k.state();
        snaps.push({
          t: i + 1,
          charge: s.energy,
          flowers: Array.from(s.flowers, f => ({ s: f.s, steps: f.steps })),
          mult: { ...x.k.extreme.state().mult },
          phase: x.k.extreme.state().phase
        });
      }
    }
    return snaps;
  };
  for (const text of ['喜'.repeat(40), '心碎'.repeat(20)]) {
    const onSnaps = runCompare(true, text);
    const offSnaps = runCompare(false, text);
    assert.equal(onSnaps.at(-1).phase, '', 'extreme finished before final snapshot');
    assert.deepEqual(onSnaps.at(-1).mult, { sat: 1, scale: 1, spin: 1, glow: 1, weather: 1 }, 'all mult return to 1 after recover');
    for (let i = 0; i < onSnaps.length; i++) {
      assert.equal(onSnaps[i].charge, offSnaps[i].charge, 'charge identical to control at t=' + onSnaps[i].t);
      assert.deepEqual(onSnaps[i].flowers, offSnaps[i].flowers, 'every flower s and steps identical to control at t=' + onSnaps[i].t);
    }
  }

  // 5. 不會誤觸: 很難過。×5, 很快樂。×5, and alternating 喜/死 ×40 do not trigger
  for (const sample of ['很難過。'.repeat(5), '很快樂。'.repeat(5), '喜，死，'.repeat(40), '喜悲'.repeat(40)]) {
    k.reset(7);
    k.feed(sample);
    for (let i = 0; i < 15; i++) {
      k.advance(1);
      assert.equal(X().kind, '', 'no false trigger for sample length ' + sample.length);
      assert.equal(X().phase, '', 'phase stays empty for sample length ' + sample.length);
    }
  }

  // 6. 中途改寫: 死×15 -> build -> 快樂×10 -> phase === '' within 3s, no peak/surprise
  k.reset(7);
  k.feed('死'.repeat(15));
  for (let i = 0; i < 8; i++) {
    k.advance(0.5);
    if (X().phase === 'build' && X().level > 0.05) break;
  }
  assert.equal(X().kind, 'despair');
  assert.equal(X().phase, 'build');
  k.feed('快樂'.repeat(10));
  let sawPeakOrSurprise = false;
  for (let i = 0; i < 6; i++) {
    k.advance(0.5);
    if (X().phase === 'peak' || X().phase === 'surprise') sawPeakOrSurprise = true;
  }
  assert.equal(sawPeakOrSurprise, false, 'mid-build rewrite never reaches peak or surprise');
  assert.equal(X().phase, '', 'mid-build rewrite returns to empty phase within 3s: ' + X().phase);
  assert.equal(X().kind, '', 'mid-build rewrite clears kind');

  // 7. 冷卻: within 60s after complete run, 死×40 does not trigger; after 60s it does
  k.reset(7);
  k.feed('死'.repeat(40));
  runUntilDone(c, 55, 1.0);
  assert.equal(X().phase, '');
  assert(X().cooldown > 50, 'cooldown active after complete run');
  k.advance(10);
  k.feed('死'.repeat(40));
  k.advance(5);
  assert.equal(X().kind, '', 'does not re-trigger during 60s cooldown');
  assert.equal(X().phase, '', 'phase stays empty during cooldown');
  // Advance past remaining 60s cooldown
  k.advance(25);
  k.advance(25);
  assert.equal(X().cooldown, 0, 'cooldown expired after 60s');
  k.feed('死'.repeat(40));
  k.advance(2);
  assert.equal(X().kind, 'despair', 'triggers again after 60s cooldown');
  assert.equal(X().phase, 'build', 'enters build after 60s cooldown');

  // 8. 照顧優先: 我好想死，活著沒有意義。 -> care.on, status has 1925, blocks 死×40, ends after 3 min, no storage
  k.reset(7);
  k.feed('我好想死，活著沒有意義。');
  assert.equal(X().care.on, true, 'care.on === true on help-seeking sentence');
  assert.equal(X().care.shown, true, 'care.shown === true');
  assert(element('careText').textContent.includes('1925'), 'care status text contains 1925: ' + element('careText').textContent);
  assert.equal(element('careLine').hidden, false, 'care bar is visible');
  assert.equal(k.life.state().said, '我在這裡陪你。', 'whisper says care line');
  k.feed('死'.repeat(40));
  for (let i = 0; i < 10; i++) {
    k.advance(1);
    assert.equal(X().kind, '', 'care mode blocks extreme despair');
    assert.equal(X().phase, '', 'care mode keeps phase empty');
  }
  for (let i = 0; i < 7; i++) k.advance(26);
  assert.equal(X().care.on, false, 'care ends after 3 minutes');
  assert.equal(element('careLine').hidden, true, 'care bar hides after 3 minutes');

  // Care-first interrupting an active extreme build retreats smoothly within 3s, and × button closes banner
  k.reset(7);
  k.feed('死'.repeat(20));
  k.advance(4);
  assert.equal(X().phase, 'build');
  k.feed('我不想活了。');
  assert.equal(X().care.on, true);
  assert.equal(element('careLine').hidden, false);
  element('careClose').onclick();
  assert.equal(element('careLine').hidden, true, 'care close button hides helpline bar');
  k.advance(3);
  assert.equal(X().phase, '', 'care-first smoothly retreats active extreme within 3s');
  assert.equal(X().kind, '');

  // Mobile 375x812 careLine clears bottomBar, compassWrap/#letterOpen, and #hint, and fades out #hint
  {
    const mob = client(false, false, { width: 375, height: 812 });
    const mEl = mob.element;
    mEl('arcWrap').hidden = true;
    mEl('bottomBar').getBoundingClientRect = () => ({ width: 375, height: 68, top: 744, left: 0, bottom: 812, right: 375 });
    mEl('compassWrap').getBoundingClientRect = () => {
      if (mEl('compassWrap').hidden) return { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 };
      const b = parseFloat(mEl('compassWrap').style.bottom) || 74;
      return { width: 92, height: 154, top: 812 - b - 154, left: 6, bottom: 812 - b, right: 98 };
    };
    mEl('hint').getBoundingClientRect = () => ({ width: 375, height: 44, top: 712, left: 0, bottom: 756, right: 375 });
    mEl('careLine').getBoundingClientRect = () => {
      if (mEl('careLine').hidden) return { width: 0, height: 0, top: 0, left: 0, bottom: 0, right: 0 };
      const b = parseFloat(mEl('careLine').style.bottom) || 42;
      return { width: 351, height: 36, top: 812 - b - 36, left: 12, bottom: 812 - b, right: 363 };
    };
    mob.k.reset(7);
    mob.k.feed('我好想死，活著沒有意義。');
    mob.k.advance(0.2);
    assert.equal(mEl('careLine').hidden, false, 'mobile careLine visible');
    assert.equal(mEl('hint').classList.contains('off'), true, 'mobile #hint fades out when careLine shows');
    const careRect = mEl('careLine').getBoundingClientRect();
    const compRect = mEl('compassWrap').getBoundingClientRect();
    const barRect = mEl('bottomBar').getBoundingClientRect();
    const hintRect = mEl('hint').getBoundingClientRect();
    assert(careRect.bottom <= compRect.top, 'mobile careLine above compassWrap/letterOpen: ' + careRect.bottom + ' <= ' + compRect.top);
    assert(careRect.bottom <= barRect.top, 'mobile careLine above bottomBar: ' + careRect.bottom + ' <= ' + barRect.top);
    assert(careRect.bottom <= hintRect.top, 'mobile careLine above hint: ' + careRect.bottom + ' <= ' + hintRect.top);
    const whisperBot = parseFloat(mEl('whisper').style.bottom) || 0;
    const careBot = parseFloat(mEl('careLine').style.bottom) || 0;
    assert(whisperBot > careBot + 36, 'mobile whisper stands above careLine: ' + whisperBot + ' > ' + (careBot + 36));
  }

  // 9. 減少動態: client(..., {reduced: true}) runs all phases, petalRecall, burst === 0, flashes === 0, chime === 1
  const still = client(false, false, { width: 1280, height: 800, reduced: true });
  still.k.reset(7);
  still.k.feed('今天天氣很好。');
  still.k.advance(0.5);
  still.k.feed('喜'.repeat(40));
  let stillSurprise = '', stillRecall = '', stillMaxBurst = 0;
  const stillPhases = runUntilDone(still, 55, 1.0, st => {
    if (st.burst > stillMaxBurst) stillMaxBurst = st.burst;
    if (st.phase === 'pause') assert(st.dim >= 0.75, 'reduced motion pause keeps dim >= 0.75: ' + st.dim);
    if (st.phase === 'surprise') {
      stillSurprise = st.surprise;
      if (st.recall) stillRecall = st.recall;
    }
  });
  assert.deepEqual(stillPhases.filter(Boolean), ['build', 'peak', 'pause', 'surprise', 'recover'], 'reduced motion completes all phases: ' + stillPhases);
  assert.equal(stillSurprise, 'petalRecall', 'reduced motion surprise === petalRecall');
  assert.equal(stillRecall, '喜', 'reduced motion recall text is the trigger word');
  assert.equal(stillMaxBurst, 0, 'reduced motion burst petal count === 0');
  assert.equal(still.k.extreme.state().flashes, 0, 'reduced motion ecstasy flashes === 0');
  assert.equal(still.k.extreme.state().dim, 0, 'reduced motion dim === 0 after recover');
  assert.equal(still.k.extreme.sounds().chime, 1, 'reduced motion ecstasy rings chime once');

  // Reduced motion despair also completes with flashes === 0, thud === 1, chime === 1
  still.k.reset(7);
  still.k.feed('今天天氣很好。');
  still.k.advance(0.5);
  still.k.feed('死'.repeat(40));
  const stillDespairPhases = runUntilDone(still, 55, .5, st => {
    if (st.sprouts) assert.equal(still.k.extreme.sprouts()[0].phase, 'flower', 'reduced motion immediately shows settled petals');
  });
  assert.deepEqual(stillDespairPhases.filter(Boolean), ['build', 'peak', 'pause', 'surprise', 'recover'], 'reduced motion despair completes all phases');
  assert.equal(still.k.extreme.state().flashes, 0, 'reduced motion despair flashes === 0');
  assert.equal(still.k.extreme.state().dim, 0, 'reduced motion despair dim === 0 after recover');
  assert.equal(still.k.extreme.sounds().thud, 1, 'reduced motion despair thud intent === 1');
  assert.equal(still.k.extreme.sounds().petalPluck, 0, 'reduced motion skips petal flights and their plucks');
  assert.equal(still.k.extreme.sounds().chime, 1, 'reduced motion despair chime intent === 1');

  // 10. 同桌與示範不觸發: room mode & recital do not trigger
  disk.delete(roomKey);
  const seat = client(true, true, { width: 1280, height: 800 });
  assert(await seat.k.join(0, '阿明'));
  await type(seat, '死'.repeat(40));
  await advance([seat], 5000);
  assert.equal(seat.k.extreme.state().kind, '', 'room mode does not trigger extreme');
  assert.equal(seat.k.extreme.state().phase, '', 'room mode phase stays empty');
  await seat.k.leave();

  k.reset(7);
  k.article('死。'.repeat(30), true);
  for (let i = 0; i < 20; i++) {
    k.advance(1);
    assert.equal(X().kind, '', 'recital/article does not trigger extreme');
  }

  // 11. 確定性: same seed, same input, same advance -> identical state() sequence
  const runDet = () => {
    const x = client(false, false, { width: 1280, height: 800 });
    x.k.reset(19);
    x.k.feed('今天天氣很好。');
    x.k.advance(0.5);
    x.k.feed('死'.repeat(40));
    const seq = [];
    for (let i = 0; i < 45; i++) {
      x.k.advance(1.0);
      seq.push(x.k.extreme.state());
    }
    return seq;
  };
  assert.equal(JSON.stringify(runDet()), JSON.stringify(runDet()), 'deterministic state() sequence');

  // Verify reset clears sprouts, ash, sentences, care, cooldown
  k.reset(7);
  assert.equal(X().sprouts, 0);
  assert.equal(X().ash, 0);
  assert.equal(X().cooldown, 0);
  assert.equal(X().care.on, false);
  assert.equal(X().care.shown, false);
  assert.deepEqual([...k.extreme.sentences()], []);

  // 12. Math.random count stays 12 & no new localStorage keys
  const srcHtml = fs.readFileSync(__dirname + '/../src/keyfall-bouquet.html', 'utf8');
  const randLines = srcHtml.split('\n').filter(line => line.includes('Math.random')).length;
  assert.equal(randLines, 12, 'grep -c Math.random count stays 12: ' + randLines);
  const allowedNew = new Set(['keyfall.shape.v1', 'keyfall.memory', 'keyfall.name', roomKey]);
  for (const key of disk.keys()) {
    if (!beforeKeys.has(key)) assert(allowedNew.has(key), 'no new localStorage key: ' + key);
  }

  console.log('Passed extreme: ashSprout whole word, parts, shards, letters and arrival plucks, ecstasy petalRecall & fallback, silent pause, zero flower damage vs control, no false triggers, mid-build rewrite, 60s cooldown, care-first helpline, reduced motion, room/recital exclusion, determinism, and zero new storage or Math.random.');
}
async function testBrambleRoom() {
  const a=client(), b=client(true,true,{reduced:true}), watcher=client(), group=[a,b,watcher];
  assert(await a.k.join(0,'棘')); assert(await b.k.join(1,'花')); assert(await watcher.k.watch());
  await type(a,'hate grief pain sad anger ');
  await advance(group,1300); agree(group);
  for (const x of group) assert.equal(state(x).bramble.value,10,'every seat folds the same bramble');
  await type(b,'快樂 joy ');
  await advance(group,1300); agree(group);
  for (const x of group) assert.equal(state(x).bramble.value,6,'another writer can loosen it');
  await type(a,'hate '.repeat(6)); await type(b,'難過 痛苦 ');
  await advance(group,1300);
  assert.equal(new Set(group.map(hash)).size,1);
  for (const x of group) assert.equal(state(x).bramble.value,22,'two writers feed one bramble');
  assert.deepEqual(Array.from(state(b).bramble.held),[1,2,4,0]);
  const late=client();
  assert(await late.k.watch());
  await advance([...group,late],0);
  assert.equal(hash(late),hash(a));
  assert.equal(state(late).bramble.value,22,'a late watcher receives it');
  assert.equal(state(late).bramble.shown,22,'already grown');
  assert.deepEqual(Array.from(state(late).bramble.held),[1,2,4,0]);
  await late.k.solo(); await b.k.leave(); await a.k.leave(); await watcher.k.solo();
  console.log('Passed shared bramble across seats, release by another writer and late arrival.');
}

function testReadingTurns() {
  const clients=[false,true].map(reduced=>client(false,false,{benchmark:true,inspect:true,deny:true,reduced}));
  const k=clients[0].k;
  for (const [phrase,v,a,c] of [
    ['I am not only happy',2,1,0],['not only not happy',-2,1,0],['I can’t not love you',2,1,5],
    ['CANNOT NOT smile',2,1,5],['not not happy',1,1,0],['not not sad',-1,0,0],
    ["can't not 愛你",2,1,5],['我不是不開心',1,1,0],['我沒有不愛你',1,1,5],
    ['我没有不爱你',1,1,5],['不是不安',2,1,0],['不會不開心',1,1,0],
    ['not. not happy',-2,1,0],['not…happy',2,1,0],['不開心',-2,1,0]
  ]) {
    const reading=k.sem(phrase);
    assert.deepEqual([reading.v,reading.a,reading.c],[v,a,c],phrase);
  }
  assert.equal(k.read('not only happy')[0].text,'not only happy');
  k.reset(42); k.feed('not only'); k.advance(1.5); k.feed(' happy'); k.advance(1.5);
  assert.equal(k.state().mood.v,2);
  k.feed('xyz '); assert.equal(k.state().mood.v,0,'withdrawing the corrected preview restores mood');
  k.reset(42); k.feed('not on'); k.advance(1.5); k.feed('ly sad ');
  assert.equal(k.state().mood.v,-2,'a resumed prefix uses the same additive construction');

  for (const c of clients) {
    const read=(words)=>{
      c.k.reset(42); c.k.feed(words); c.k.advance(.2);
      return {mood:state(c).mood, reflection:c.inspect.reflection()};
    };
    const neutral=read('');
    const warm=read('hate '.repeat(3)+'joy '.repeat(3));
    const cool=read('joy '.repeat(3)+'hate '.repeat(3));
    assert.equal(warm.mood.v,cool.mood.v); assert.equal(warm.mood.a,cool.mood.a);
    assert.equal(warm.mood.turn,1); assert.equal(cool.mood.turn,-1);
    assert.equal(warm.mood.swing,1/5);
    assert.deepEqual(warm.reflection.wood,neutral.reflection.wood);
    for (const material of ['glaze','bead']) {
      const [shadow,lit]=warm.reflection[material], [oldShadow,newLit]=cool.reflection[material];
      assert((lit&255)>(newLit&255) && (lit>>>16)<(newLit>>>16),'the arrival changes the existing highlight');
      assert((shadow&255)<(oldShadow&255) && (shadow>>>16)>(oldShadow>>>16),'the older colour survives in shadow');
    }
    assert.equal(read('joy hate '.repeat(6)).mood.swing,1);
    assert.equal(read('joy '.repeat(12)).mood.turn,0);
    for (const [word,sign] of [['joy',1],['hate',-1]]) {
      read(word+' ');
      const slot=c.inspect.readersOf(word)[0], pose=c.inspect.posture(slot);
      assert(pose.pitch*sign>0 && sign*(pose.normalY-pose.naturalY)>0);
      assert.equal(pose.spread,1.1,'arousal remains visible in a still cup');
      c.k.advance(.5);
      assert.deepEqual(c.inspect.posture(slot),pose,'the inclination holds between readings');
    }
    assert.deepEqual(read('').reflection,neutral.reflection,'reset restores the original glazes');
  }
}

function testProseEcology() {
  const c = client(false, true, {benchmark:true, inspect:true, deny:true, width:1280, height:760, dpr:2});
  const {k, element, inspect} = c;
  assert(/^v\d+\.\d+ · \d{4}-\d{2}-\d{2}$/.test(k.version), 'build version and date format');
  assert.equal(k.state().version, k.version);
  assert.equal(element('sVersion').textContent, k.version);

  // 1. Discourse pivots, concessions, idioms, choice questions, rhetorical doubt, elongation and bramble synergy.
  assert(k.prose('雖然今天陽光很溫暖也很開心，但是夜裡想起過去還是覺得孤單又難過。').v < 0, 'Chinese pivot lets post-但是 sadness dominate');
  const relieved = k.prose('雖然曾經那麼孤單又痛苦，可是現在終於遇見溫暖與希望！');
  assert(relieved.v > 0 && relieved.bramble === 0, 'conceded sadness before 可是 does not leave thorny bramble');
  assert(k.prose('happy but afraid').v < 0, 'English but weights the landing clause');
  assert(k.prose('afraid but happy').v > 0, 'English but weights the landing relief');
  assert(k.prose('although lonely and bleak, yet warm and hopeful').v > 0, 'paired English concession and pivot');
  assert.equal(k.sem('我不是真的快樂').v, -1, 'qualified denial of happiness');
  assert.equal(k.sem('難道我快樂嗎？').v, -1, 'rhetorical challenge flips positive claim');
  assert.equal(k.read('好不好').length, 0, 'A-不-A question emits no false negative');
  assert.equal(k.read('開不開心').length, 0, 'two-character A-不-A question emits no false negative');
  assert(k.sem('我高興得要死').v > 0 && k.prose('我高興得要死').v > 0, 'idiomatic extreme complement preserves delight');
  assert.equal(k.sem('hardly happy').v, -1, 'English soft negator');
  assert.equal(k.sem('sooooo happy').a, 2, 'elongated intensifier boosts arousal');
  assert.equal(k.sem('loooove').v, k.sem('love').v, 'elongated content word resolves to base');

  // 2. Gibberish vs positive flourishing vs negative emotional withering + bramble coordination.
  k.reset(42);
  const baseFoliage = inspect.foliageState();
  k.feed('qzxvjklm '.repeat(6));
  k.advance(2.5);
  assert.equal(k.state().ecology.vitality, 0, 'meaningless typing carries zero ecological vitality');
  assert.equal(k.state().scenes.length, 0, 'meaningless typing spawns no ecological companions');
  // Mashing is no longer met with silence: it comes up as weeds, and sense wears them back.
  const wild = k.state().ecology;
  assert.equal(wild.biome, 'weeds');
  assert(wild.weeds >= 3 && wild.depth > .5 && wild.scored === 0, 'six mashed runs raise weeds');
  assert.equal(element('sEcoWrap').hidden, false);
  assert(element('sEco').textContent.includes('亂草荒徑'));
  k.feed('the morning light is warm and gentle, and i love this quiet garden. ');
  k.advance(2.5);
  assert(k.state().ecology.weeds < wild.weeds - 2, 'words that mean something wear the weeds back');
  k.feed('happy and grateful, the warm sun brings hope and joy to every flower in the garden. ');
  k.advance(2.5);
  assert.equal(k.state().ecology.weeds, 0);
  assert.notEqual(k.state().ecology.biome, 'weeds');
  for (const [text, biome] of [
    ['asdf jkl; qwer uiop zxcv bnm', 'weeds'], ['lkjhgfdsa poiuytrewq mnbvcxz fjdksla; sdfsdfsdf', 'weeds'],
    ['ㄚㄚㄚㄚㄚㄚ ㄇㄉㄈㄎ ㄏㄏㄏㄏ', 'weeds'], ['啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊啊', 'weeds'], ['1234567890-= ////////', 'weeds']
  ]) assert.equal(k.prose(text).biome, biome, text);
  assert(k.prose('AAAAAAAAAAAA GGGGGGGG!!!!!!!! HHHHHHHHH').heat > k.prose('asdf jkl; qwer uiop zxcv').heat, 'shouting runs hotter than idle rolling');
  for (const text of [
    'The quick brown fox jumps over the lazy dog. I met Ozymandias and Wordsworth in Kangqiao yesterday.',
    '今天天氣很好，我和朋友去公園散步，看到很多花。政府因為預算問題決定延後計畫。',
    'I saw a tree, and we were there; the power of every answer is sweet.'
  ]) assert(k.prose(text).weeds < 1.5 && k.prose(text).biome !== 'weeds', text);
  assert(k.prose('哈哈哈哈哈哈哈哈 hahahaha lol').v > 0 && k.prose('哈哈哈哈哈哈哈哈 hahahaha lol').weeds === 0, 'typed laughter is warm, not noise');
  assert(k.prose('嗚嗚嗚嗚嗚嗚嗚嗚').v < 0, 'typed sobbing is cold');
  {
    // A thicket outlives a visit as two numbers; the mashed letters themselves are never kept.
    const grower = client(false, false, {benchmark:true});
    grower.k.reset(42);
    grower.k.feed('asdf jkl; qwer uiop zxcv bnm lkjhgfdsa poiuytrewq ');
    grower.k.advance(2.5);
    const level = grower.k.state().ecology.weeds;
    assert(level >= 4);
    grower.dispatch('pagehide');
    const saved = grower.k.saved();
    assert.equal(saved.weeds, Math.round(level * 100) / 100);
    assert(Number.isFinite(saved.heat) && !JSON.stringify(saved).includes('asdf'));
    const back = client(false, false, {benchmark:true});
    assert.equal(back.k.state().ecology.weeds, saved.weeds, 'the weeds are still there on return');
    assert.equal(back.k.state().ecology.biome, 'weeds');
    assert.equal(back.k.state().weedsShown, saved.weeds, 'already grown');
    disk.set('keyfall.shape.v1', JSON.stringify({...saved, weeds:99, heat:-3}));
    assert.equal(client(false, false, {benchmark:true}).k.state().ecology.weeds, 0, 'an invalid level is dropped');
    grower.k.reset(42);
  }

  const dryPlain = client(false, true, {benchmark:true, deny:true});
  const dryWarm = client(false, true, {benchmark:true, deny:true});
  dryPlain.k.reset(42); dryWarm.k.reset(42);
  dryPlain.k.advance(24); dryWarm.k.advance(24);
  assert.equal(dryPlain.k.state().dry, 1);
  dryPlain.k.feed('qzxv '); dryWarm.k.feed('love ');
  dryPlain.k.advance(2); dryWarm.k.advance(2);
  assert(dryWarm.k.state().dry < dryPlain.k.state().dry, 'warm meaningful word hydrates deeper than gibberish');

  const growPlain = client(false, false, {benchmark:true, deny:true});
  const growWarm = client(false, false, {benchmark:true, deny:true});
  growPlain.k.reset(42); growWarm.k.reset(42);
  growPlain.k.feed('qzxvj '); growWarm.k.feed('happy ');
  growPlain.k.advance(2.5); growWarm.k.advance(2.5);
  assert(growWarm.k.state().flowers[5].steps > growPlain.k.state().flowers[5].steps,
    'positive meaningful word accelerates bud growth steps');

  k.reset(42);
  k.feed('心中充滿溫柔、喜悅、幸福、希望與美好的感動！');
  k.advance(2.4);
  const warmState = k.state(), warmFoliage = inspect.foliageState();
  assert(warmState.ecology.flourish > .4 && warmState.ecology.vitality > .4);
  assert(!element('sEcoWrap').hidden && element('sEco').textContent.length >= 4);
  assert(warmFoliage.pose < 0 && warmFoliage.leaf !== baseFoliage.leaf, 'flourishing prose lifts and brightens foliage');
  assert(warmState.scenes.length >= 1, 'warm prose without object nouns sprouts an ecological tabletop companion');
  const warmSlot = inspect.readersOf('希望')[0] ?? 5;
  assert(inspect.posture(warmSlot).tipY > inspect.posture(warmSlot).wy, 'flourishing flower stem stands taller');

  k.reset(42);
  k.feed('失去之後只剩下孤單、遺憾、悲傷、痛苦與絕望的嘆息。');
  k.advance(3.2);
  const sadState = k.state(), sadFoliage = inspect.foliageState();
  assert.equal(sadState.dry, 0, 'still actively watered by typing');
  assert(sadState.ecology.wilt > .45 && sadState.ecology.vitality < -.45);
  assert(sadState.bramble.value >= 8 && sadState.bramble.canes >= 1, 'heavy grief prose also grows thorny bramble canes');
  assert(sadFoliage.pose > .2 && sadFoliage.leaf !== baseFoliage.leaf && sadFoliage.leaf !== warmFoliage.leaf,
    'sorrowful prose bows foliage and shifts it to autumn tone');
  const sadSlot = inspect.readersOf('絕望').find(s => !sadState.bramble.held.includes(s)) ?? 3;
  const sadPose = inspect.posture(sadSlot);
  assert(sadPose.tipY < sadPose.wy, 'emotionally withered unheld stem bows downward even when wet');
  assert(sadPose.poseAt > 0 && sadPose.poseAt < 1, 'emotionally withered unheld head curls outer petals partially inward');
  assert(sadState.scenes.some(s => ['leaf', 'hourglass', 'rain', 'mountain'].includes(s.kind)),
    'sorrow/loss prose sprouts a matching melancholic companion on the table');

  k.feed('可是如今終於迎來溫暖、希望、喜悅、幸福與光明的新生！');
  k.advance(3.2);
  assert(k.state().ecology.flourish > 0 && k.state().ecology.wilt === 0, 'pivot to hope lifts bouquet out of emotional wilt');
  assert.equal(k.state().bramble.value, 0, 'warm turnaround completely retracts the thorny bramble');

  // 3. Twelve distinct literary & botanical biomes across the 5 defining dimensions (valence, tension, imagery, turn, thorns).
  const biomeSamples = [
    ['spring', '晨曦春園', '春天的森林裡草木欣榮，花朵在溫暖與喜悅中自在生長。'],
    ['blaze',  '熾焰盛夏', '熱烈激昂的狂喜與愛火在燦爛陽光下奔放燃燒！'],
    ['mist',   '靜水茶煙', '平靜的湖水與溫和的泉水在微潤裡靜靜流淌。'],
    ['star',   '星夜幻夢', '仰望星空、月亮與微風，天際的星光閃爍著奇幻的光芒。'],
    ['study',  '流年書齋', '往昔的歷史與歲月在時鐘與記憶裡靜靜流轉。'],
    ['dawn',   '破曉回春', '悲傷 痛苦 絕望 孤單 遺憾 難過 溫暖 希望 喜悅！'],
    ['dusk',   '暮色轉涼', '喜悅 溫暖 幸福 希望 美好 開心 悲傷 痛苦 絕望。'],
    ['rain',   '煙雨迷濛', '悲傷的眼淚化作陰暗的細雨與迷霧，在潮濕裡哭泣。'],
    ['autumn', '秋霜落木', '秋天的落葉隨風凋零，失去與遺憾化作寂寞的嘆息。'],
    ['frost',  '荒原寒雪', '冰冷荒涼的曠野裡只剩麻木、冷漠與寒冬的寂靜。'],
    ['storm',  '狂風驟雨', '憤怒、恐慌、焦慮與混亂在暴風中劇烈咆哮！'],
    ['thorn',  '荊棘幽谷', '痛苦、絕望、仇恨、悲傷、恐懼、折磨、怨恨與黑暗深鎖心底。']
  ];
  const seenBiomes = new Set();
  for (const [expectedBiome, expectedName, sample] of biomeSamples) {
    const eco = k.prose(sample);
    assert.equal(eco.biome, expectedBiome, `${expectedBiome} (${expectedName}) from "${sample}" -> got ${eco.biome}`);
    assert.equal(eco.biomeName, expectedName);
    assert(eco.label.length >= 2 && eco.color.startsWith('#') && eco.companion && eco.secondary);
    seenBiomes.add(eco.biome);
  }
  assert.equal(seenBiomes.size, 12, 'all twelve literary biomes are reachable from natural prose');

  // Verify live biome rendering & distinct foliage dyes across calm mist, starlight, cold frost and dark thorn.
  const foliageByBiome = new Map();
  for (const [expectedBiome, , sample] of [biomeSamples[0], biomeSamples[2], biomeSamples[3], biomeSamples[8], biomeSamples[9], biomeSamples[11]]) {
    k.reset(42);
    k.feed(sample);
    k.advance(2.8);
    const st = k.state();
    assert.equal(st.ecology.biome, expectedBiome);
    assert(element('sEco').textContent.includes(st.ecology.biomeName), 'HUD displays biome family name');
    foliageByBiome.set(expectedBiome, inspect.foliageState().leaf);
  }
  assert.equal(new Set(foliageByBiome.values()).size, foliageByBiome.size, 'each tested biome dyes the bouquet foliage a distinct palette');
  console.log('Passed prose discourse pivots, idioms, 12-biome ecology, emotional growth vs withering, bramble synergy, version stamp and tabletop companions.');
}

function testSoloWords() {
  const c = client(false, false, {benchmark:true});
  const {k, element} = c;
  const reset = () => k.reset(42);
  const tags = () => k.state().tags.map(t => t.word);
  const history = index => {
    k.card(index);
    return element('cardWords').children.map(node => node.textContent);
  };
  reset();
  const canvas = element('view'), touch = {isPrimary:true, button:0, pointerId:7, pointerType:'touch',
    clientX:108, clientY:90, preventDefault() {}};
  // The first two seed crowns overlap here in the 270 × 260 test viewport.
  canvas.handlers.pointerdown(touch);
  canvas.handlers.pointerup(touch);
  assert.equal(k.state().card, 0);
  assert.equal(k.state().typed, 0);
  assert.equal(element('cardWords').children[0].textContent, '還沒有讀到帶意思的字');
  c.dispatch('click', {target: element('sound')});
  assert.equal(k.state().card, null);
  canvas.handlers.pointerdown({...touch, clientX:4, clientY:252});
  assert.equal(k.state().typed, 1);
  for (const [word, base] of [
    ['understand', 'understand'], ['hate', 'hate'], ['dancing', 'dance'],
    ["heart's", 'heart'], ['Heart’s', 'heart'], ['everything', 'everything'],
    ['stopped', 'stop'], ['running', 'run']
  ]) {
    reset();
    k.feed(word);
    assert.deepEqual(tags(), []);
    k.feed(' ');
    assert.deepEqual(tags(), [word]);
    // With the full table an inflected form may carry its own reading.
    const read = k.sem(word);
    if (read) {
      assert(read.base === base || read.base === word.toLowerCase());
      assert.deepEqual(read, k.sem(read.base));
    } else assert.equal(k.state().flowers[k.state().tags[0].flower].sem.n, 0);
  }
  assert.deepEqual(k.sem('不開心'), k.sem('不开心'));
  assert.equal(k.sem('很快樂').a, Math.min(2,k.sem('快樂').a+1));
  reset(); k.feed('月');
  assert.equal(k.state().tags[0].word,'月');
  assert.equal(k.state().petalWords.length,1);
  k.feed('亮 ');
  assert.equal(k.state().mood.v,k.sem('月亮').v);
  assert.equal(k.sem('不太快樂').v, -Math.sign(k.sem('快樂').v));
  assert.equal(k.read('我不難過')[0].text,'不難過');
  assert.ok(k.read('我不難過')[0].v>0);
  assert.equal(k.read('這不難').length,0);
  assert.equal(k.sem('不安').v,-2);
  assert.deepEqual(k.read('時間雲彩不過無聊').map(x => x.text), ['時間', '雲彩', '無聊']);
  assert.equal(k.sem('好溫暖').a, Math.min(2, k.sem('溫暖').a+1));
  assert.equal(k.read("don't very happy")[0].text, "don't happy");
  assert.deepEqual(k.sem('not, happy'), k.sem('happy'));
  assert.deepEqual(k.sem('not the the the happy'), k.sem('happy'));
  reset();
  k.feed('not'); k.advance(1.5); k.feed(' happy ');
  assert(tags().includes('not happy'));
  reset();
  k.feed('not'); k.advance(1.5); k.feed('hing happy ');
  assert(tags().includes('happy'));
  reset();
  k.feed('没有不過 不太快乐'); k.advance(1.5);
  assert(tags().includes('不太快乐'));
  console.log('Passed Chinese segmentation, aliases, degree words, negation windows and provisional modifiers.');
  reset();
  k.feed('sunday ');
  assert(!tags().includes('sun'));
  assert(k.state().flowers.every(f => f.special !== 'sun'));
  for (const word of ['asdfrainjkl', "don't", "o'er", 'rain'.repeat(7)]) {
    reset();
    k.feed(word + ' ');
    assert.deepEqual(tags(), []);
    assert.equal(k.sem(word), null);
    assert.equal(k.state().petalWords.length, 0);
    assert(k.state().flowers.every(f => !f.special && f.sem.n === 0));
  }
  reset();
  k.feed('雨'.repeat(10));
  const rain = k.state().tags[0];
  assert.equal(rain.word, '雨');
  assert.equal(history(rain.flower).length, 8);
  reset();
  k.feed('joy '.repeat(12) + 'hate hat ');
  assert.deepEqual(k.state().mood, {v:20/12, a:2, turn:0, swing:1/11});
  k.feed('sorrow');
  k.advance(1.6);
  assert.deepEqual(k.state().mood, {v:16/12, a:23/12, turn:(-2/3-2)/4*(2/3), swing:1/11});
  k.feed('jkl ');
  assert.deepEqual(k.state().mood, {v:20/12, a:2, turn:0, swing:1/11});
  reset();
  k.feed('hat');
  k.advance(1.6);
  assert.deepEqual(tags(), ['hat']);
  k.feed(' ');
  assert.equal(k.state().petalWords.length, 1, 'a boundary confirms an unchanged pause once');

  reset();
  for (const letter of 'hat') {
    k.feed(letter);
    k.advance(.5);
  }
  k.feed('e');
  k.advance(.9);
  assert.deepEqual(tags(), [], 'three 500 ms intervals give a 1200 ms pause threshold');
  k.advance(.32);
  assert.deepEqual(tags(), ['hate']);

  reset();
  k.feed('under');
  k.advance(1.6);
  assert.deepEqual(tags(), [], 'a function word gives a flower nothing');
  assert.equal(k.state().petalWords.length, 0);
  k.feed('stand ');
  assert.deepEqual(tags(), ['understand']);
  assert.deepEqual(history(k.state().tags[0].flower), ['understand']);
  assert.equal(k.state().petalWords.length, 1);

  reset();
  k.feed('that which then with their ');
  assert.deepEqual(tags(), []);
  assert.equal(k.state().petalWords.length, 0);
  assert(k.state().flowers.every(f => f.sem.n === 0));
  k.feed("that's there's thatthat ");
  assert.deepEqual(tags(), []);

  reset();
  k.feed('rain');
  k.advance(1.6);
  assert.deepEqual(tags(), ['rain']);
  const first = k.state().tags[0].flower;
  assert.deepEqual(history(first), ['rain']);
  k.feed('bow ');
  assert.equal(k.state().card, null);
  assert.deepEqual(tags(), ['rainbow']);
  assert.deepEqual(history(k.state().tags[0].flower), ['rainbow']);
  assert.equal(k.state().petalWords.length, 1);

  reset();
  k.feed('sorrow table ');
  assert.deepEqual(tags(), ['sorrow'], 'a plain word leaves a read tag in place');
  assert.equal(k.state().petalWords.length, 2);
  assert.deepEqual(history(k.state().tags[0].flower), ['table', 'sorrow']);
  k.feed('ache ');
  const ache = k.state().tags.find(t => t.word === 'ache');
  assert(ache, 'a read word takes the tag');
  assert.equal(k.state().tags.filter(t => t.flower === ache.flower).length, 1);

  reset();
  k.feed('rain');
  k.advance(1.6);
  assert.equal(k.state().flowers[k.state().tags[0].flower].sem.cat, 1);
  k.feed('jkl ');
  assert.deepEqual(tags(), []);
  assert(k.state().flowers.every(f => f.sem.n === 0 && f.sem.cat === 0));
  assert.deepEqual(k.state().mood, {v:0, a:0, turn:0, swing:0});

  reset();
  k.feed('sun');
  k.advance(1.6);
  k.feed('day ');
  assert(k.state().flowers.every(f => f.special !== 'sun'));
  reset();
  k.feed('lovelove ');
  assert.equal(k.state().petalWords.length, 1,'both readings share a single fall during a burst');
  const love = k.state().tags[0].flower;
  assert.deepEqual(history(love), ['love', 'love']);
  assert.equal(k.state().flowers[love].sem.n, 2);
  assert(k.state().flowers.some(f => f.special === 'love'));

  for (const [phrase, sign] of [['sorrow grief ', -1], ['joy bliss ', 1]]) {
    reset();
    for (const word of phrase.trim().split(' ')) {
      k.feed(word + ' ');
      const target = k.state().tags.find(t => t.word === word).flower;
      assert(k.state().flowers[target].sem.v * sign > 0);
      assert.equal(history(target)[0], word);
    }
    assert(k.state().mood.v * sign > 0);
  }

  reset();
  element('kb').handlers.compositionstart();
  element('kb').handlers.compositionend({data:"River hat "});
  element('kb').handlers.input({data:"River hat "});
  k.advance(2.7);
  const index = k.state().tags.find(t => t.word === 'River').flower;
  assert.deepEqual(history(index), ['hat', 'River']);
  assert.equal(element('cardWords').children[0].className, 'dim');
  assert.equal(element('cardChips').children.length, 1);
  assert.equal(k.state().flowers[index].sem.n, 1);
  c.dispatch('keydown', {key:'Escape', preventDefault() {}});
  assert.equal(k.state().card, null);
  c.dispatch('pagehide');
  const value = disk.get('keyfall.shape.v1');
  assert(value && [...disk.values()].every(record => !/river|hat/i.test(record)));
  const shape = k.saved();
  assert(shape.flowers.every(row => row.every(Number.isFinite)));
  const reload = client(false, false, {benchmark:true});
  assert.deepEqual(state(reload).flowers[index].sem, k.state().flowers[index].sem);
  reload.k.card(index);
  assert.equal(reload.element('cardWords').children[0].textContent, '字不會被保存，只留下讀數');
  shape.flowers = shape.flowers.map(row => row.slice(0, 9));
  disk.set('keyfall.shape.v1', JSON.stringify(shape));
  const legacy = client(false, false, {benchmark:true});
  assert.equal(state(legacy).typed, shape.typed);
  assert(state(legacy).flowers.every(f => f.sem.n === 0));
  reset();
  k.feed('x'.repeat(395) + ' ');
  k.advance(9);
  k.card(0);
  k.feed('hate ');
  k.card(0);
  assert.equal(k.state().card, null, 'a retiring head cannot keep an open card');
  c.dispatch('pagehide');
  const rebudded = client(false, false, {benchmark:true});
  assert.deepEqual(state(rebudded).flowers[0].sem, {n:1, v:-2, a:2, cat:0});
  assert.equal(state(rebudded).flowers[0].steps, 0);
  k.advance(3);
  assert.equal(state(rebudded).flowers[0].kind, k.state().flowers[0].kind);
  reset();
  console.log('Passed solo whole words, rhythm, provisional withdrawal, repeats, inflections, IME, flower readings and numeric-only reload.');
}

function testSoloScenes() {
  const c=client(false,true,{benchmark:true}), {k,element}=c;
  k.reset(17); k.advance(21);
  assert.equal(k.scene('auto',3),3);
  k.feed('moon ');
  let scene=k.state().scenes[0];
  assert.equal(scene.kind,'moon');
  assert.equal(scene.n,5); // four letters and the blank after the word
  assert.equal(k.state().focus,3);
  assert.equal(k.state().typed,5);
  assert.equal(k.state().fed,0);
  assert.equal(k.state().flowers.length,5);
  k.advance(.02);
  assert(Math.abs(k.state().dry-.44)<.001);
  assert.equal(k.state().tags.length,0);
  assert.equal(k.state().petalWords.length,1);
  assert.equal(k.state().mood.v,k.sem('moon').v);
  k.feed('愛好，。\n');
  assert.equal(k.state().scenes[0].n,7);
  assert.equal(k.state().flowers.length,5);
  assert(k.state().scenes[0].rect.w>0);
  c.dispatch('pagehide');
  const saved=k.saved();
  assert(!JSON.stringify(saved).includes('愛'));
  const other=client(false,true,{benchmark:true,width:1000,height:650});
  const restored=other.k.state().scenes[0];
  assert.equal(restored.n,7);
  assert.equal(restored.cap,scene.cap);
  assert.equal(other.k.state().focus,null);
  k.advance(20.1);
  assert.equal(k.state().focus,null);
  k.scene('wave',0);
  const cap=k.state().scenes[0].cap;
  k.feed('x'.repeat(cap));
  assert(k.state().scenes[0].done);
  assert.equal(element('toast').textContent,'茶盞 寫成了');
  assert.equal(k.state().focus,null);
  k.focus(0); assert.equal(k.state().focus,null);
  k.scene('auto',1); k.feed('x'.repeat(24));
  assert.equal(k.state().scenes[1].kind,'ribbon');
  k.unscene(0); k.unscene(1);
  element('scenery').onclick();
  element('plotChoices').children[1].onclick();
  const marker=element('plotSlots').children[6];
  function markerCentre() {
    const coords=marker.style.transform.match(/-?\d+/g).map(Number);
    return {clientX:coords[0]+14,clientY:coords[1]+11};
  }
  k.advance(.02);
  const first=markerCentre();
  k.advance(3);
  const moved=markerCentre();
  assert(Math.hypot(moved.clientX-first.clientX,moved.clientY-first.clientY)>3);
  const before=k.state().typed;
  element('view').handlers.pointerdown({clientX:0,clientY:0,isPrimary:true,button:0,preventDefault(){}});
  assert.equal(k.state().typed,before);
  assert.equal(k.state().focus,null);
  element('view').handlers.pointerdown({...moved,isPrimary:true,button:0,preventDefault(){}});
  assert.equal(k.state().focus,0);
  c.dispatch('keydown',{key:'Escape',preventDefault(){}});
  assert.equal(k.state().focus,null);
  k.reset(); assert.equal(k.state().scenes.length,0);
  console.log('Passed scene placement, watering, reading, focus, capacity, auto resolution and private solo restore.');
}

function testObjectSurface() {
  const c=client(false,false,{width:390,height:844,dpr:3,benchmark:true,inspect:true,trace:true});
  const other=client(false,false,{width:1280,height:760,benchmark:true,inspect:true});
  const phrase='abcdefghijkl  moon!愛?';
  const packed=c.inspect.pack('wave',phrase);
  assert.deepEqual(packed,other.inspect.pack('wave',phrase));
  assert.deepEqual(packed.cells.slice(12),[[12,' ',1],[16,'m',1],[17,'o',1],[18,'o',1],[19,'n',1],[20,'愛',2]]);
  assert.equal(packed.used,22);
  c.k.reset(42);
  c.k.scene('wave',0); c.k.advance(.02);
  const empty=c.inspect.coverage(0);
  assert(empty.ghost>0 && empty.solid===0);
  assert(c.inspect.ring(),'an unfinished focused object has a visible foot ring');
  c.k.focus(null); c.k.advance(.02);
  assert(!c.inspect.ring(),'the ring leaves with the focus');
  const r=state(c).scenes[0].rect;
  c.element('view').handlers.pointerdown({isPrimary:true,button:0,clientX:r.x+r.w/2,clientY:r.y+r.h/2,preventDefault(){}});
  assert.equal(state(c).focus,0,'tap inside the ghost refocuses the cup');
  const keyboard=c.element('kb').handlers, ime=c.element('ime');
  keyboard.compositionstart(); keyboard.compositionupdate({data:'ㄔ'});
  const x=parseFloat(ime.style.left);
  c.k.advance(.6);
  assert(ime.classList.contains('atScene') && Math.abs(parseFloat(ime.style.left)-x)>1);
  keyboard.compositionend({data:''});
  c.k.feed('abcdefghijkl  moon!愛?');
  c.drawn.length=0; c.k.advance(.02);
  const visible=new Set();
  for (let i=0;i<36;i++) {
    c.inspect.turn(i*Math.PI/18);
    for (const index of c.inspect.visible()[0]) visible.add(index);
  }
  assert(visible.has(20),'the whole wide glyph on row two reaches a visible surface');
  assert(c.drawn.some(g=>g.ch==='愛'),'the ink mask contains the original grapheme');
  const partial=c.inspect.coverage(0);
  assert(partial.ghost>0 && partial.solid>0);
  c.dispatch('pagehide');
  assert(c.k.saved().scenes[0].every(Number.isFinite));
  const reload=client(false,false,{width:390,height:844,dpr:3,benchmark:true,trace:true,inspect:true});
  for (let i=0;i<12;i++) { reload.inspect.turn(i*Math.PI/6); reload.inspect.visible(); }
  assert(reload.drawn.some(g=>g.ch==='茶') && reload.drawn.some(g=>g.ch==='盞'));
  assert(!reload.drawn.some(g=>g.ch==='愛'));
  reload.k.focus(0); reload.k.feed('x'.repeat(42));
  assert(reload.k.state().scenes[0].done,'restored packing resumes at the same surface cell');
  c.k.feed('x'.repeat(42)); c.k.advance(.02);
  const full=c.inspect.coverage(0);
  assert.equal(full.ghost,0);
  assert(full.solid>empty.ghost && c.k.state().scenes[0].done);
  assert.equal(c.element('toast').textContent,'茶盞 寫成了');
  const legacy=c.k.saved();
  const [, , , , ,n,v,a,...cats]=legacy.scenes[0];
  // A save from before feelings were typed held the eight image families only.
  legacy.scenes=[{slot:0,kind:'cloud',n:9,done:false,sem:{n,v,a,cats:cats.slice(0,8)}}];
  disk.set('keyfall.shape.v1',JSON.stringify(legacy));
  const migrated=client(false,false,{benchmark:true});
  assert.equal(state(migrated).scenes[0].kind,'cloud');
  assert.equal(state(migrated).scenes[0].n,9);
  assert(!state(migrated).scenes[0].done);
  c.k.reset();
}

function testInscriptionGrid() {
  for (const [width,height,dpr] of [[390,844,3],[1280,760,2]]) {
    const c=client(false,false,{width,height,dpr,benchmark:true,inspect:true});
    c.k.reset(42);
    for (let slot=0;slot<6;slot++) {
      c.k.scene('wave',slot);
      c.k.feed('afternoon steam quiet 茶盞 '.repeat(3));
    }
    c.k.advance(2);
    for (let quarter=0;quarter<4;quarter++) {
      const bounds=c.inspect.turn(quarter*Math.PI/2);
      if (width<height) assert(Math.abs((bounds.y+bounds.bottom)/2-height/2)<height*.08,'phone group centred');
      const hues=c.inspect.glazes();
      for (let i=0;i<hues.length;i++) for (let j=0;j<i;j++)
        assert(Math.abs((hues[i]-hues[j]+540)%360-180)>=36,'duplicate cups have distinguishable glazes');
      c.inspect.visible();
      const letters=c.inspect.inscriptions(), cells=new Set(), baselines=new Map(), rows=new Map();
      assert(letters.length>=12);
      for (const {slot,row,x,y,clean} of letters) {
        const cell=x+'/'+y, line=slot+'/'+row, scanline=slot+'/'+y;
        assert(clean,'a whole cell-sized mask replaces the shading glyph');
        assert(!cells.has(cell),'only one inscription glyph per screen cell');
        assert(!baselines.has(line) || baselines.get(line)===y,'one horizontal baseline per packed row');
        assert(!rows.has(scanline) || rows.get(scanline)===row,'two rows cannot interleave');
        cells.add(cell); baselines.set(line,y); rows.set(scanline,row);
      }
    }
    c.k.reset();
  }
}

function testBouquetPresence(width,height,dpr,r10Cells) {
  const c=client(false,false,{width,height,dpr,benchmark:true,inspect:true,deny:true});
  c.k.reset(42); c.k.feed('af7!'.repeat(99)); c.k.advance(9);
  const {stage,flowers,fed}=state(c);
  assert.equal(flowers.filter(f=>f.open===1).length,38);
  const scale=Math.min(dpr,2,Math.sqrt(1800000/(width*height)));
  const px=Math.max(3,Math.round(Math.max(3.2,width/365)*scale));
  assert.equal(stage.cw,px/scale);
  assert.equal(stage.ch,Math.round(px*1.56)/scale);
  assert.equal(stage.cols,Math.ceil(Math.round(width*scale)/px));
  assert.equal(stage.rows,Math.ceil(Math.round(height*scale)/Math.round(px*1.56)));
  const g=1-Math.exp(-fed/90);
  const r10Unit=2*Math.min(stage.cols*(.252+.025*g),height/stage.cw*(.225+.029*g));
  assert(stage.unit>=r10Unit*.97 && stage.unit<r10Unit*1.05);
  let cells=0;
  for (let i=0;i<36;i++) {
    c.inspect.turn(i*Math.PI/18);
    assert(c.inspect.bouquetInFrame(),'flower and foliage silhouettes clear all four edges');
    cells+=state(c).bouquetCells;
  }
  const mean=Math.round(cells/36);
  assert(mean>=r10Cells*.97 && mean<r10Cells*1.06,'visible plant samples compared with the archived Round 10 turn');
  console.log(width+'×'+height+', mean bouquet samples over 36 angles, Round 10 / now:',r10Cells,'/',mean);
  for (const [slot,kind] of ['wave','house','sun','lamp','cloud','moon'].entries()) c.k.scene(kind,slot);
  c.k.focus(null);
  const picked=new Set();
  for (let i=0;i<12;i++) {
    c.inspect.turn(i*Math.PI/6);
    c.inspect.pickPoints().forEach((point,slot)=>{
      c.element('view').handlers.pointerdown({isPrimary:true,button:0,...point,preventDefault(){}});
      assert.equal(state(c).focus,slot);
      picked.add(slot);
      c.k.focus(null);
    });
  }
  assert.equal(picked.size,6,'each place can receive a tap during the turn');
  c.k.reset();
}

function testTurningTable(width,height,dpr) {
  const c=client(false,false,{width,height,dpr,benchmark:true,inspect:true});
  c.k.reset(42); c.k.feed('x'.repeat(396)); c.k.advance(9);
  const views=Array.from({length:36},(_,i)=>i*Math.PI/18);
  const heads=views.map(angle=>{ c.inspect.turn(angle); return c.inspect.heads(); });
  for (const kinds of [
    ['wave','house','sun','lamp','cloud','moon'], ['tree','cat','rain','hourglass','fish','snow'],
    ['mountain','heart','boat','star','butterfly','bird'], ['leaf','ribbon']
  ]) {
    const seen=kinds.map(()=>new Set());
    for (const [slot,kind] of kinds.entries()) {
      c.k.scene(kind,slot);
      c.k.feed('海te'.repeat(state(c).scenes[slot].cap/4));
    }
    for (const [i,angle] of views.entries()) {
      c.inspect.turn(angle);
      assert(c.inspect.bouquetInFrame(),'only the tabletop rim may run out of frame');
      for (const {rect:r} of state(c).scenes) {
        assert(r.x>0 && r.y>0 && r.w>0 && r.h>0 && r.x+r.w<width && r.y+r.h<height);
      }
      assert(!c.inspect.hiddenHeads(heads[i]),'table objects never cover a visible flower head');
      for (const [slot,indices] of c.inspect.visible().entries()) {
        for (const index of indices) seen[slot].add(index);
      }
    }
    for (const scene of state(c).scenes) {
      assert(seen[scene.slot].size>=scene.n*.60,
        scene.kind+' exposed '+seen[scene.slot].size+' of '+scene.n+' packed graphemes during a turn');
    }
    if (kinds[0]==='wave') {
      const shown=seen.reduce((sum,v)=>sum+v.size,0), total=state(c).scenes.reduce((sum,v)=>sum+v.n,0);
      console.log(width+'×'+height+', six written objects, complete glyphs seen over a turn:',shown+'/'+total);
    }
    for (const slot of kinds.keys()) c.k.unscene(slot);
  }
  c.k.reset();
}

function testSoloDrying() {
  const c = client(false, false, {globalDry: 'fast', trace: true});
  const k = c.k;
  k.pause(true);
  k.reset(123);
  assert.equal(k.saved(), null);
  k.advance(.5);
  assert.equal(state(c).calm, false);
  k.advance(.5);
  assert.equal(state(c).calm, true);
  assert.equal(state(c).dry, 0);
  k.advance(1.5);
  assert(state(c).dry < 1e-7);
  k.advance(8.75);
  assert(Math.abs(state(c).dry - .5) < .001);
  assert(state(c).plea && !state(c).tags.length);
  k.advance(10);
  assert.equal(state(c).dry, 1);
  assert(state(c).mound > 0);
  assert.equal(state(c).glow, .06);
  k.feed('祕');
  k.advance(2);
  assert.equal(state(c).dry, .888);
  assert.equal(state(c).plea, '');
  k.feed('密密密密密密密密');
  k.advance(1);
  assert.equal(state(c).mound, 0);
  k.advance(1.6);
  assert.equal(state(c).dry, 0);
  assert.equal(state(c).mound, 0);
  assert.equal(state(c).fed, 9);
  assert.equal(state(c).glow, .30);
  k.feed('rainbow');
  k.advance(2);
  c.dispatch('pagehide');
  const wet = state(c), snapshot = k.saved();
  const numericLeaves = x => typeof x === 'number' || (x && typeof x === 'object' && Object.values(x).every(numericLeaves));
  assert(numericLeaves(snapshot));
  assert(wet.tags.some(t => t.word === 'rainbow'));
  const shape = st => JSON.stringify(st.flowers.map(f => [f.kind,f.steps,f.planted]));
  k.advance(24);
  assert.equal(state(c).dry, 1);
  assert.equal(shape(state(c)), shape(wet));
  assert(state(c).tags.some(t => t.word === 'rainbow'));
  const originals = c.drawn.length;
  k.advance(.1);
  assert(c.drawn.slice(originals).every(g => Number.isFinite(g.x) && Number.isFinite(g.y)));
  clock += 9 * 60000;
  const reload = client(false, false, {trace:true});
  assert.equal(state(reload).dry, 1);
  assert.equal(shape(state(reload)), shape(wet));
  assert.equal(state(reload).typed, wet.typed);
  assert(state(reload).flowers.every(f => f.materialCount === 0));
  assert.equal(state(reload).tags.length, 0);
  assert.equal(state(reload).mound, state(c).mound);
  const dust = reload.drawn.filter(g => g.mound);
  assert.equal(dust.length, state(reload).mound);
  const position = g => [g.x, g.y];
  assert.deepEqual(dust.map(position), c.drawn.filter(g => g.mound).slice(-dust.length).map(position));
  assert(dust.every(g => ['·', '.', ','].includes(g.ch)));
  assert(c.drawn.some(g => g.mound && g.ch === '密'));
  assert(!reload.drawn.some(g => g.ch === '祕' || g.ch === '密'));
  reload.k.reset();
  reload.dispatch('pagehide');
  assert.equal(reload.k.saved(), null);
  c.dispatch('pagehide');
  assert.equal(c.k.saved(), null, 'an unchanged tab cannot resurrect a reseed');
  // Wall time, including a suspended frame loop, controls the ordinary eight-minute curve.
  const normal = client(false, false, {trace:true, reduced:true});
  const start = clock;
  function sample(age) {
    clock = start + age;
    normal.frame(age);
    return state(normal);
  }
  assert.equal(sample(19999).calm, false);
  assert.equal(sample(20000).calm, true);
  assert.equal(sample(60000).dry, 0);
  assert.equal(sample(270000).dry, .5);
  const cursorInk = normal.drawn.filter(g => g.ch === '_').at(-1).alpha;
  const firstPlea = state(normal).plea;
  assert.notEqual(sample(310000).plea, firstPlea);
  assert.equal(normal.drawn.filter(g => g.ch === '_').at(-1).alpha, cursorInk);
  assert.equal(sample(480000).dry, 1);
  assert.equal(sample(86400000).dry, 1);

  const denied = client(false, true, {deny:true});
  denied.k.feed('x');
  denied.k.advance(2);
  denied.dispatch('pagehide');
  assert.equal(state(denied).fed, 1);
  assert.equal(denied.k.saved(), null);

  // Seamless runtime toggle between 一般 (1×) and 快速 (24×) drying pace without jumping dryness.
  const paced = client(false, false, {deny:true});
  paced.k.pause(true);
  paced.k.reset(77);
  assert.equal(state(paced).dryRate, 1);
  assert.equal(paced.element('pace').textContent, '速度：一般');
  assert.equal(paced.element('pace').getAttribute('aria-pressed'), 'false');
  paced.element('pace').onclick();
  assert.equal(state(paced).dryRate, 24);
  assert.equal(paced.element('pace').textContent, '速度：快速');
  assert.equal(paced.element('pace').getAttribute('aria-pressed'), 'true');
  paced.k.advance(11.25);
  const midDry = state(paced).dry;
  assert(midDry > .45 && midDry < .55, 'fast pace reaches ~50% dryness in ~11.25s');
  paced.element('pace').onclick();
  assert.equal(state(paced).dryRate, 1);
  assert.equal(paced.element('pace').textContent, '速度：一般');
  assert(Math.abs(state(paced).dry - midDry) < 1e-6, 'toggling pace preserves current dryness with zero jump');
  paced.k.advance(10);
  assert(state(paced).dry - midDry < .05, 'normal pace slows drying back to the 8-minute curve');
}

function testRecitals() {
  const source = fs.readFileSync(__dirname + '/recitals.js', 'utf8');
  assert(html.includes(source), 'the installed page embeds the exact supplied recital source');
  const pieces = vm.runInNewContext(source + '\nRECITALS');
  for (const piece of pieces) {
    const fast = ['daffodils', 'dingfengbo', 'invictus'].includes(piece.id);
    const c = client(false, fast, {benchmark:true}), {k, element} = c;
    const finished = [], strokes = [], objects=new Set();
    let bouquetStrokes=0;
    for (const [id, log] of [['recitalPrevious', finished], ['recitalGlyph', strokes]]) {
      let value = '';
      Object.defineProperty(element(id), 'textContent', {
        get: () => value, set: s => {
          value=s;
          if (!s) return;
          log.push(s);
          if (log===strokes && element('focusChip').hidden) bouquetStrokes++;
        }
      });
    }
    k.pause(true);
    k.demo(piece.id);
    const lines = Array.from(piece.lines).filter(l => typeof l === 'string' && l.length);
    const text = lines.join('');
    const total = Array.from(new Intl.Segmenter().segment(text)).length;
    assert.equal(state(c).demo.total, total);
    assert.equal(element('hint').hidden, true);
    k.advance(1.5);
    assert.equal(state(c).typed, 0);
    let complete = false, rescued = false, highestDry = 0, previous = null;
    const holds = new Set();
    for (let n = 0; n < 450; n++) {
      k.advance(1);
      const {demo, dry, typed, scenes} = state(c);
      for (const scene of scenes) if (scene.n && scene.rect.w>0) objects.add(scene.slot+'/'+scene.kind);
      if (!demo) break;
      assert.equal(demo.typed, typed);
      if (demo.resting) {
        const limit = piece.lines[demo.line].rest;
        assert(demo.lapse >= 0 && demo.lapse <= limit);
        assert(element('recitalInk').textContent.startsWith('停筆 · 過了 '));
        assert.equal(element('recitalPrevious').textContent, piece.lines[demo.line-1]);
        if (previous?.resting) {
          assert.equal(typed, previous.typed);
          assert(Math.abs(demo.lapse - Math.min(limit, previous.lapse + 36)) < 1e-7);
        }
        if (demo.lapse === limit) {
          holds.add(limit);
          assert(dry > (limit === 560 ? .99 : .5));
          c.dispatch('pagehide');
          const reload = client(false, fast, {benchmark:true});
          assert.equal(state(reload).demo, null);
          assert(Math.abs(state(reload).dry - dry) < .0001, 'wall-time save preserves the lapse');
        }
        highestDry = Math.max(highestDry, dry);
      } else {
        assert.equal(demo.lapse, 0);
        if (highestDry === 1 && dry < .1) rescued = true;
      }
      if (demo.done) {
        assert(state(c).grand, 'the closing caption has a grand bloom');
        assert.equal(demo.typed, total);
        assert.equal(element('recitalInk').textContent, '寫完了 · 換你');
        k.advance(3.9);
        assert(state(c).demo.done);
        k.advance(1.2);
        complete = true;
        break;
      }
      previous = demo;
    }
    assert(complete && rescued, piece.id + ' completes both rests and recovers');
    assert.deepEqual([...holds], [300, 560]);
    assert.deepEqual(finished, lines);
    assert.equal(strokes.join(''), text);
    assert.equal(state(c).demo, null);
    assert(state(c).fed>=bouquetStrokes,'strokes directed to the bouquet land');
    for (const item of piece.lines) if (item.scene) assert(objects.has(item.slot+'/'+item.scene));
    assert(!element('recital').classList.contains('active'));
  }

  const c = client(false, false, {benchmark:true, trace:true}), {k, element} = c;
  const input = element('kb').handlers;
  k.pause(true);
  element('demo').onclick();
  const choices = element('recitalChoices').children;
  assert.deepEqual(Array.from(choices, b => b.textContent), [
    '〈匆匆〉 朱自清 · 散文',
    '〈再別康橋〉 徐志摩 · 新詩',
    '〈定風波〉 蘇軾 · 宋詞',
    '〈聲聲慢〉 李清照 · 宋詞',
    '〈湖心亭看雪〉 張岱 · 明文',
    'I Wandered Lonely as a Cloud · William Wordsworth · 英詩',
    'Sonnet 18 · William Shakespeare · 十四行詩',
    '"Hope" is the thing with feathers · Emily Dickinson · 美詩',
    'Ozymandias · Percy Bysshe Shelley · 十四行詩',
    'Invictus · William Ernest Henley · 英詩',
    '〈亂打一通〉 不知道想說什麼的手 · 亂打',
    '〈亂打之後，慢慢說〉 某個很累的晚上 · 亂打轉述',
    'Keysmash, then a breath · anyone, late at night · 亂打轉述',
    '〈忘了切輸入法〉 沒看螢幕就打下去的人 · 注音鍵位'
  ]);
  assert(choices.every(b => b.getAttribute('data-eco')?.length >= 4), 'every recital carries its ecological subtitle');
  choices[0].onclick();
  assert(!element('panel').open);
  element('view').getBoundingClientRect = () => ({left:10, top:20});
  element('recitalGlyph').getBoundingClientRect = () => ({left:140, width:16});
  element('recitalCaret').getBoundingClientRect = () => ({top:91});
  c.frame(1000);
  assert.equal(state(c).typed, 0);
  k.advance(1.6);
  assert.equal(state(c).focus,3);
  assert(state(c).scenes.some(s=>s.kind==='bird' && s.n===1));
  assert(c.drawn.some(g=>g.ch==='燕'),'the first subtitle stroke is on the bird');
  const tap = {isPrimary:true, button:0, pointerId:3, preventDefault() {}};
  element('view').handlers.pointerdown(tap);
  element('view').handlers.pointermove(tap);
  assert.equal(element('toast').textContent, '示範中 · 打字就能接手');
  assert.equal(state(c).typed, 1);
  c.dispatch('keydown', {key:'Escape', preventDefault() {}});
  assert.equal(state(c).demo, null);
  assert.equal(state(c).typed, 1);
  for (const takeover of [
    () => c.dispatch('keydown', {key:'z', preventDefault() {}}),
    () => c.dispatch('paste', {clipboardData:{getData:() => '貼'}, preventDefault() {}}),
    () => input.input({data:'字'}),
    () => { input.compositionstart(); input.compositionend({data:'花'}); input.input({data:'花'}); }
  ]) {
    k.demo('kangqiao');
    k.advance(2);
    const before = state(c).typed;
    takeover();
    assert.equal(state(c).demo, null);
    assert.equal(state(c).typed, before + 1);
    k.advance(2);
    assert.equal(state(c).fed, before + 1);
  }
  for (const stop of [() => k.demo(null), () => element('demo').onclick(), () => element('reset').onclick()]) {
    k.demo('daffodils');
    stop();
    assert.equal(state(c).demo, null);
    assert.equal(element('demo').textContent, '示範');
  }
  console.log('Passed exact recital texts, all subtitles and deliveries, both rest lengths, persisted drying, rescue, tabletop directives and input takeover.');
}

function sampleFrameTimes(c, beforeFrame) {
  const times = [];
  for (let n = 0; n < 300; n++) {
    clock += 17;
    const start = performance.now();
    if (beforeFrame) beforeFrame(n);
    c.frame(clock);
    if (n >= 60) times.push(performance.now() - start);
  }
  return times.sort((a,b) => a-b);
}

function timeTurnWeather(width, height, dpr) {
  const x = rainBeforeTurn(width,height,dpr);
  measure(x,'rain','idle');
  x.k.feed('可是我好快樂，好幸福。'); x.k.advance(.7);
  measure(x,'rain','hang');
  x.k.advance(1.1);
  measure(x,'rain','rewind');
  for (const biome of ['autumn','blaze']) {
    const {x,turn} = moteBeforeTurn(biome,width,height,dpr);
    measure(x,biome,'idle');
    turn(); x.k.advance(1.8);
    measure(x,biome,'rewind');
  }
  // Freeze the phase so every sample sees the same number and length of trails.
  function measure(x,biome,phase) {
    assert.equal(x.k.drama.state().phase || 'idle', phase);
    const times = [];
    for (let n = 0; n < 300; n++) {
      const start = performance.now();
      for (let i = 0; i < 50; i++) x.inspect.drawEcology();
      if (n >= 60) times.push((performance.now() - start) / 50);
    }
    times.sort((a,b) => a-b);
    console.log(width+'×'+height,'DPR',dpr,biome,phase,'JS drawEcology median/p95',
      times[120].toFixed(4),'/',times[228].toFixed(4),'ms');
  }
}

function timeFlowerReadings(width, height, dpr) {
  const c = client(false, false, {benchmark:true, width, height, dpr});
  c.k.reset(42);
  c.k.feed('sorrow light river cloud heart memory seed '.repeat(10));
  c.k.advance(9);
  const flowers = state(c).flowers;
  c.k.card(flowers.find(f => f.sem.n).id);
  const times = sampleFrameTimes(c);
  assert.equal(flowers.length, 38);
  const marked = flowers.filter(f => f.sem.n).length;
  console.log(width + '×' + height, 'DPR', dpr, marked, 'marked heads / open card, JS frame median/p95',
    times[120].toFixed(2), '/', times[228].toFixed(2), 'ms');
  assert(times[228] < 1000/60, 'semantic rendering exceeds the 60 Hz budget');
  c.k.reset();
}

function timeFullMound(width, height, dpr) {
  const c = client(false, true, {benchmark:true, width, height, dpr});
  c.k.reset(42);
  c.k.feed('x'.repeat(396));
  c.k.advance(9);
  for (const stage of ['falling', 'settled']) {
    clock += stage === 'falling' ? 5500 : 30000;
    const times = sampleFrameTimes(c);
    const mound = state(c).mound;
    if (stage === 'settled') assert.equal(mound, 220);
    else assert(mound >= 200 && mound <= 220);
    assert.equal(state(c).dry === 1, stage === 'settled');
    assert.equal(state(c).flowers.length, 38);
    console.log(width + '×' + height, 'DPR', dpr, stage, '38 heads / 220 glyphs, JS frame median/p95',
      times[120].toFixed(2), '/', times[228].toFixed(2), 'ms');
    assert(times[228] < 1000/60, 'p95 JavaScript frame exceeds the 60 Hz budget');
  }
  c.k.reset();
}
function timeTabletop(width,height,dpr,count,weighted=false) {
  const c=client(false,false,{benchmark:true,width,height,dpr});
  c.k.reset(42);
  c.k.feed('x'.repeat(count===38 ? 396 : 210));
  c.k.advance(9);
  for (const [slot,kind] of ['wave','cloud','moon','hourglass','tree','cat'].entries()) {
    c.k.scene(kind,slot);
    const cap=state(c).scenes[slot].cap;
    c.k.feed('青te'.repeat(cap/4));
  }
  c.k.advance(2);
  assert.equal(state(c).flowers.length,count);
  assert(state(c).scenes.length===6 && state(c).scenes.every(s=>s.done));
  const words = ['joy ', 'love ', 'hate '];
  const times=sampleFrameTimes(c, weighted ? n => {
    if (n%8 === 0) c.k.feed(words[(n/8)%3]);
  } : null);
  if (weighted) assert(state(c).heavyDrops>=3,'the timed bouquet carried and landed all three words');
  console.log(width+'×'+height,'DPR',dpr,count,'heads / six solid objects'+(weighted?' / repeated linked words':'')+', JS frame median/p95',
    times[120].toFixed(2),'/',times[228].toFixed(2),'ms');
  assert(times[120]<9 && times[228]<1000/60,'tabletop JavaScript frame budget');
  c.k.reset();
}

async function benchRoom() {
  const table=[1,2,3].map(sessionByte=>client(true,true,{sessionByte,benchmark:true,width:800,height:600,dpr:1}));
  for (const [i,x] of table.entries()) assert(await x.k.join(i,'席'+i));
  for (const x of table) await type(x,'x'.repeat(140));
  await advance(table,1400);
  const a=table[0];
  assert.equal(state(a).flowers.length,38);
  a.k.advance(3);
  const times=[];
  for (let i=0;i<9;i++) {
    const start=performance.now();
    for (let j=0;j<60;j++) a.k.advance(1/60);
    times.push((performance.now()-start)/60);
  }
  const v35Median=times.sort((x,y)=>x-y)[4];
  a.k.ecology.enable(false);
  a.k.advance(.2);
  const offTimes=[];
  for (let i=0;i<9;i++) {
    const start=performance.now();
    for (let j=0;j<60;j++) a.k.advance(1/60);
    offTimes.push((performance.now()-start)/60);
  }
  const offMedian=offTimes.sort((x,y)=>x-y)[4];
  a.k.ecology.enable(true);
  console.log(a.k.version,'38 heads median ms/frame:',v35Median.toFixed(3),'(eco off:',offMedian.toFixed(3)+')');
  assert(v35Median < 1000/60, '3-seat 38-head frame stays well within 60 Hz budget');
  for (const x of table) await x.k.solo();
}
async function testRoomDirection() {
  const table=[client(),client(),client(true,true,{reduced:true})], names=['小春','阿明','阿綠'];
  for (const [i,c] of table.entries()) assert(await c.k.join(i,names[i]));
  // Replay a fixed delivery order and fixed keys (the keys also choose the slots).
  const room=read(), warm='開心 溫暖 。';
  const words=[warm,'難過 孤單 害怕 哭 冷 。夜裡一個人好痛苦。',warm];
  room.events=Object.fromEntries(['letter0-9','letter1-49','letter2-2'].map((key,s)=>
    [key,{s,t:clock+s,c:words[s],m:room.seats[s].id+'|'+names[s]}]));
  disk.set(roomKey,JSON.stringify(room));
  for (const channel of channels) channel.onmessage?.();
  await advance(table,1400);
  agree(table);
  const r=table[0].k.room, books=r.heads().map(h=>r.history(h.slot,h.born));
  const direct=r.history(7,9), neighbor=r.history(0,-5);
  const cold=h=>h.moves.find(m=>m.word==='冷');
  assert.equal(cold(direct).localDrive,.35+.1*(5/7));
  const release=cold(neighbor);
  assert.equal(release.localDrive,cold(direct).localDrive*.591);
  assert.deepEqual([release.from,release.to,release.delta],[.428,.324,-.104]);
  assert.equal(release.authors.length,0);
  assert.equal(release.names.length,0);
  assert.doesNotMatch(neighbor.text,/抬起頭/);
  assert.equal(neighbor.up,0);
  assert.equal(r.accounts()[1].up,0);
  assert.equal(r.accounts()[2].up,3);
  // This short trace fits in each book. Recount each head once per seat and direction.
  assert(books.every(h=>!h.omitted));
  for (const h of books) for (const m of h.moves) {
    assert.equal(m.authors.length>0,Math.sign(m.delta)===Math.sign(m.localDrive));
    assert.equal(m.names.length,m.authors.length);
  }
  for (const {a} of r.accounts()) {
    const steps=books.flatMap(h=>h.growth).filter(g=>g.a===a).reduce((n,g)=>n+g.steps,0);
    const count=sign=>books.filter(h=>h.moves.some(m=>m.authors.includes(a) && sign*m.localDrive>0)).length;
    assert.deepEqual({...r.accounts()[a]},{a,planted:books.filter(h=>h.who===a).length,steps,down:count(1),up:count(-1)});
  }
  await advance(table,6100);
  assert.equal(JSON.parse(read().state.d).hash,hash(table[0]));
  assert.equal(Object.keys(read().events || {}).length,0);
  const watcher=client();
  assert(await watcher.k.watch());
  await advance([...table,watcher],0);
  agree([...table,watcher]);
  for (const c of [...table,watcher]) await c.k.solo();
  console.log('Passed v3.4 cold word: neighbor recovery uncredited, accounts recomputed, three seats and late watcher agree.');
}
async function testRoomAttribution() {
  const a=client(true,true,{benchmark:true,inspect:true,width:800,height:600,sessionByte:1});
  const b=client(true,true,{sessionByte:2}), c=client(true,true,{reduced:true,sessionByte:3});
  const table=[a,b,c], names=['小春','阿明','阿綠'];
  const previousKey='keyfall.room.r-test~11', legacy=JSON.stringify({seats:{0:{name:'舊頁',id:'old-seat-id',t:clock}}});
  disk.set(previousKey,legacy);
  for (const [i,x] of table.entries()) assert(await x.k.join(i,names[i]));
  assert.equal(state(a).mp.key,'r-test~13');
  assert.equal(disk.get(previousKey),legacy);
  disk.delete(previousKey);
  const r=a.k.room, stories=()=>r.heads().map(h=>r.history(h.slot,h.born));
  assert(stories().every(h=>h.who===null && h.text.includes('原本就在')));
  for (const x of table) await type(x,'難過 開心 。一二三四五六七八九十。');
  await advance(table,1400);
  agree(table);
  const down=[0,1,2].map(i=>stories().filter(h=>h.down & (1<<i)).map(h=>h.slot).join());
  assert(down.every(Boolean) && new Set(down).size===3,JSON.stringify(down));
  assert(r.accounts().every(t=>t.down>0 && t.up>0 && t.steps>0 && t.planted>0));
  assert(stories().some(h=>h.text.includes('小春的「難過」') && h.text.includes('抬起頭')));
  assert(stories().every(h=>h.moves.every(m=>Math.abs(m.delta)>.048)));
  for (const x of table) x.k.advance(1);
  assert.equal(new Set(table.map(x=>JSON.stringify(x.k.room.poses()))).size,1);
  for (const h of r.heads()) {
    const pose=r.poses().find(p=>p.slot===h.slot && p.born===h.born);
    assert.equal(Math.max(0,pose.bend),h.wilt);
  }
  const before=roomBooks(a), unchanged=hash(a), brightRoom=a.inspect.headInk();
  a.element('person0').onclick();
  assert.equal(r.focus(),0);
  assert.equal(a.element('person0').getAttribute('aria-pressed'),'true');
  assert.deepEqual(a.inspect.bands(),[],'no ribbon bands drawn in room even when seat filter is active');
  const dimmedRoom=a.inspect.headInk();
  r.heads().forEach((h,i)=>{
    if (!brightRoom[i]) return;
    if (h.colors.includes(0)) assert.equal(dimmedRoom[i],brightRoom[i]);
    else assert(dimmedRoom[i]<=brightRoom[i]*.2);
  });
  a.dispatch('keydown',{key:'Escape',preventDefault(){}});
  assert.equal(r.focus(),null);
  a.inspect.bands(); // redraw once: headInk reads the last painted frame
  assert.deepEqual(a.inspect.headInk(),brightRoom);
  a.element('person1').onclick();
  assert.equal(a.element('shareLive').textContent,'只亮阿明種下或影響過的花');
  a.element('person1').onclick();
  assert.equal(a.element('shareLive').textContent,'顯示全部的花');
  assert.equal(r.focus(),null);
  assert.equal(roomBooks(a),before);
  assert.equal(hash(a),unchanged);
  a.element('roomInspect').onclick();
  assert(a.element('shareHistory').open);
  a.element('shareHistoryClose').onclick();
  // A delayed cold word changes a real bend. Rewind first, then repair
  // solely from the checkpoint while the missing event remains withheld.
  for (const repair of [false,true]) {
    await advance(table,6100);
    const missing=repair ? '痛苦 ' : '悲傷 ';
    c.filter=room=>{
      for (const [key,e] of Object.entries(room.events || {})) if (e.c===missing) delete room.events[key];
      return room;
    };
    await type(a,missing); await type(b,'開心 ');
    await advance(table,1300);
    assert.notEqual(roomBooks(a),roomBooks(c));
    if (repair) {
      await advance(table,6100);
      assert.equal(Object.keys(read().events || {}).length,0);
    }
    c.filter=r=>r;
    if (!repair) await type(b,'。');
    await advance(table,1400);
    agree(table);
    assert.equal(new Set(table.map(x=>JSON.stringify(x.k.room.poses()))).size,1);
  }
  const old=stories().find(h=>h.who!==null);
  for (const x of table) await type(x,'難過 開心 '.repeat(32));
  await advance(table,1350); await advance(table,6100);
  agree(table);
  assert.equal(r.heads().length,38);
  assert.equal(r.history(old.slot,old.born),null);
  const replacement=stories().find(h=>h.slot===old.slot);
  assert(replacement.born>old.born);
  assert(!replacement.moves.some(e=>e.word==='痛苦' || e.word==='悲傷'));
  assert(stories().some(h=>h.omitted>0));
  assert(stories().every(h=>h.moves.length<=6));
  const snap=read().state;
  assert.equal(snap.k,state(a).mp.cursor);
  assert.equal(JSON.parse(snap.d).hash,hash(a));
  assert.equal(Object.keys(read().events || {}).length,0);
  assert(snap.d.length<200000);
  const watcher=client();
  assert(await watcher.k.watch());
  await advance([...table,watcher],0);
  agree([...table,watcher]);
  assert.equal(new Set([...table,watcher].map(x=>JSON.stringify(x.k.room.poses()))).size,1);
  console.log('Passed v3.4 room attribution, replacements, filters, 38 heads and late watcher. Snapshot:',snap.d.length,'chars /',Buffer.byteLength(snap.d),'bytes.');
  for (const x of [...table,watcher]) await x.k.solo();
}
async function testSharedMeaning() {
  const a=client(), b=client(true,true,{reduced:true});
  const watcher=client(true,true,{width:1280,height:760,dpr:2,benchmark:true,inspect:true}), group=[a,b,watcher];
  assert(await a.k.join(0,'阿明')); assert(await b.k.join(1,'小芸')); assert(await watcher.k.watch());
  await type(a,'not happy '); await type(b,'難過 ');
  await advance(group,1300);
  agree(group);
  for (const x of group) {
    const st=state(x), tag=st.tags.find(t=>t.word==='not happy');
    assert(tag && st.flowers[tag.flower].sem.v<0);
    assert(st.petalWords.includes('not happy'));
    assert.deepEqual(Array.from(st.petalWords),Array.from(state(a).petalWords),'writers and watcher see the same readings shed');
    assert.equal(st.wordPetals,x===b ? 0 : 6*st.petalWords.length);
    assert(st.flowers.some(f=>f.shared>0));
    assert(x.k.room.heads().some(h=>x.k.room.history(h.slot,h.born).text.includes('阿明和小芸同感「not happy」「難過」，一起讓它開得更滿')));
    assert.equal(st.moods[0].v,-a.k.sem('happy').v);
    assert.equal(st.moods[1].n,1);
    assert(st.res.level>=.23);
    assert(x.element('toast').textContent.includes('阿明 和 小芸 同感 · 清冷'));
    x.k.card(tag.flower);
    assert.equal(state(x).card,tag.flower);
    assert(x.element('cardWords').children.some(n=>n.textContent==='not happy'));
    x.k.card(null);
  }
  const before=state(a).typed;
  await type(a,'sorrow'); await advance(group,800);
  assert.equal(Object.values(read().events || {}).filter(e=>e.k==='settle').length,1);
  await advance(group,1300);
  assert.equal(state(a).typed,before+6);
  assert.equal(state(a).moods[0].n,2);
  assert.equal(a.k.scene('auto',3),3);
  await advance(group,1300);
  assert.equal(state(watcher).focus,3);
  const fed=state(a).fed;
  await type(b,'海'); await type(a,'wave ');
  await advance(group,1300); agree(group);
  assert.equal(state(a).fed,fed);
  assert.equal(state(a).scenes[0].kind,'wave');
  assert.equal(state(a).scenes[0].n,6);
  await advance(group,6100);
  assert(state(a).rested.length>0);
  for (const c of [b,watcher]) assert.equal(JSON.stringify(state(c).rested),JSON.stringify(state(a).rested),
    'both seats and the watcher see the same touchdown ages and table coordinates');
  const checkpoint=JSON.parse(read().state.d);
  assert.equal(checkpoint.v,12); assert.equal(checkpoint.bouquet.scenes[3].text.join(''),'海wave ');
  const old=client();
  old.filter=r=>{
    if (r.state) {
      const payload=JSON.parse(r.state.d);
      r.state.d=JSON.stringify({...payload,v:6});
    }
    return r;
  };
  assert(await old.k.watch());
  await advance([old],0);
  assert.equal(state(old).mp.cursor,null,'v6 checkpoint rejected even with a valid current bouquet hash');
  assert.equal(state(old).scenes.length,0);
  await old.k.solo();
  const late=client(true,true,{width:390,height:844,dpr:3,benchmark:true,inspect:true});
  assert(await late.k.watch()); group.push(late);
  await advance(group,0); agree(group);
  assert.equal(state(late).scenes[0].n,6);
  for (const c of group) {
    const {rect,...scene}=state(c).scenes[0], {rect:localRect,...writer}=state(a).scenes[0];
    assert.deepEqual({...scene}, {...writer});
    assert(rect.w>0 && rect.h>0);
  }
  late.k.focus(null); late.k.unscene(3); assert.equal(late.k.scene('heart',0),-1);
  await advance(group,1300); assert.equal(state(late).focus,3);
  const level=state(a).res.level;
  await advance(group,20000); await advance(group,20000);
  assert(Math.abs(state(a).res.level-level/2)<1e-8);
  assert(group.every(c=>state(c).focus===null && c.element('focusChip').hidden),'idle room returns before the next stroke');
  await type(b,'x'); await advance(group,1300); agree(group);
  assert.equal(state(a).focus,null); assert.equal(state(a).fed,fed+1);
  a.k.unscene(3); await advance(group,1300);
  assert.equal(state(late).scenes.length,0);
  await advance(group,22000);
  assert(state(a).moods.every(m=>m===null));
  a.k.scene('lamp',1); await advance(group,1300);
  await type(a,'love '); await advance(group,1300);
  b.k.scene('wave',4); await advance(group,1300);
  await type(b,'love '); await advance(group,1300);
  agree(group);
  function checkLink(c) {
    const ends=c.inspect.moment();
    assert.deepEqual(ends.map(p=>p?.plot),[1,4]);
    for (const p of ends) {
      const {rect:r}=state(c).scenes.find(s=>s.slot===p.plot);
      assert(p.x>=r.x && p.x<=r.x+r.w && p.y>=r.y && p.y<=r.y+r.h);
    }
    return ends;
  }
  const previous=checkLink(watcher);
  checkLink(late);
  await advance(group,1100);
  assert(Math.abs(checkLink(watcher)[0].x-previous[0].x)>1,'link tracks the turn');
  b.k.unscene(4); await advance(group,1300);
  b.k.scene('moon',4); await advance(group,1300);
  assert.equal(watcher.inspect.moment()[1],null,'a reused place cannot inherit an old link');
  await b.k.leave(); await a.k.leave();
  assert(!disk.has(roomKey));
  console.log('Passed per-seat meanings, idle settle, resonance, room cards, shared scenes, checkpoint restore and watcher controls.');
}

async function testRoomPour() {
  const a=client(true,true,{benchmark:true,inspect:true}), b=client(), watcher=client();
  const group=[a,b,watcher];
  assert(await a.k.join(0,'甲')); assert(await b.k.join(1,'乙')); assert(await watcher.k.watch());
  await type(a,'not happy');
  a.k.tap(.05); await type(b,'快樂。');
  for (let i=1;i<'not happy'.length;i++) a.k.tap(.05);
  await a.inspect.flushInput();
  await advance(group,1580); agree(group);
  assert.equal(state(a).typed,21);
  for (const c of group) {
    assert.equal(state(c).moods[0].n,2);
    assert.equal(state(c).heavy.find(h=>h.word==='not happy').weight,1/8);
    assert.equal(state(c).moods[0].v,-a.k.sem('happy').v);
    assert.equal(state(c).moods[1].n,1);
  }
  assert.deepEqual(group.map(c=>state(c).pointerPhrase),['not happy','快樂','雨']);
  // A second seat reads exactly the same spelling while the first pours.
  watcher.filter = room => {
    for (const [key,event] of Object.entries(room.events || {}))
      if (event.s === 1 && event.c === 'not happy ') delete room.events[key];
    return room;
  };
  await type(b,'not happy ');
  for (let i=0;i<5*'not happy'.length;i++) a.k.tap(.05);
  await a.inspect.flushInput(); await advance(group,1500);
  assert.equal(state(watcher).heavy.find(h=>h.word==='not happy').weight,6/8);
  watcher.filter = room => room;
  await type(b,'!'); await advance(group,1450); agree(group);
  for (const c of group) {
    assert.deepEqual(Array.from(state(c).petalWords),Array.from(state(a).petalWords),'a withheld hit refolds into the same active petal readings');
    const linked = state(c).heavy.filter(h=>h.word==='not happy');
    assert.equal(linked.length,1); assert.equal(linked[0].weight,7/8);
    assert.equal(state(c).tags.filter(t=>t.word==='not happy').length,1);
  }
  for (let i=0;i<'not happy'.length;i++) a.k.tap(.05);
  await a.inspect.flushInput(); await advance(group,1450); agree(group);
  for (const c of group) assert(state(c).heavy.some(h=>h.word==='not happy' && h.falling));
  await advance(group,700);
  for (const c of group) assert.equal(state(c).heavyDrops,1);
  await advance(group,1400); await type(b,'not happy '); await advance(group,1500);
  for (const c of group) {
    assert(!state(c).heavy.some(h=>h.word==='not happy'));
    assert(state(c).tags.some(t=>t.word==='not happy'));
    assert.equal(state(c).heavyDrops,1);
  }
  a.k.reset(); a.element('reseedRoom').onclick();
  await advance(group,1350); agree(group);
  assert(group.every(c=>state(c).pointerPhrase==='雨' && !state(c).heavy.length && !state(c).petalWords.length));
  // Split a construction between ordered packets. The watcher first folds
  // the qualifier without its leading denial, then rewinds on a later event.
  watcher.filter=room=>{
    for (const [key,e] of Object.entries(room.events || {})) if (e.c==='not ') delete room.events[key];
    return room;
  };
  await type(a,'not '); await type(a,'only happy '); await type(b,'不是不愛你。');
  await advance(group,1300);
  watcher.filter=room=>room;
  await type(b,'。'); await advance(group,1300); agree(group);
  assert.equal(state(a).moods[0].v,2);
  assert.equal(state(a).moods[1].v,1);
  await type(a,'hate hate hate '); await type(a,'joy joy joy '); await advance(group,1300);
  agree(group);
  assert(state(a).mood.turn>0);
  await advance(group,6500);
  const joined=client(); assert(await joined.k.watch()); await advance([...group,joined],0);
  assert.equal(JSON.stringify(state(joined).mood),JSON.stringify(state(a).mood),'the turn survives a trimmed v7 checkpoint');
  await joined.k.solo();
  await type(b,'river '); await b.k.leave();
  assert.equal(state(b).pointerPhrase,'雨');
  await a.k.leave(); await watcher.k.solo();
}

async function testQuietRoomPetal() {
  const writer=client(true,false);
  assert(await writer.k.join(0,'風'));
  await type(writer,'x'.repeat(72));
  await advance([writer],1350);
  assert.equal(state(writer).fed,72);
  await advance([writer],22400);
  assert.equal(state(writer).idlePetals,1);
  const watcher=client(true,false,{reduced:true});
  assert(await watcher.k.watch());
  await advance([writer,watcher],0); agree([writer,watcher]);
  assert.equal(state(watcher).idlePetals,0);
  await advance([writer,watcher],11000);
  const rest=state(writer).rested;
  assert.equal(rest.length,1); assert.equal(rest[0].word,'');
  assert.equal(JSON.stringify(state(watcher).rested),JSON.stringify(rest),
    'a checkpoint supplies the same wordless table petal in reduced motion');
  assert.equal(state(writer).typed,72);
  await writer.k.leave(); await watcher.k.solo();
}

function testPourPot() {
  const c = client(false,false,{benchmark:true,inspect:true,deny:true,width:800,height:600});
  const {k} = c, typed = ()=>k.state().typed, ink = ()=>c.inspect.water().glyphs;
  // Nothing typed yet: rain and the seed's two words, and the pot is there to be seen.
  k.reset(42);
  assert.deepEqual(k.pot.words(),['雨','陽光','謝謝']);
  assert(k.pot.visible());
  assert.equal(c.element('pourPotWord').textContent,'雨');
  k.tap(.04); k.advance(1);
  assert(ink().endsWith('雨') && typed()===1,'one click pours the chosen word once');
  // One drop of rain has already turned the weather, so the lent words are the new biome's.
  const list = k.pot.words(), second = list[1];
  assert.equal(list[0],'雨'); assert(list.length>=3);
  assert.equal(k.pot.next(),second);
  assert.equal(typed(),1,'changing the word pours nothing');
  assert.equal(c.element('pourPotWord').textContent,second);
  assert.equal(c.element('pourPot').getAttribute('aria-label'),'要澆的詞：'+second+'。按一下換下一個');
  k.tap(.04); k.advance(1);
  assert(ink().endsWith(second));
  assert.equal(k.pot.current(),second,'the chosen word stays after it is poured');
  assert.equal(k.pot.prev(),'雨'); assert.equal(k.pot.prev(),k.pot.words().at(-1));
  // Every word a biome lends is one the dictionary reads.
  const lent = k.pot.biomes();
  assert.equal(Object.keys(lent).length,15);
  for (const [biome,words] of Object.entries(lent)) {
    assert.equal(words.length,biome==='seed' ? 2 : 3,biome);
    for (const word of words) assert(k.pot.readable(word),biome+' lends an unreadable word: '+word);
  }
  // The last five phrases typed here, newest first, then rain, then the biome's own.
  k.reset(42);
  for (const word of ['開心','難過','謝謝','希望','溫暖','害怕']) k.feed(word+'。');
  assert.deepEqual(k.pot.words().slice(0,6),['害怕','溫暖','希望','謝謝','難過','雨']);
  assert(!k.pot.words().slice(0,6).includes('開心'),'the sixth phrase back has left the pot');
  for (const word of lent[k.state().ecology.biome] || lent.seed) assert(k.pot.words().includes(word));
  assert.equal(new Set(k.pot.words()).size,k.pot.words().length);
  assert.equal(k.state().pointerPhrase,'害怕');
  // A chosen word stays chosen until a new phrase is typed.
  k.pot.next(); k.pot.next();
  assert.equal(k.pot.current(),'希望');
  k.advance(5);
  assert.equal(k.pot.current(),'希望');
  k.feed('快樂。');
  assert.equal(k.pot.current(),'快樂');
  // A chosen word stays chosen when pouring it moves the bouquet into another season.
  k.reset(42); k.pot.next(); const kept = k.pot.current();
  for (let i=0;i<4;i++) { k.pour.down(32,72); k.pour.up(32,72); k.advance(1.5); }
  assert.equal(k.pot.current(),kept,'the chosen word outlasts the season that lent it');
  // A quick touch on a head opens its card and pours nothing.
  k.reset(42); k.advance(1);
  const full = k.pot.heads()[0], count = typed();
  k.pour.down(full.x,full.y); k.advance(.15); k.pour.up(full.x,full.y);
  assert(k.state().card!==null,'a quick touch on a head opens its card');
  assert.equal(typed(),count);
  // Pointing at an empty stem opens the next bud there, and the bud keeps the phrases aimed at it.
  k.reset(42); k.advance(1);
  const usual = (()=>{ const r = client(false,false,{benchmark:true,inspect:true,deny:true,width:800,height:600}); r.k.reset(42); r.k.advance(1); r.k.feed('雨'); r.k.advance(1); return r.k.pot.heads().at(-1).slot; })();
  const stem = k.pot.stems().filter(s=>s.slot!==usual && s.x>40 && s.x<760 && s.y>60 && s.y<420).at(-1);
  assert(stem,'an empty stem other than the usual next one is on screen');
  k.pour.down(stem.x,stem.y); k.advance(k.pot.holdMs/1000+.05);
  assert.equal(k.state().card,null,'a held finger opens no card');
  k.pour.up(stem.x,stem.y); k.advance(1.5);
  assert.equal(typed(),1);
  assert.equal(k.pot.heads().at(-1).slot,stem.slot,'the bud opened on the stem that was pointed at');
  assert.equal(k.pot.heads().at(-1).got,1);
  const bud = k.pot.heads().at(-1), buds = k.pot.heads().length;
  k.pour.down(bud.x ?? stem.x,bud.y ?? stem.y); k.advance(k.pot.holdMs/1000+.05); k.pour.up(stem.x,stem.y); k.advance(1.5);
  assert.equal(k.pot.heads().length,buds,'a second pour at the same place feeds the same bud');
  assert.equal(k.pot.heads().at(-1).got,2);
  // Away from every head the usual order decides, exactly as typing would.
  const ref = client(false,false,{benchmark:true,inspect:true,deny:true,width:800,height:600});
  k.reset(42); ref.k.reset(42);
  k.feed('非常開心'); ref.k.feed('非常開心');
  k.tap(.04); k.advance(1); ref.k.feed('非常開心\n');
  assert.equal(k.pot.aimed(),null);
  assert.deepEqual(c.inspect.water(),ref.inspect.water());
  assert.equal(c.platform.draws,ref.platform.draws,'pouring by hand draws no extra random numbers');
  // One click is one phrase; a finger held down pours it again until it lifts, and the last one finishes.
  k.reset(42); k.tap(.04); k.advance(3);
  assert.equal(typed(),1);
  k.reset(42); k.pour.down(32,72); k.advance(3);
  const held = typed();
  assert(held>=5 && held<=8,'held for three seconds: '+held);
  k.pour.up(32,72); k.advance(2);
  assert.equal(typed(),held,'lifting the finger stops the pour');
  k.reset(42); k.feed('非常開心'); k.pour.down(32,72); k.pour.up(32,72); k.advance(1.5);
  assert.equal(typed(),8,'a phrase begun is finished after the finger lifts');
  k.advance(2);
  assert.equal(typed(),8);
  // Typing stops a held pour at once.
  k.reset(42); k.pour.down(32,72); k.advance(1); k.feed('好'); const cut = typed(); k.advance(2);
  assert.equal(typed(),cut);
  k.pour.up(32,72);
  // No pot on a shared page.
  const letter = 'u'+Buffer.from(JSON.stringify({v:2,eco:1,seed:42,people:[{n:'小春'}],turns:[{a:0,t:'我好開心。',quick:true}]})).toString('base64url');
  const page = client(false,false,{benchmark:true,inspect:true,ritual:true,width:800,height:600,hash:'#s='+letter});
  assert(!page.k.pot.visible());
  console.log('Passed v3.6 pour pot: words, choosing, aimed heads, card on a quick touch, held pours, typed parity and no pot on a shared page.');
}

async function testEcologySpeaks() {
  const plain = x => JSON.parse(JSON.stringify(x));
  const rawPayload = obj => 'u' + Buffer.from(JSON.stringify(obj)).toString('base64url');
  const openShare = async (obj, opts = {}) => {
    const c = client(false, false, {benchmark:true, inspect:true, ritual:true, width:800, height:600, hash:'#s='+rawPayload(obj), ...opts});
    for (let i=0; i<100 && !c.k.share.state().data && !c.k.share.state().error; i++) await sleep(2);
    return c;
  };
  const esc = c => c.dispatch('keydown',{key:'Escape',preventDefault(){}});
  const seatPalette = new Set(['#ffda88','#70e2dc','#f496d4']);

  // 1. Criterion 2 & 3: Solo, single-author letters (v1 & v2), and single-seat rooms have
  //    zero ribbons, zero author colours, zero legends, and zero attribution events.
  {
    const solo = client(false, false, {benchmark:true, inspect:true, deny:true, width:800, height:600});
    solo.k.reset(42);
    assert.equal(solo.k.ecology.authors(), 0);
    solo.k.feed('今天陽光好溫暖，我很開心。夜裡好冷，覺得好難過。asdf jkl; qwer uiop ');
    solo.k.advance(2.5);
    assert.equal(solo.k.ecology.authors(), 1);
    assert.equal(solo.k.ecology.multi(), false);
    assert.deepEqual(solo.inspect.bands(), []);
    assert.deepEqual(solo.inspect.authorInk(), []);
    assert.deepEqual(solo.k.ecology.events(), []);
    assert.deepEqual(solo.k.ecology.queue(), []);
    assert.deepEqual(solo.k.ecology.organs(), []);
    assert(solo.element('shareKey').hidden);

    // v1 single-author letter
    const v1 = await openShare({v:1, seed:42, by:'小春', quick:true, t:'今天陽光好溫暖，我很開心。夜裡好冷，覺得好難過。'});
    assert.equal(v1.k.ecology.authors(), 1);
    v1.element('shareStart').onclick();
    esc(v1);
    v1.k.advance(.8);
    assert.deepEqual(v1.inspect.bands(), []);
    assert.deepEqual(v1.inspect.authorInk(), []);
    for (let i=0; i<30 && v1.k.share.state().phase!=='letter'; i++) v1.k.advance(2);
    assert.equal(v1.k.share.state().phase, 'letter');
    assert(v1.element('shareKey').hidden);
    assert.deepEqual(v1.k.ecology.events(), []);
    assert.deepEqual(v1.inspect.authorInk(), []);

    // v2 archive/thread where all turns belong to a single author (effectiveAuthors === 1)
    const v2Single = await openShare({
      v:2, eco:1, seed:42, people:[{n:'小春'}],
      turns:[
        {a:0, t:'今天陽光好溫暖，我很開心。', quick:true},
        {a:0, t:'夜裡好冷，覺得好難過。', quick:true}
      ]
    });
    assert.equal(v2Single.k.ecology.authors(), 1);
    assert.equal(v2Single.k.ecology.multi(), false);
    v2Single.k.share.playAll();
    v2Single.k.advance(.8);
    assert(v2Single.inspect.fallerStarts().every(f => !seatPalette.has(f.headColor)));
    assert.deepEqual(v2Single.inspect.bands(), []);
    assert.deepEqual(v2Single.inspect.authorInk(), []);
    for (let i=0; i<30 && v2Single.k.share.state().phase!=='letter'; i++) v2Single.k.advance(2);
    assert.equal(v2Single.k.share.state().phase, 'letter');
    assert(v2Single.element('shareKey').hidden);
    assert(v2Single.element('shareTotals').hidden);
    assert(v2Single.element('shareText').children.every(n => !seatPalette.has(n.style.color)));
    assert(v2Single.k.share.recap().frames.every(f => f.color === ''));
    assert.deepEqual(v2Single.k.ecology.events(), []);
    assert.deepEqual(v2Single.k.ecology.organs(), []);
    esc(v2Single);
    assert.equal(v2Single.k.share.state().phase, 'review');
    assert(v2Single.element('shareKey').hidden);
    assert.deepEqual(v2Single.inspect.bands(), []);
    assert.deepEqual(v2Single.inspect.authorInk(), []);

    // Single-seat room (only 1 seat has written)
    disk.delete(roomKey);
    const oneRoom = client(true, true, {benchmark:true, inspect:true, width:800, height:600, sessionByte:9});
    assert(await oneRoom.k.join(0, '獨坐'));
    assert.equal(oneRoom.k.ecology.authors(), 0);
    await type(oneRoom, '溫暖 開心 難過 孤單 asdf jkl; qwer ');
    oneRoom.k.advance(.05);
    assert.equal(oneRoom.k.ecology.authors(), 1);
    assert.equal(oneRoom.k.ecology.multi(), false);
    assert(oneRoom.inspect.fallerStarts().every(f => !seatPalette.has(f.headColor)));
    assert.deepEqual(oneRoom.inspect.authorInk(), []);
    await advance([oneRoom], 1300);
    assert.equal(oneRoom.k.ecology.authors(), 1);
    for (let i=0; i<3; i++) {
      assert(!oneRoom.element('person'+i).style['--seat'], 'no --seat colour on roster in 1-seat room');
      assert(!oneRoom.element('seat'+i).style['--seat'], 'no --seat colour on seat button in 1-seat room');
    }
    assert.deepEqual(oneRoom.inspect.bands(), []);
    assert.deepEqual(oneRoom.inspect.authorInk(), []);
    assert.deepEqual(oneRoom.k.ecology.events(), []);
    assert.deepEqual(oneRoom.k.ecology.organs(), []);
    await oneRoom.k.leave();
    await oneRoom.k.solo();
  }

  // 2. Criterion 4: Seed 42 小春／阿明 three-letter fixture — identical settled state/records/accounts
  //    to v3.4, left/right screen-side faller starts, partitioned foliage, resting micro-organs,
  //    and presentation queue emitting sprout -> quench (exact 6 wilted targets) -> lift (exact 3 lifted targets).
  const letters = {
    v:2, eco:1, seed:42, people:[{n:'小春'},{n:'阿明'}],
    turns:[
      {a:0, t:'今天陽光好溫暖，謝謝你陪著我，我很開心。春天到了，朋友們一起坐在樹下看著溫暖的陽光。', quick:true},
      {a:1, t:'夜裡好冷，一個人哭了很久，覺得好難過。', quick:false},
      {a:0, t:'我好開心！', quick:true}
    ]
  };
  {
    const g = await openShare(letters);
    assert.equal(g.k.ecology.authors(), 2);
    assert.equal(g.k.ecology.multi(), true);
    g.k.share.playAll();
    const startsByAuthor = [[], []];
    let sawEcoCanvas = false, inkWarm = null, inkWilted = null, holdTotal = 0;
    for (let step=0; step<120 && g.k.share.state().phase!=='letter'; step++) {
      g.k.advance(.4);
      for (const f of g.inspect.fallerStarts()) {
        if (f.a === 0 || f.a === 1) startsByAuthor[f.a].push(f.x / f.cols);
      }
      if (g.k.ecology.queue().some(e => e.kind === 'quench' || e.kind === 'lift')) {
        if (g.inspect.ecoInk().length > 0) sawEcoCanvas = true;
      }
      assert.deepEqual(g.inspect.bands(), []);
      // bands() has just repainted, so headInk reads this frame.
      if (!startsByAuthor[1].length) inkWarm = g.inspect.headInk();
      const hold = g.k.ecology.hold();
      if (g.k.ecology.events().some(e => e.kind === 'quench') && !g.k.ecology.events().some(e => e.kind === 'lift')) {
        if (hold.active) holdTotal = Math.max(holdTotal, hold.total);
        // Once the wind has passed, what is left is the settled wilt itself.
        if (!g.k.ecology.queue().some(e => e.kind === 'quench')) inkWilted = g.inspect.headInk();
      }
    }
    assert.equal(g.k.share.state().phase, 'letter');
    assert(startsByAuthor[0].length > 0 && startsByAuthor[1].length > 0, 'captured fallers for both authors');
    assert(startsByAuthor[0].every(x => x >= .10 && x <= .36), 'Author 0 fallers enter from left lane: ' + startsByAuthor[0]);
    assert(startsByAuthor[1].every(x => x >= .64 && x <= .90), 'Author 1 fallers enter from right lane: ' + startsByAuthor[1]);
    assert(sawEcoCanvas, 'causal waves/wind rendered during active ecological events');

    const log = g.k.share, snap = log.state();
    const golden = [snap.turns, snap.records, log.accounts(), snap.heads.map(h => log.history(h.slot, h.born))];
    assert.equal(require('node:crypto').createHash('sha256').update(JSON.stringify(golden)).digest('hex'),
      'd3d17bd1bdc20569a00e356fafaa05d91e858e5235cf2b56347d015acb1760cc');

    const [, , cold, warm] = snap.records;
    const expectedDown = cold.moves.filter(m => m.a === 1 && m.delta > 0).map(m => m.slot).sort((a,b)=>a-b);
    const expectedUp = warm.moves.filter(m => m.a === 0 && m.delta < 0).map(m => m.slot).sort((a,b)=>a-b);
    assert.equal(expectedDown.length, 6);
    assert(holdTotal >= g.k.ecology.constants().turnHoldS, 'the wilted bouquet rests before the next letter: ' + holdTotal);
    // Only heads that already stood before the cold letter can be compared with themselves.
    const sumInk = (ink, keep) => snap.heads.reduce((n, h, i) => n + (inkWarm[i] > 0 && keep(h.slot) ? ink[i] : 0), 0);
    const isDown = slot => expectedDown.includes(slot);
    const downRatio = sumInk(inkWilted, isDown) / sumInk(inkWarm, isDown);
    const restRatio = sumInk(inkWilted, s => !isDown(s)) / sumInk(inkWarm, s => !isDown(s));
    // The table turns, so every head's visible ink drifts; the quenched ones must fall well behind the rest.
    assert(downRatio < restRatio * .75, 'quenched heads visibly fade against untouched ones: ' + downRatio + ' / ' + restRatio);
    console.log('seed 42 wilt hold', holdTotal, 's; ink of quenched heads', downRatio.toFixed(2), 'vs others', restRatio.toFixed(2));
    assert.equal(expectedUp.length, 3);

    const evs = g.k.ecology.events();
    const firstSprout = evs.findIndex(e => e.kind === 'sprout');
    const quenchIdx = evs.findIndex(e => e.kind === 'quench');
    const liftIdx = evs.findIndex(e => e.kind === 'lift');
    assert(firstSprout >= 0 && firstSprout < quenchIdx && quenchIdx < liftIdx,
      'chronological order sprout -> quench -> lift: ' + evs.map(e => e.kind).join(','));
    const planters = snap.heads.slice(5).map(h => log.history(h.slot, h.born).who);
    assert.deepEqual(evs.filter(e => e.kind === 'sprout').map(e => [e.targets[0], e.author]), snap.heads.slice(5).map((h, i) => [h.slot, planters[i]]));
    assert.equal(evs[quenchIdx].author, 1);
    assert.deepEqual(evs[quenchIdx].targets.slice().sort((a,b)=>a-b), expectedDown);
    assert.deepEqual(evs[quenchIdx].sources, [...new Set(cold.landings.map(h => h.slot))]);
    assert.equal(evs[liftIdx].author, 0);
    assert.deepEqual(evs[liftIdx].targets.slice().sort((a,b)=>a-b), expectedUp);
    assert.deepEqual(evs[liftIdx].sources, [...new Set(warm.landings.map(h => h.slot))]);

    assert(g.k.ecology.blades().length > 0, 'quench shook character petals onto tabletop');
    const organs = g.k.ecology.organs();
    assert.equal(organs.length, 11);
    assert(organs.slice(0, 5).every(o => o.calyx === -1), 'original flowers carry no planter calyx tint');
    assert.deepEqual(organs.slice(5).map(o => o.calyx), planters, 'planted flowers carry their own planter calyx tint');
    assert(organs.some(o => o.stamen === 0), 'irrigated flowers carry primary irrigator stamen tint');

    esc(g);
    g.k.arcView(2);
    assert(new Set(g.inspect.leafSectors()).size >= 3, 'base foliage bends by directional sector rather than uniformly');
    assert.deepEqual(g.inspect.bands(), []);
  }

  // 3. Criterion 5: Three-seat room — unchanged 3-seat + late watcher logicHash, 550ms climate transition,
  //    head replacement triggers destroy + 3D remnant calyx, name filter dims to 17% without mutating state.
  {
    const runFixedRoom = async (ecoOn) => {
      disk.delete(roomKey);
      const savedClock = clock;
      clock = 1775000000000;
      const t = [1,2,3].map((sb, i) => client(true, true, {sessionByte:sb, reduced:i===2, benchmark:i===0, inspect:i===0, width:800, height:600}));
      for (const c of t) c.k.ecology.enable(ecoOn);
      const names = ['小春','阿明','阿綠'];
      for (const [i, c] of t.entries()) assert(await c.k.join(i, names[i]));
      const room = read(), warm = '開心 溫暖 。';
      const words = [warm, '難過 孤單 害怕 哭 冷 。夜裡一個人好痛苦。', warm];
      room.events = Object.fromEntries(['fix0','fix1','fix2'].map((key, s) =>
        [key, {s, t:clock+s, c:words[s], m:room.seats[s].id+'|'+names[s]}]));
      disk.set(roomKey, JSON.stringify(room));
      for (const channel of channels) channel.onmessage?.();
      await advance(t, 1400);
      for (const c of t) c.k.advance(1);
      agree(t);
      const watcher = client(true, true);
      watcher.k.ecology.enable(ecoOn);
      assert(await watcher.k.watch());
      await advance([...t, watcher], 0);
      agree([...t, watcher]);
      const out = {hash:hash(t[0]), watcherHash:hash(watcher), books:roomBooks(t[0])};
      for (const c of [...t, watcher]) await c.k.solo();
      disk.delete(roomKey);
      clock = savedClock;
      return out;
    };
    const roomOn = await runFixedRoom(true), roomOff = await runFixedRoom(false);
    assert.equal(roomOn.hash, roomOff.hash, '3-seat room logicHash unchanged by ecological presentation layer');
    assert.equal(roomOn.watcherHash, roomOff.hash, 'late watcher logicHash matches identically');
    assert.equal(roomOn.books, roomOff.books);

    // Live 3-seat room: 550ms climate transition, 39th head replacement destroy event, and name filter
    disk.delete(roomKey);
    const ra = client(true, true, {sessionByte:1, benchmark:true, inspect:true, width:800, height:600});
    const rb = client(true, true, {sessionByte:2});
    const rc = client(true, true, {sessionByte:3, reduced:true, benchmark:true, inspect:true, width:800, height:600});
    const table = [ra, rb, rc];
    for (const [i, x] of table.entries()) assert(await x.k.join(i, ['小春','阿明','阿綠'][i]));
    await type(ra, '開心 溫暖 喜悅 ');
    await advance(table, 1400);
    for (const x of table) x.k.advance(1);
    const poseBefore = ra.k.room.poses();
    await type(rb, '難過 悲傷 痛苦 ');
    await advance(table, 1250); // ~50ms after landing: inside 550ms transition on ra, already settled on reduced rc
    const poseMid = ra.k.room.poses(), poseReduced = rc.k.room.poses();
    assert.deepEqual(rc.inspect.ecoInk(), [], 'reduced motion room draws no transient风/波 ink');
    assert.equal(rc.inspect.ecoPetals(), 0, 'reduced motion room spawns zero airborne eco petals');
    assert(poseMid.some((p, i) => p.tilt !== poseBefore[i].tilt && p.tilt !== poseReduced[i].tilt),
      'normal-motion room transitions local climate smoothly over 550ms instead of 1-frame snap');
    for (const x of table) x.k.advance(.7);
    assert.deepEqual(ra.k.room.poses(), rc.k.room.poses(), 'after 550ms transition normal and reduced poses converge');
    const rcSettledOnce = rc.k.room.poses();
    rc.k.advance(.3);
    assert.deepEqual(rc.k.room.poses(), rcSettledOnce, 'reduced motion has zero multi-frame posture transition');

    // Fill all 38 heads and trigger head replacement -> destroy event + 3D remnant calyx
    for (const x of table) x.k.feed('x'.repeat(145));
    await sleep(110);
    await advance(table, 1400);
    agree(table);
    assert.equal(state(ra).flowers.length, 38);
    assert(ra.k.ecology.events().some(e => e.kind === 'destroy'), 'head replacement in 3-seat room triggers destroy event');
    assert(ra.k.ecology.remnants().length >= 1, 'replaced stem displays dark remnant calyx');
    assert(ra.inspect.ecoPetals() >= 1, 'normal-motion room shatters old head into airborne petals');
    assert(rc.k.ecology.blades().length >= 1, 'reduced-motion room places fallen blades directly on tabletop');
    for (const x of table) x.k.advance(1.3);
    assert(ra.k.ecology.remnants().length >= 1, 'remnant calyx remains visible through early bud opening');
    assert(ra.k.ecology.blades().length >= 1, 'destroyed head leaves fallen blades on tabletop after flight');

    for (const x of table) x.k.advance(1);
    const hashBeforeFilter = hash(ra), booksBeforeFilter = roomBooks(ra), inkAll = ra.inspect.headInk();
    ra.element('person0').onclick();
    assert.deepEqual(ra.inspect.bands(), []);
    const inkSeat0 = ra.inspect.headInk();
    assert(inkSeat0.some((n, i) => inkAll[i] > 0 && n <= inkAll[i] * .2));
    assert.equal(hash(ra), hashBeforeFilter);
    assert.equal(roomBooks(ra), booksBeforeFilter);
    esc(ra);
    ra.inspect.bands(); // redraw once: headInk reads the last painted frame
    assert.deepEqual(ra.inspect.headInk(), inkAll);
    for (const x of table) await x.k.solo();
    disk.delete(roomKey);
  }

  // 4. Criterion 6: Bit-for-bit identical simulation state and RNG cursor with ecology layer ON vs OFF
  //    (including across >38-head replacements).
  {
    const heavyThread = {
      ...letters,
      turns:[
        {a:0, t:('春天好溫暖，朋友們一起坐在樹下看著溫暖的陽光。').repeat(18), quick:true},
        letters.turns[1],
        letters.turns[2]
      ]
    };
    const runThread = async (ecoOn) => {
      const c = await openShare(heavyThread);
      c.k.ecology.enable(ecoOn);
      c.k.share.playAll();
      for (let i=0; i<80 && c.k.share.state().phase!=='letter'; i++) c.k.advance(2);
      assert.equal(c.k.share.state().phase, 'letter');
      const s = c.k.share.state(), st = state(c);
      return {
        draws: c.platform.draws,
        events: c.k.ecology.events().length,
        turns: plain(s.turns),
        records: plain(s.records),
        accounts: plain(c.k.share.accounts()),
        sim: plain({
          typed: st.typed, fed: st.fed, yaw: st.yaw, ecology: st.ecology, bramble: st.bramble,
          flowers: st.flowers.map(({hue, cupPitch, ...logicFields}) => logicFields)
        })
      };
    };
    const withEco = await runThread(true), withoutEco = await runThread(false);
    assert(withEco.events > 0 && withoutEco.events === 0);
    assert.equal(withEco.draws, withoutEco.draws, 'RNG draw cursor identical to the bit');
    assert.deepEqual(withEco.turns, withoutEco.turns);
    assert.deepEqual(withEco.records, withoutEco.records);
    assert.deepEqual(withEco.accounts, withoutEco.accounts);
    assert.deepEqual(withEco.sim, withoutEco.sim);
  }

  // 5. Criterion 7: Reduced motion (MOTION < 1) — zero displacement particles, zero wind/wave strokes,
  //    no sprout hue flicker, direct static posture and static tabletop fallen blades.
  {
    const calm = await openShare(letters, {reduced:true});
    calm.k.share.playAll();
    for (let step=0; step<100 && calm.k.share.state().phase!=='letter'; step++) {
      calm.k.advance(.4);
      assert.equal(calm.inspect.ecoPetals(), 0, 'zero airborne displacement eco petals under MOTION < 1');
      assert.deepEqual(calm.inspect.ecoInk(), [], 'zero wind/wave overlay strokes under MOTION < 1');
      assert.deepEqual(calm.inspect.bands(), []);
    }
    assert.equal(calm.k.share.state().phase, 'letter');
    assert(calm.k.ecology.events().some(e => e.kind === 'quench') && calm.k.ecology.events().some(e => e.kind === 'lift'));
    const blades = calm.k.ecology.blades();
    assert(blades.length > 0 && blades.every(b => b.calm), 'static tabletop fallen blades placed directly under MOTION < 1');
  }
  console.log('Passed v3.5 ecology speaks: zero ribbons, single-author cleanliness, left/right origins, amplified posture & sector foliage, 4 ecological events (Seed 42 6-down/3-up & 38-cap destroy), subtle 3D micro-organs, bit-identical RNG/state, and reduced motion.');
}

async function main() {
  assert(!fs.readFileSync(__dirname + '/../src/keyfall-bouquet.html', 'utf8').includes('src="./firebase-config.js"'));
  testPointerPour();
  testPourPot();
  testWeightedTags();
  testSoloWords();
  testFeelings();
  testReadingTurns();
  testBramble();
  testProseEcology();
  testSoloScenes();
  testObjectSurface();
  testInscriptionGrid();
  // Golden means from keyfall-bouquet.r10live.bak on this same seeded turn,
  // counting z-winning plant samples and excluding PAPER, FOLD and SILK.
  testBouquetPresence(1280,760,2,26206);
  testBouquetPresence(390,844,3,13148);
  testTurningTable(390,844,3);
  testTurningTable(1280,760,2);
  testFlyingWords();
  testSoloDrying();
  testRecitals();
  const visitor = client();
  function checkDemoUnavailable() {
    assert(visitor.element('demo').hidden);
    visitor.k.demo('daffodils');
    assert.equal(state(visitor).demo, null);
  }
  checkDemoUnavailable(); // Lobby.
  await visitor.k.solo();
  visitor.k.demo('kangqiao');
  assert(await visitor.k.watch());
  checkDemoUnavailable();
  await visitor.k.solo();
  visitor.k.demo('congcong');
  assert(await visitor.k.join(0, '客'));
  checkDemoUnavailable();
  await type(visitor, 'love love love ');
  await advance([visitor], 1250);
  assert.deepEqual(Array.from(state(visitor).petalWords),['love']);
  assert.equal(state(visitor).tags.filter(t => t.word === 'love').length, 1);
  visitor.element('toast').textContent = '';
  await type(visitor, ' love ');
  await advance([visitor], 1250);
  assert.equal(state(visitor).petalWords.length, 1);
  assert.equal(visitor.element('toast').textContent, '');
  await visitor.k.solo();
  assert(!visitor.element('demo').hidden);
  assert(!disk.has(roomKey));
  const offline = client(false);
  assert.equal(state(offline).mp.mode, 'solo');
  offline.k.pause(true);
  offline.k.reset(42);
  offline.k.feed('愛');
  offline.k.advance(1.2);
  assert.equal(state(offline).pulses, 1);
  offline.k.advance(0.85);
  assert.equal(state(offline).fed, 1);
  offline.k.feed('rainbow');
  offline.k.advance(2);
  assert(state(offline).tags.some((t) => t.word === 'rainbow'));
  offline.k.reset(5);
  offline.k.feed('x'.repeat(396));
  offline.k.advance(9);
  assert.equal(state(offline).flowers.length, 38);
  assert(state(offline).flowers.every((f) => f.goal === 1));
  offline.k.feed('a');
  offline.k.advance(2.7);
  assert.equal(state(offline).flowers[0].steps, 0);
  assert.equal(state(offline).flowers[0].materialCount, 1);
  // Start from an abandoned session with a stale seat and leftover text.
  disk.set(
    roomKey,
    JSON.stringify({
      seats: { 2: { id: 'old-owner', name: 'old', t: clock - 45001 } },
      events: { old: { s: 2, c: 'old', t: clock - 46000 } },
      state: { d: 'bad' }
    })
  );
  // Stable session IDs fix the tie order and slot selection in the size fixture.
  const [a, b, c] = [1,2,3].map(sessionByte=>client(true,true,{sessionByte})),
    table = [a, b, c];
  const race = await Promise.all([a.k.join(0, '阿明'), b.k.join(0, '小芸')]);
  assert.deepEqual(race, [true, false]);
  assert(!read().state && !read().events);
  assert(await b.k.join(1, '小芸'));
  assert(await c.k.join(2, '天'));
  const ordinaryViewer = client(true, false);
  assert(await ordinaryViewer.k.watch());
  assert.notEqual(hash(ordinaryViewer), hash(a), 'test speed participates in the hash before any watering');
  await ordinaryViewer.k.solo();
  await type(a, 'ra');
  assert.equal(state(a).typed, 0);
  assert(state(a).falling > 0);
  await type(b, 'in');
  await advance(table, 1250);
  for (const x of table) {
    assert(state(x).tags.some((t) => t.word === 'rain' && t.seats.join() === '0,1'));
    assert(x.element('toast').textContent.includes('阿明 和 小芸 一起拼出了 rain'));
  }
  await type(a, ' rainbow ');
  await advance(table, 1300);
  assert(state(a).tags.some((t) => t.word === 'rainbow' && t.seats.join() === '0'));
  await type(a, '!mo');
  await type(c, 'on');
  await advance(table, 1300);
  assert(state(a).flowers.some((f) => f.special === 'moon'));
  table.forEach((x, i) => x.k.feed(['花'.repeat(64), 'iris tree ', '<img>🌷'.repeat(9)][i]));
  await advance(table, 0);
  await advance(table, 1300);
  agree(table);
  assert(Object.values(read().events).every((e) => e.c.length <= 32));
  await advance(table, 6100);
  const count = state(a).typed;
  // Withhold an earlier event only from C. First release it after a later event
  // has landed. Next withhold a different one until the writer trims the log.
  for (const untilSnapshot of [false, true]) {
    const omit = untilSnapshot ? 'late2' : 'late1';
    c.filter = (r) => {
      for (const [key, e] of Object.entries(r.events || {})) if (e.c === omit) delete r.events[key];
      return r;
    };
    await type(a, omit);
    await type(b, 'after');
    await advance(table, 1250);
    assert.notEqual(hash(c), hash(a));
    assert.equal(state(c).mp.cursor, state(a).mp.cursor);
    if (untilSnapshot) {
      await advance([a, b], 6100);
      assert.equal(read().state.k, state(c).mp.cursor);
      assert.equal(Object.keys(read().events || {}).length, 0);
      assert.equal(hash(c), hash(a), 'repair while the missing event is still withheld');
    }
    c.filter = (r) => r;
    if (!untilSnapshot) await type(b, '!');
    await advance(table, 1300);
    agree(table);
  }
  await advance(table, 6100);
  const checkpoint = read().state;
  assert(checkpoint);
  assert(Buffer.byteLength(checkpoint.d) < 12288);
  assert.equal(Object.keys(read().events || {}).length, 0);
  await type(b, 'tail ');
  const spectator = client();
  assert(await spectator.k.watch());
  await advance([...table, spectator], 0);
  assert.equal(hash(spectator), hash(a));
  assert.equal(state(spectator).typed, state(a).typed);
  assert(state(a).typed > count);
  await advance([...table, spectator], 1300);
  agree([...table, spectator]);
  assert(state(spectator).typed > JSON.parse(checkpoint.d).bouquet.total);
  spectator.k.feed('must never arrive');
  spectator.k.reset();
  await advance([spectator], 2000);
  assert.equal(Object.keys(read().events || {}).length, 0);
  assert.equal(hash(spectator), hash(a));
  a.element('reset').onclick();
  assert(a.element('confirmReset').open);
  a.element('reseedRoom').onclick();
  await advance([...table, spectator], 1300);
  assert.equal(state(spectator).typed, 0);
  agree(table);
  // Fill the room to the cap. Every participant sees the same renewal and peak.
  let sawPeak = false;
  for (let i = 0; i < 8; i++) {
    for (const x of table) x.k.feed('x'.repeat(30));
    await sleep(110);
    await advance(table, 5000);
    if (state(a).grand) {
      sawPeak = true;
      assert(table.every((x) => state(x).grandTime === state(a).grandTime));
    }
  }
  assert.equal(state(a).flowers.length, 38);
  assert(sawPeak);
  assert(
    state(a)
      .flowers.slice(0, 5)
      .some((f) => f.materialCount > 0)
  );
  agree(table);
  // Eight 5 s bursts can leave the 6 s checkpoint one burst behind.
  await advance(table,6100);
  agree(table);
  const full=read(), saved=JSON.parse(full.state.d);
  assert.equal(saved.bouquet.flowers.length,38);
  assert.equal(saved.bouquet.total,720);
  assert.equal(saved.bouquet.total,state(a).typed);
  assert.equal(saved.cursor.key,state(a).mp.cursor);
  assert.equal(full.state.k,saved.cursor.key);
  assert.equal(saved.hash,hash(a));
  assert.equal(Object.keys(full.events || {}).length,0);
  const peakBytes = Buffer.byteLength(full.state.d);
  assert(peakBytes < 8192, `snapshot ${peakBytes} bytes`);
  // Inspect a durable checkpoint and compare independently projected droughts.
  const priorSolo = JSON.stringify(offline.k.saved());
  await advance(table, 14900);
  agree(table);
  assert(table.every(x => state(x).dry === 1 && state(x).mound === 220 && state(x).plea === state(a).plea));
  await advance(table, 6100);
  // C misses the first rescuing event and learns it from the writer's checkpoint.
  c.filter = r => {
    for (const [key,e] of Object.entries(r.events || {})) if (e.c === '水') delete r.events[key];
    return r;
  };
  await type(a, '水');
  await advance(table, 1250);
  await advance(table, 0);
  agree(table);
  for (const x of table) {
    assert.equal(state(x).dry, .888);
    assert.equal(state(x).plea, '');
    assert.equal(x.element('toast').textContent, '阿明 澆了水');
  }
  c.filter = r => r;
  await advance(table, 6100);
  const waterSnap = JSON.parse(read().state.d);
  assert.equal(waterSnap.bouquet.water.base, 888);
  assert.equal(waterSnap.bouquet.dryRate, 24);
  assert.equal(waterSnap.hash, hash(a));
  assert.equal(JSON.stringify(a.k.saved()), priorSolo);
  const late = client();
  assert(await late.k.watch());
  await advance([...table,late], 0);
  agree([...table,late]);
  assert.equal(state(late).dry, state(a).dry);
  await type(b, '!!!!!!!!!!');
  await advance([...table,late], 1280);
  await advance([...table,late], 1500);
  assert(table.every(x => state(x).dry === 0 && state(x).mound === 0));
  agree([...table,late]);
  const before = state(a).typed,
    cluster = '👩‍🌾';
  b.element('kb').handlers.compositionend({ data: cluster.repeat(18) });
  await advance(table, 0);
  await advance(table, 1400);
  assert.equal(state(a).typed, before + 18);
  agree(table);
  const bad = read();
  bad.events ||= {};
  for (const [j, e] of [
    { s: 3, c: 'x', t: clock },
    { s: 1, c: 'x'.repeat(33), t: clock },
    { s: 1, c: 'x', t: { '.sv': 'timestamp' } },
    { s: 0, c: 'x', t: clock, k: 'unknown' }
  ].entries())
    bad.events['bad' + j] = e;
  disk.set(roomKey, JSON.stringify(bad));
  for (const channel of channels) channel.onmessage?.();
  await advance(table, 1400);
  assert.equal(state(a).typed, before + 18);
  agree(table);
  await b.k.leave();
  await c.k.leave();
  await a.k.leave();
  assert.equal(disk.has(roomKey), false);
  assert.equal(state(a).mp.mode, 'lobby');
  await a.k.solo();
  a.k.feed('x');
  assert.equal(state(a).typed, offline.k.saved().typed + 1, 'own solo shape resumes after leaving the room');
  await testRoomAttribution();
  await testRoomDirection();
  await testSharedMeaning();
  await testRoomPour();
  await testQuietRoomPetal();
  await testBrambleRoom();
  await testWeedsRoom();
  await testZhuyin();
  await testFeelingRoom();
  testRhythm();
  testArticle();
  await testJudge();
  await testLearn();
  await testUndertone();
  await testLife();
  await testFace();
  await testImagery();
  await testSoundscape();
  await testExtreme();
  await testDrama();
  await testLiving();
  await testShare();
  await testEcologySpeaks();
  await testSmoothMotion();
  await testLexicon();
  console.log(
    'Passed solo timing, seat contention, lagged three-client convergence, personal/co-written tags and discovery, late event replay, checkpoint repair, late join, spectator, reset, peak, renewal and last-leave cleanup.'
  );
  console.log('Full bouquet snapshot:', peakBytes, 'bytes');
  console.log('Passed fast curve, nine-character rescue, three-seat drought and rescue toast, dry late join, numeric solo shape, dust-only return and denied storage.');
  if (process.argv.includes('--bench')) {
    // Each timing case gets one page and its own V8 heap. The logic suite
    // creates dozens of clients, some still retained by simulated timers.
    const {execFileSync} = require('node:child_process');
    for (const name of Object.keys(benchmarks)) {
      execFileSync(process.execPath,[__filename,'--bench-case',name],{stdio:'inherit'});
    }
  }
}
async function testSmoothMotion() {
  const c = client(false, false, {benchmark:true, inspect:true, deny:true, width:800, height:600, dpr:1});
  const {k, inspect} = c;
  const hueStep = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  const rgbStep = (a, b) => Math.max(
    Math.abs((a & 255) - (b & 255)),
    Math.abs(((a >> 8) & 255) - ((b >> 8) & 255)),
    Math.abs(((a >> 16) & 255) - ((b >> 16) & 255))
  );

  // 1. Solo live growth -> emotional wilt -> recovery: posture & foliage dye glide across frames without 1-frame snaps.
  k.reset(42);
  k.feed('開心 溫暖 喜悅 幸福 ');
  k.advance(2.2);
  const warmPose = inspect.posture(0).tipY, warmLeaf = inspect.foliageState();
  k.feed('可是失去之後只剩孤單、悲傷、痛苦與絕望。');
  let maxTipJump = 0, maxLeafPoseJump = 0, maxLeafRgbJump = 0, maxHueJump = 0;
  let prevTip = warmPose, prevLeafPose = warmLeaf.pose, prevLeafRgb = warmLeaf.leaf;
  let prevHues = k.state().flowers.map(f => f.hue);
  for (let frame = 0; frame < 90; frame++) {
    k.advance(1 / 60);
    const tip = inspect.posture(0).tipY, leaf = inspect.foliageState();
    maxTipJump = Math.max(maxTipJump, Math.abs(tip - prevTip));
    maxLeafPoseJump = Math.max(maxLeafPoseJump, Math.abs(leaf.pose - prevLeafPose));
    maxLeafRgbJump = Math.max(maxLeafRgbJump, rgbStep(leaf.leaf, prevLeafRgb));
    const curFlowers = k.state().flowers;
    curFlowers.forEach((f, i) => {
      if (f.planted && f.s > .25 && i < prevHues.length) {
        maxHueJump = Math.max(maxHueJump, hueStep(f.hue, prevHues[i]));
      }
    });
    prevTip = tip; prevLeafPose = leaf.pose; prevLeafRgb = leaf.leaf;
    prevHues = curFlowers.map(f => f.hue);
  }
  const totalTipDelta = Math.abs(prevTip - warmPose);
  const totalLeafDelta = Math.abs(prevLeafPose - warmLeaf.pose);
  assert(totalTipDelta > .03 && maxTipJump < totalTipDelta * .18,
    'stem wilt glides across frames instead of 1-frame snap: maxJump=' + maxTipJump + ' total=' + totalTipDelta);
  assert(totalLeafDelta > .2 && maxLeafPoseJump < totalLeafDelta * .16,
    'foliage droop glides across frames: maxJump=' + maxLeafPoseJump + ' total=' + totalLeafDelta);
  assert(rgbStep(prevLeafRgb, warmLeaf.leaf) > 18 && maxLeafRgbJump <= 10,
    'foliage biome dye crossfades smoothly without single-frame palette jump: maxRgbJump=' + maxLeafRgbJump);
  assert(maxHueJump < 7, 'flower hues transition smoothly without per-frame jump: maxHueJump=' + maxHueJump);

  // 2. Undertone breathing stays continuous across a sudden-turn heartbeat startle.
  k.reset(5);
  k.judge.mode('llm');
  k.judge.oracle(async req => uReply(req.parts.map(t => /笑著/.test(t)
    ? uPart('哀', -50, 40, {surface:{f:'喜',v:60}, gap:2, words:[uWord('笑著','哀',-40,30), uWord('謝謝','哀',-40,30)]})
    : uPart('喜', 90, 70, {arc:'轉折', words:[uWord('狂喜','喜',90,70,'轉')]}))));
  k.feed('我笑著說謝謝。');
  await sleep(10);
  k.advance(2);
  const breathId = k.state().flowers.find(f => f.face)?.id;
  assert(breathId !== undefined, 'found breathing flower');
  let prevBreathHue = k.state().flowers.find(f => f.id === breathId).hue, maxStartleHueJump = 0;
  k.feed('忽然狂喜！');
  await sleep(10);
  for (let frame = 0; frame < 45; frame++) {
    k.advance(1 / 60);
    const h = k.state().flowers.find(f => f.id === breathId).hue;
    maxStartleHueJump = Math.max(maxStartleHueJump, hueStep(h, prevBreathHue));
    prevBreathHue = h;
  }
  assert(maxStartleHueJump < 5, 'heartbeat startle does not snap breathing flower hue: ' + maxStartleHueJump);
  k.judge.mode('lexicon'); k.judge.oracle(null);

  // 3. 38-flower replacement: retiring head holds its outgoing hue while shrinking, never flashing incoming bud hue.
  k.reset(11);
  k.feed('開心 '.repeat(145));
  k.advance(5);
  assert.equal(k.state().flowers.length, 38);
  const before38 = k.state().flowers.map(f => ({id:f.id, s:f.s, hue:f.hue}));
  k.feed('痛苦 絕望 ');
  let sawShrinking = false;
  for (let frame = 0; frame < 20; frame++) {
    k.advance(1 / 60);
    const now38 = k.state().flowers;
    for (let i = 0; i < 38; i++) {
      if (now38[i].s < before38[i].s - .05 && now38[i].s > .12) {
        sawShrinking = true;
        assert(hueStep(now38[i].hue, before38[i].hue) < 2.5,
          'retiring flower keeps its own hue while shrinking: ' + now38[i].hue + ' vs ' + before38[i].hue);
      }
    }
  }
  assert(sawShrinking, 'observed retiring flower during smooth shrink');

  // A bead that lands on a head still bowing out belongs to the bud after it, and lends it none of the old growth.
  k.feed('難過 失落 '.repeat(8));
  let caught = null;
  for (let frame = 0; frame < 2400 && caught === null; frame++) {
    if (frame && frame % 240 === 0) k.feed('難過 失落 '.repeat(8));
    k.advance(1 / 60);
    for (let slot = 0; slot < 38 && caught === null; slot++) if (inspect.landOnRetiring(slot)) caught = slot;
  }
  assert(caught !== null, 'caught a head while it was retiring');
  while (inspect.growth(caught).retiring) k.advance(1 / 60);
  const bud = inspect.growth(caught);
  assert(bud.delivered === 1 && bud.steps === 0 && bud.goal === 0 && bud.open === 0 && !bud.full, 'the new bud starts closed: ' + JSON.stringify(bud));
  assert.deepEqual(bud.chars, ['苦'], 'the new bud keeps only the letter that was its own');

  // A drooping head answers where it is drawn, not where it stood before it bent outwards.
  k.reset(42); k.feed('絕望痛苦悲傷孤單。'.repeat(4)); k.advance(4);
  const offsets = k.state().flowers.map((_, i) => inspect.headOffset(i)).filter(Number.isFinite);
  // Standing heads measure up to .034 this way, smaller ones a little more.
  assert(offsets.length >= 5 && Math.max(...offsets) < .06, 'heads answer at the end of their drawn stem: ' + Math.max(...offsets));

  // 4. Still-frame render idempotency with 3D weighted depth span.
  k.advance(2);
  const inkOnce = inspect.headInk();
  inspect.bands(); // triggers a second render() without advancing simulation time
  const inkTwice = inspect.headInk();
  assert.deepEqual(inkOnce, inkTwice, 'repeated still-frame render() produces identical head shading');
  console.log('Passed v3.8 polish: smooth solo wilt/flourish & foliage dye transitions, continuous flower hues across startles & 38-cap replacement, a closed bud after an early bead, heads that answer where they are drawn, and stateless 3D depth shading.');
}

const benchmarks = {
  desktopTurn: () => timeTurnWeather(1280,760,2),
  phoneTurn: () => timeTurnWeather(390,844,3),
  desktopObjects: () => timeTabletop(1280,760,2,23),
  phoneObjects: () => timeTabletop(390,844,3,38),
  desktopRepeats: () => timeTabletop(1280,760,2,38,true),
  phoneRepeats: () => timeTabletop(390,844,3,38,true),
  desktopMound: () => timeFullMound(1400,800,1),
  phoneMound: () => timeFullMound(390,844,2),
  desktopReadings: () => timeFlowerReadings(1400,800,1),
  phoneReadings: () => timeFlowerReadings(390,844,2)
};
if (process.argv[2] === '--only') {
  const only = {lexicon:testLexicon,learn:testLearn,smoothMotion:testSmoothMotion,pourPot:testPourPot,ecologySpeaks:testEcologySpeaks,roomBench:benchRoom,room:async()=>{await testRoomAttribution(); await testRoomDirection(); await testSharedMeaning();},share: testShare, judge: testJudge, undertone: testUndertone, life: testLife, face: testFace, imagery: testImagery, soundscape: testSoundscape, extreme: testExtreme, drama: testDrama, living: testLiving};
  assert(Object.hasOwn(only, process.argv[3]), 'unknown test');
  Promise.resolve(only[process.argv[3]]()).catch(err => { console.error(err); process.exitCode = 1; });
} else if (process.argv[2] === '--bench-case') {
  assert(Object.hasOwn(benchmarks,process.argv[3]), 'unknown frame workload');
  benchmarks[process.argv[3]]();
} else main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
