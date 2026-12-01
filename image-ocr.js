(() => {
  const imageInput = document.querySelector('#image');
  const pickImage = document.querySelector('#pick-image');
  const cancelButton = document.querySelector('#cancel-recognition');
  const imageStatus = document.querySelector('#image-status');
  const progressBar = document.querySelector('#ocr-progress');
  const review = document.querySelector('#ocr-review');
  const recognizedText = document.querySelector('#ocr-text');
  const roster = document.querySelector('#names');
  const hasEmbeddedOcr = Boolean(document.querySelector('#general-ocr-assets'));
  let requestNumber = 0;
  let cancelRecognition;

  function clearReview() {
    review.hidden = true;
    recognizedText.value = '';
  }

  function canRecognizeImage() {
    if (location.protocol === 'file:' && !hasEmbeddedOcr) {
      imageStatus.textContent = '请通过在线网站或本地 HTTP 地址打开页面，再使用图片识别。';
      return false;
    }
    return true;
  }

  function isImageType(type) {
    return type.startsWith('image/');
  }

  function cleanRecognizedText(text) {
    return text.split(/\r\n|[\r\n]/)
      .map(line => line.replace(/[^A-Za-z0-9 \t]/g, '').replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
  }

  function showProgress(percent) {
    if (!progressBar) return;
    if (percent == null) {
      progressBar.hidden = true;
      progressBar.removeAttribute('value');
      return;
    }
    progressBar.hidden = false;
    progressBar.value = Math.max(0, Math.min(100, percent));
  }

  function hideProgress() {
    if (!progressBar) return;
    progressBar.hidden = true;
    progressBar.removeAttribute('value');
  }

  async function recognizeImage(image) {
    if (!image || pickImage.disabled || !canRecognizeImage()) return;
    if (image.size > 16 * 1024 * 1024) {
      imageStatus.textContent = '图片超过 16 MB。请先裁出名单区域，再试一次。';
      return;
    }
    if (!window.HorizonGeneralOcr) {
      imageStatus.textContent = '识别引擎还没加载好。请刷新页面后再试，或手动输入名单。';
      return;
    }

    const request = ++requestNumber;
    let stopped = false;
    const abort = new AbortController();
    let interrupt;
    const interruption = new Promise((_, reject) => {
      interrupt = error => {
        stopped = true;
        abort.abort(error);
        reject(error);
      };
    });
    const isCurrent = () => request === requestNumber && !stopped;
    let stageText = '正在加载识别引擎…';
    let stagePercent = null;
    let rendered = '';
    const startedAt = performance.now();
    function renderStatus() {
      if (!isCurrent()) return;
      const percent = stagePercent == null ? '' : ' ' + Math.floor(stagePercent / 10) * 10 + '%';
      // Coarse steps keep the live region from announcing a change every second.
      const seconds = Math.floor((performance.now() - startedAt) / 5000) * 5;
      const hint = stagePercent == null && seconds >= 5 ? '（已用 ' + seconds + ' 秒）' : '';
      const size = !hasEmbeddedOcr && stagePercent == null && seconds >= 10 && /加载|下载/.test(stageText)
        ? '，首次约 13 MB'
        : '';
      const text = stageText + percent + hint + size;
      showProgress(stagePercent);
      if (text === rendered) return;
      rendered = text;
      imageStatus.textContent = text;
    }
    const ticker = setInterval(renderStatus, 1000);
    cancelRecognition = () => interrupt(new DOMException('取消识别', 'AbortError'));
    clearReview();
    pickImage.disabled = true;
    if (cancelButton) cancelButton.hidden = false;
    renderStatus();

    try {
      const result = await Promise.race([window.HorizonGeneralOcr.recognize(image, abort.signal, {
        onProgress: update => {
          if (!isCurrent() || !update) return;
          stageText = (update.label || '正在加载识别引擎') + '…';
          stagePercent = typeof update.percent === 'number' ? update.percent : null;
          renderStatus();
        },
        onRecognizing: () => {
          if (!isCurrent()) return;
          stageText = '正在检测并识别文字…';
          stagePercent = null;
          renderStatus();
        }
      }), interruption]);
      if (!isCurrent() || typeof result !== 'string') return;
      const text = cleanRecognizedText(result);
      if (!text) {
        imageStatus.textContent = '没有识别到文字。可以试试更清晰的截图，或裁出昵称所在区域。';
        return;
      }
      recognizedText.value = text;
      review.hidden = false;
      imageStatus.textContent = '识别出 ' + text.split('\n').length + ' 行，请核对漏行、空格和大小写。';
      if (document.activeElement === document.body) recognizedText.focus({preventScroll: true});
    } catch (error) {
      if (request === requestNumber) {
        if (error?.name === 'AbortError') imageStatus.textContent = '已取消识别，可以重新选择图片。';
        else if (error?.name === 'TimeoutError') imageStatus.textContent = hasEmbeddedOcr
          ? '识别超时。请重试，或手动输入名单。'
          : '识别超时。首次识别需要下载约 13 MB 识别引擎，网络较慢时请保持页面打开后重试；也可以手动输入名单。';
        else imageStatus.textContent = hasEmbeddedOcr
          ? '图片识别失败。请换一张清晰的 PNG、JPG 或 WebP 图片重试。'
          : '图片识别失败。请检查网络后重试，或换一张清晰的 PNG、JPG 或 WebP 图片。';
      }
    } finally {
      stopped = true;
      clearInterval(ticker);
      hideProgress();
      if (request === requestNumber) {
        cancelRecognition = undefined;
        pickImage.disabled = false;
        if (cancelButton) {
          if (document.activeElement === cancelButton) pickImage.focus({preventScroll: true});
          cancelButton.hidden = true;
        }
      }
    }
  }

  cancelButton?.addEventListener('click', () => cancelRecognition?.());

  pickImage.addEventListener('click', () => {
    if (canRecognizeImage()) imageInput.click();
  });

  imageInput.addEventListener('change', () => {
    const file = imageInput.files[0];
    imageInput.value = '';
    void recognizeImage(file);
  });

  document.addEventListener('paste', event => {
    const data = event.clipboardData;
    if (!data || event.defaultPrevented) return;
    const item = Array.from(data.items).find(entry => entry.kind === 'file' && isImageType(entry.type));
    const image = item?.getAsFile() ?? Array.from(data.files).find(file => isImageType(file.type));
    if (!image) return;
    event.preventDefault();
    void recognizeImage(image);
  });

  document.querySelector('#import-names').addEventListener('click', () => {
    const imported = recognizedText.value.split(/\r\n|[\n\r]/).map(line => line.trim()).filter(Boolean);
    if (!imported.length) {
      imageStatus.textContent = '请先在识别结果里保留至少一行昵称。';
      recognizedText.focus();
      return;
    }
    roster.value = [roster.value.trim(), ...imported].filter(Boolean).join('\n');
    roster.dispatchEvent(new Event('input', {bubbles: true}));
    clearReview();
    imageStatus.textContent = '已追加 ' + imported.length + ' 行到名单。';
    roster.focus();
  });

  document.querySelector('#discard-text').addEventListener('click', () => {
    clearReview();
    imageStatus.textContent = '';
    pickImage.focus();
  });

  function resetImageState() {
    requestNumber++;
    cancelRecognition?.();
    cancelRecognition = undefined;
    if (cancelButton) cancelButton.hidden = true;
    imageInput.value = '';
    pickImage.disabled = false;
    imageStatus.textContent = '';
    hideProgress();
    clearReview();
  }
  window.addEventListener('pagehide', resetImageState);
  window.addEventListener('pageshow', event => {
    if (event.persisted) resetImageState();
  });
})();
