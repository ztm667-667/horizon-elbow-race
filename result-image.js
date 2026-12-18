(() => {
  const nameFontSize = 21;
  const nameLineHeight = 27;
  const cardPadding = 16;
  const columnGap = 20;
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;

  function wrapName(context, name, width) {
    const characters = segmenter
      ? Array.from(segmenter.segment(name), item => item.segment)
      : Array.from(name);
    const lines = [];
    let line = '';
    for (const character of characters) {
      if (line && context.measureText(line + character).width > width) {
        lines.push(line);
        line = '';
      }
      line += character;
    }
    lines.push(line);
    return lines;
  }

  window.createRaceResultImage = (cards, roleAgreement = '') => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');

    const theme = getComputedStyle(document.documentElement);
    const color = property => theme.getPropertyValue(property).trim();
    const fontFamily = theme.fontFamily;
    const margin = 28;
    const width = 620;
    const cardWidth = width - margin * 2;
    const logo = document.querySelectorAll('#skytrace-shape path');
    const font = (weight, size) => { context.font = weight + ' ' + size + 'px ' + fontFamily; };
    const cardGap = 11;
    const headerHeight = 116;

    font(750, nameFontSize);
    const groups = Array.from(cards, card => {
      const title = card.querySelector('h3')?.textContent;
      const note = card.querySelector('.free-note')?.textContent;
      const drivers = Array.from(card.querySelectorAll('.driver'), driver => {
        const role = driver.querySelector('.role');
        const name = driver.querySelector('.driver-name');
        return {
          label: role?.textContent,
          direction: getComputedStyle(name).direction,
          name: name.textContent
        };
      });
      const columnWidth = (cardWidth - cardPadding * 2 - columnGap * (drivers.length - 1)) / drivers.length;
      for (const driver of drivers) driver.lines = wrapName(context, driver.name, columnWidth);
      const badgeOffset = drivers.some(driver => driver.label) ? 34 : 0;
      const driverHeight = badgeOffset + nameLineHeight * Math.max(...drivers.map(driver => driver.lines.length));
      const height = cardPadding * 2 + (title ? 26 : 0) + driverHeight + (note ? 24 : 0);
      return {title, note, drivers, columnWidth, badgeOffset, driverHeight, height};
    });

    const height = headerHeight + margin + groups.reduce((sum, group) => sum + group.height + cardGap, -cardGap);
    // Keep very tall results within common canvas limits while retaining every group.
    const scale = Math.min(2, 4096 / height);
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    context.scale(canvas.width / width, canvas.height / height);
    context.textBaseline = 'top';
    context.textAlign = 'left';

    function text(value, x, y, ink, weight, size) {
      font(weight, size);
      context.fillStyle = ink;
      context.fillText(value, x, y);
    }

    function rectangle(x, y, w, h, radius, fill, stroke) {
      context.beginPath();
      if (typeof context.roundRect === 'function') context.roundRect(x, y, w, h, radius);
      else context.rect(x, y, w, h);
      context.fillStyle = fill;
      context.fill();
      if (stroke) {
        context.strokeStyle = stroke;
        context.stroke();
      }
    }

    const gradient = context.createLinearGradient(0, 0, 0, 280);
    gradient.addColorStop(0, color('--canvas-top'));
    gradient.addColorStop(1, color('--canvas'));
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
    text('地平线肘击赛 · 分组结果', margin, 32, color('--ink'), 750, 26);
    text(roleAgreement, margin, 69, color('--muted'), 500, 15);
    context.save();
    context.translate(width - margin - 116, 39);
    context.scale(116 / 2077, 116 / 2077);
    context.fillStyle = color('--wordmark');
    for (const path of logo) context.fill(new Path2D(path.getAttribute('d')));
    context.restore();
    rectangle(margin, 94, 47, 3, 1, color('--wordmark'));
    rectangle(margin + 52, 94, 17, 3, 1, color('--grade-b'));

    let y = headerHeight;
    for (const group of groups) {
      rectangle(margin, y, cardWidth, group.height, 14, color('--surface'), color('--border'));
      let contentY = y + cardPadding;
      if (group.title) {
        text(group.title, margin + cardPadding, contentY, color('--muted'), 700, 15);
        contentY += 26;
      }
      group.drivers.forEach((driver, index) => {
        const x = margin + cardPadding + index * (group.columnWidth + columnGap);
        if (index) rectangle(x - columnGap / 2, contentY, 1, group.driverHeight, 0, color('--border'));
        if (driver.label) {
          font(750, 14);
          const badgeWidth = Math.ceil(context.measureText(driver.label).width) + 16;
          rectangle(x, contentY, badgeWidth, 24, 5, color('--grade-s1'));
          text(driver.label, x + 8, contentY + 4, color('--role-ink'), 750, 14);
        }
        context.save();
        context.direction = driver.direction;
        driver.lines.forEach((line, row) => {
          text(line, x, contentY + group.badgeOffset + row * nameLineHeight, color('--ink'), 750, nameFontSize);
        });
        context.restore();
      });
      if (group.note) {
        text(group.note, margin + cardPadding, contentY + group.driverHeight + 5, color('--muted'), 500, 15);
      }
      y += group.height + cardGap;
    }

    return new Promise((resolve, reject) => {
      canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('PNG encoding failed'));
      }, 'image/png');
    });
  };
})();
