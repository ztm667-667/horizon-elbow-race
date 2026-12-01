// PaddleOCR's canvas adapter uses DOM constructors. Provide their worker
// equivalents in this isolated scope; the main document is unaffected.
self.document = {createElement: () => new OffscreenCanvas(1, 1)};
self.HTMLCanvasElement = OffscreenCanvas;
self.HTMLImageElement = class {};

// Decoded byte counts of the shipped runtime. They only drive the progress
// bar; a mismatch can never break loading.
const expectedBytes = {
  engine: 10565163,
  wasm: 14848852,
  loader: 9182,
  detection: 1792000,
  recognition: 4526080
};
const order = ['engine', 'wasm', 'loader', 'detection', 'recognition'];
const stageOf = {engine: 'runtime', wasm: 'runtime', loader: 'runtime', detection: 'models', recognition: 'models'};

let enginePromise = null;
let fatalReported = false;
let lastReport = {stage: '', percent: -1, at: 0};
const queue = [];
const cancelled = new Set();
let draining = false;

function post(message) {
  self.postMessage(message);
}

function describe(error) {
  return error instanceof Error ? error.message : String(error);
}

function report(stage, loaded, total, percent) {
  const now = Date.now();
  if (stage === lastReport.stage && percent === lastReport.percent && now - lastReport.at < 400) return;
  lastReport = {stage, percent, at: now};
  post({type: 'progress', stage, loaded, total, percent});
}

// Stream the response once so the browser caches it; the engine then re-reads
// the same URL from cache. Bytes are counted, not retained.
async function download(url, expected, onLoaded) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('无法下载识别资源（HTTP ' + response.status + '）');
  if (!response.body) {
    onLoaded(expected);
    return;
  }
  const reader = response.body.getReader();
  let loaded = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    loaded += value.byteLength;
    onLoaded(Math.min(loaded, expected));
  }
}

async function loadAssets(assets) {
  const total = order.reduce((sum, key) => sum + expectedBytes[key], 0);
  let done = 0;
  for (const key of order) {
    const asset = assets[key];
    if (typeof asset !== 'string') {
      done += expectedBytes[key];
      continue;
    }
    const stage = stageOf[key];
    report(stage, done, total, Math.min(99, Math.max(1, Math.round(done / total * 100))));
    await download(asset, expectedBytes[key], loaded => {
      const current = done + loaded;
      report(stage, current, total, Math.min(99, Math.max(1, Math.round(current / total * 100))));
    });
    done += expectedBytes[key];
  }
}

async function createEngine(assets) {
  await loadAssets(assets);
  // The single-file build ships each asset as bytes; turn them into URLs once.
  for (const [name, asset] of Object.entries(assets)) {
    if (typeof asset === 'string') continue;
    assets[name] = URL.createObjectURL(new Blob([asset.bytes], {type: asset.type}));
  }
  report('init', 0, 0, null);
  const {PaddleOCR} = await import(assets.engine);
  return PaddleOCR.create({
    textDetectionModelName: 'PP-OCRv6_tiny_det',
    textRecognitionModelName: 'PP-OCRv6_tiny_rec',
    textDetectionModelAsset: {url: assets.detection},
    textRecognitionModelAsset: {url: assets.recognition},
    ortOptions: {backend: 'wasm', numThreads: 1, wasmPaths: {wasm: assets.wasm, mjs: assets.loader}}
  });
}

function lineBounds(poly, canvas) {
  const xs = poly.map(point => point[0]);
  const ys = poly.map(point => point[1]);
  const left = Math.max(0, Math.floor(Math.min(...xs)));
  const top = Math.max(0, Math.floor(Math.min(...ys)));
  const right = Math.min(canvas.width, Math.ceil(Math.max(...xs)));
  const bottom = Math.min(canvas.height, Math.ceil(Math.max(...ys)));
  return {left, top, width: right - left, height: bottom - top};
}

