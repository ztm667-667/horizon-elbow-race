(() => {
  const files = {
    worker: 'worker.mjs',
    engine: 'engine.mjs',
    wasm: 'ort-wasm-simd-threaded.wasm',
    loader: 'ort-wasm-simd-threaded.mjs',
    detection: 'PP-OCRv6_tiny_det_onnx_infer.tar',
    recognition: 'PP-OCRv6_tiny_rec_onnx_infer.tar'
  };
  const labels = {
    runtime: '正在下载识别引擎',
    models: '正在下载识别模型',
    init: '正在初始化识别引擎'
  };
  // Longest silence tolerated while loading, and while a recognition runs.
  const loadingIdle = 20_000;
  const workingIdle = 45_000;

  let worker = null;
  let ready = null;
  let readySettled = false;
  let resolveReady = null;
  let rejectReady = null;
  let nextId = 1;
  let lastActivity = 0;
  let watchdog = null;
  const pending = new Map();
  const progressListeners = new Set();

  function buildAssets() {
    const list = {};
    const transfer = [];
    const embedded = document.querySelector('#general-ocr-assets');
    if (!embedded) {
      const root = new URL('./ocr/general/', location.href);
      for (const [name, file] of Object.entries(files)) list[name] = new URL(file, root).href;
      return {list, transfer};
    }
    for (const [name, file] of Object.entries(files)) {
      const data = embedded.content.querySelector('[data-ocr="' + name + '"]').textContent;
      const bytes = typeof Uint8Array.fromBase64 === 'function'
        ? Uint8Array.fromBase64(data)
        : Uint8Array.from(atob(data), char => char.charCodeAt(0));
      const type = file.endsWith('.mjs') ? 'text/javascript'
        : file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream';
      if (name === 'worker') {
        list.worker = URL.createObjectURL(new Blob([bytes], {type}));
      } else {
        list[name] = {bytes, type};
        transfer.push(bytes.buffer);
      }
    }
    return {list, transfer};
  }

  function notify(update) {
    for (const listener of progressListeners) listener(update);
  }

  function stop() {
    clearInterval(watchdog);
    watchdog = null;
    const current = worker;
    worker = null;
    current?.terminate();
  }

  function fail(error) {
    const entries = [...pending.values()];
    pending.clear();
    for (const entry of entries) {
      entry.cleanup();
      entry.reject(error);
    }
    if (!readySettled) rejectReady?.(error);
    readySettled = false;
    ready = null;
    resolveReady = null;
    rejectReady = null;
    lastActivity = 0;
    stop();
  }

  function checkIdle() {
    if (!worker || !lastActivity) return;
    // An idle page keeps its warm engine; only loading and running jobs are timed.
    if (readySettled && pending.size === 0) return;
    const limit = readySettled ? workingIdle : loadingIdle;
    if (Date.now() - lastActivity <= limit) return;
    fail(new DOMException(readySettled ? '通用识别没有响应' : '通用识别加载超时', 'TimeoutError'));
  }

  function onMessage({data}) {
    if (!data) return;
    lastActivity = Date.now();
    if (data.type === 'progress') {
      notify({
        label: labels[data.stage] || '正在加载识别引擎',
        percent: typeof data.percent === 'number' ? data.percent : null,
        loaded: data.loaded,
        total: data.total
      });
      return;
    }
    if (data.type === 'ready') {
      readySettled = true;
      resolveReady?.();
      resolveReady = null;
      rejectReady = null;
      return;
    }
    if (data.type === 'recognizing') {
      pending.get(data.id)?.onRecognizing?.();
      return;
    }
    if (data.type === 'result') {
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      entry.cleanup();
      entry.resolve(data.text);
      return;
    }
    if (data.type === 'error') {
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      entry.cleanup();
      entry.reject(new Error(data.message || '通用识别失败'));
      return;
    }
    if (data.type === 'fatal') {
      fail(new Error(data.message || '通用识别引擎加载失败'));
    }
  }

  function start() {
    if (worker && ready) return ready;
    const built = buildAssets();
    lastActivity = Date.now();
    readySettled = false;
    ready = new Promise((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    worker = new Worker(built.list.worker);
    worker.onmessage = onMessage;
    worker.onerror = event => fail(new Error(event.message || '通用识别进程已停止'));
    worker.onmessageerror = () => fail(new Error('无法读取通用识别结果'));
    const assets = {};
    for (const [name, asset] of Object.entries(built.list)) {
      if (typeof asset === 'string') assets[name] = asset;
      else assets[name] = {bytes: asset.bytes, type: asset.type};
    }
    worker.postMessage({type: 'init', assets}, built.transfer);
    clearInterval(watchdog);
    watchdog = setInterval(checkIdle, 1000);
    return ready;
  }

  function recognize(image, signal, handlers) {
    if (typeof OffscreenCanvas !== 'function' || typeof createImageBitmap !== 'function') {
      return Promise.reject(new Error('通用识别需要浏览器的 OffscreenCanvas'));
    }
    const options = typeof handlers === 'function' ? {onRecognizing: handlers} : (handlers || {});
    if (signal?.aborted) return Promise.reject(signal.reason);
    const id = nextId++;
    return new Promise((resolve, reject) => {
      let settled = false;
      const entry = {
        onRecognizing: options.onRecognizing,
        resolve: value => {
          settled = true;
          resolve(value);
        },
        reject: error => {
          settled = true;
          reject(error);
        },
        cleanup: () => {
          progressListeners.delete(listener);
          signal?.removeEventListener('abort', onAbort);
        }
      };
      const listener = update => {
        if (!settled) options.onProgress?.(update);
      };
      progressListeners.add(listener);
      const onAbort = () => {
        if (settled) return;
        const reason = signal.reason;
        pending.delete(id);
        entry.cleanup();
        if (readySettled && worker) worker.postMessage({type: 'cancel', id});
        else fail(reason);
        entry.reject(reason);
      };
      signal?.addEventListener('abort', onAbort, {once: true});
      pending.set(id, entry);
      start().then(() => {
        if (!pending.has(id) || !worker) return;
        worker.postMessage({type: 'recognize', id, image});
      }, error => {
        if (!pending.has(id)) return;
        pending.delete(id);
        entry.cleanup();
        entry.reject(error);
      });
    });
  }

  window.HorizonGeneralOcr = {recognize};
})();