function coloredSuffix(canvas, line) {
  const text = line.text.trim();
  const match = /^(.+\S)\s+[A-Za-z0-9]$/.exec(text);
  if (!match || !line.poly?.length) return null;
  const {left, top, width, height} = lineBounds(line.poly, canvas);
  if (width < 32 || height < 12) return null;

  const context = canvas.getContext('2d', {willReadFrequently: true});
  const {data} = context.getImageData(left, top, width, height);
  const colorCut = Math.floor(width * .65);
  let coloredPrefixPixels = 0;
  let coloredSuffixPixels = 0;
  let firstColorColumn = width;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const r = data[offset], g = data[offset + 1], b = data[offset + 2];
      if (Math.max(r, g, b) - Math.min(r, g, b) < 52) continue;
      if (x < colorCut) coloredPrefixPixels++;
      else {
        coloredSuffixPixels++;
        firstColorColumn = Math.min(firstColorColumn, x);
      }
    }
  }
  if (coloredPrefixPixels > width * height * .025 || coloredSuffixPixels < height) return null;
  // Run OCR again with the colored area masked. Accept the shorter reading only
  // when recognition independently agrees on the rest of the text.
  const cropWidth = firstColorColumn - Math.ceil(height * .12);
  if (cropWidth < colorCut) return null;
  const margin = 10;
  const crop = new OffscreenCanvas(cropWidth + margin * 2, height + margin * 2);
  const output = crop.getContext('2d');
  output.fillStyle = '#ffffff';
  output.fillRect(0, 0, crop.width, crop.height);
  output.drawImage(canvas, left, top, cropWidth, height, margin, margin, cropWidth, height);
  return {crop, prefix: match[1]};
}

async function runJob(engine, {id, image}) {
  if (cancelled.has(id)) return '';
  const bitmap = await createImageBitmap(image);
  try {
    if (cancelled.has(id)) return '';
    post({type: 'recognizing', id});
    const longEdge = Math.max(bitmap.width, bitmap.height);
    const scale = longEdge < 650 ? 1.5 : Math.min(1, 2048 / longEdge);
    const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
    canvas.getContext('2d', {willReadFrequently: true}).drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const [result] = await engine.predict(canvas);
    const lines = [];
    for (const line of result.items) {
      if (cancelled.has(id)) break;
      if (line.score < .35) continue;
      const suffix = coloredSuffix(canvas, line);
      if (suffix) {
        try {
          const [retry] = await engine.predict(suffix.crop);
          const read = retry.items.map(item => item.text.trim()).join(' ');
          if (read === suffix.prefix) {
            lines.push(read);
            continue;
          }
        } catch {
          // A refinement failure should still leave the original line available for review.
        }
      }
      lines.push(line.text.trim());
    }
    return lines.join('\n');
  } finally {
    bitmap.close();
  }
}

async function drain() {
  if (draining) return;
  draining = true;
  while (queue.length) {
    const job = queue.shift();
    try {
      if (!enginePromise) throw new Error('识别引擎尚未启动');
      const engine = await enginePromise;
      const text = await runJob(engine, job);
      post({type: 'result', id: job.id, text});
    } catch (error) {
      post({type: 'error', id: job.id, message: describe(error)});
    } finally {
      cancelled.delete(job.id);
    }
  }
  draining = false;
}

self.onmessage = ({data}) => {
  if (!data) return;
  if (data.type === 'init') {
    if (enginePromise) return;
    enginePromise = createEngine(data.assets).then(engine => {
      post({type: 'ready'});
      return engine;
    });
    enginePromise.catch(error => {
      if (fatalReported) return;
      fatalReported = true;
      post({type: 'fatal', message: describe(error)});
    });
    return;
  }
  if (data.type === 'recognize') {
    queue.push(data);
    void drain();
    return;
  }
  if (data.type === 'cancel') {
    cancelled.add(data.id);
  }
};
