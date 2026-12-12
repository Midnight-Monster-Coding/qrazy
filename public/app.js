/* QRAZY — no login, no upload, everything happens in the browser. */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const SAMPLE = 'https://your-awesome-link.com';
  const RATIOS = { '1:1': 1, '4:5': 1.25, '9:16': 16 / 9 };
  const STORE_KEY = 'qrazy.collection.v1';
  const PREVIEW_W = 720;

  // UTF-8 so non-Latin text (Hindi, Kannada, emoji…) encodes correctly
  if (window.qrcode && qrcode.stringToBytesFuncs && qrcode.stringToBytesFuncs['UTF-8']) {
    qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
  }

  /* ------------------------------------------------------------------ state */
  const DEFAULTS = {
    type: 'url',
    fields: {
      url: '', text: '',
      ssid: '', wpass: '', wenc: 'WPA', whidden: false,
      cname: '', corg: '', cphone: '', cemail: '', curl: '',
      eto: '', esub: '', ebody: '',
      phone: ''
    },
    dots: 'rounded', eyes: 'rounded',
    fg: '#171717', fg2: '#ff6338', grad: false, eyeColor: '#171717',
    bg: '#f5f0e6', transparent: false,
    ratio: '1:1', scale: 70, plateOpacity: 100,
    zoom: 100, px: 50, py: 50, dim: 0,
    label: 'SCAN ME', plate: 'square', outline: true,
    logoSize: 22, logoShape: 'circle', logoPad: true, logoMatch: true,
    ecc: 'M', res: '2160',
    dynamic: false, dyn: null   // dyn = { slug, token, url } once the short link exists
  };
  const clone = o => JSON.parse(JSON.stringify(o));
  const state = clone(DEFAULTS);

  let photo = null, photoURL = '';
  let logoImg = null, logoData = '', eccBefore = 'M';
  let qrKey = '', qrObj = null;

  const canvas = $('#qrCanvas');

  /* ---------------------------------------------------------------- helpers */
  let toastTimer;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
  }

  function luminance(hex) {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(v => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }
  function contrast(a, b) {
    const la = luminance(a), lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  }

  function parseHex(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function toHex(r, g, b) {
    return '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }
  function mix(a, b, t) {
    const x = parseHex(a), y = parseHex(b);
    return toHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
  }
  function ensureContrast(hex, bg, min) {
    if (luminance(bg) < 0.25) return hex;
    for (let i = 0; i < 12 && contrast(hex, bg) < min; i++) hex = mix(hex, '#000000', 0.14);
    return hex;
  }

  // Most prominent saturated color of the logo (ignores white, transparent and gray)
  function dominantColor(src) {
    const s = 48, c = document.createElement('canvas');
    c.width = c.height = s;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(src, 0, 0, s, s);
    const d = x.getImageData(0, 0, s, s).data;
    const map = new Map();
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 140) continue;
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mn > 228) continue;
      const chroma = mx - mn;
      const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
      const w = chroma < 24 ? 0.05 : 1 + chroma / 40;
      let e = map.get(key);
      if (!e) { e = { w: 0, r: 0, g: 0, b: 0, ch: 0 }; map.set(key, e); }
      e.w += w; e.r += r * w; e.g += g * w; e.b += b * w; e.ch += chroma * w;
    }
    let best = null;
    map.forEach(e => { if (!best || e.w > best.w) best = e; });
    if (!best || best.ch / best.w < 28) return null;
    return toHex(best.r / best.w, best.g / best.w, best.b / best.w);
  }

  function matchColors() {
    if (!logoImg) return;
    const dom = dominantColor(logoImg);
    if (dom) {
      state.eyeColor = ensureContrast(dom, state.bg, 4.5);
      state.fg = ensureContrast(mix(dom, '#111111', 0.8), state.bg, 8);
      toast('Colors matched to your logo.');
    } else {
      state.eyeColor = '#171717'; state.fg = '#171717';
      toast('Your logo is black and white, so the code stays ink.');
    }
    state.grad = false;
    if (checkScan() === false) autoFix();
    syncUI(); schedule();
  }

  /* ---------------------------------------------------------------- payload */
  function currentPayload() {
    const f = state.fields;
    switch (state.type) {
      case 'url': {
        if (state.dynamic) return state.dyn ? shortLink(state.dyn.slug) : '';
        let u = f.url.trim();
        if (!u) return '';
        if (!/^(https?:\/\/|mailto:|tel:|sms:|geo:|wifi:)/i.test(u)) u = 'https://' + u;
        return u;
      }
      case 'text':
        return f.text.trim() ? f.text : '';
      case 'wifi': {
        if (!f.ssid.trim()) return '';
        const esc = s => s.replace(/([\\;,:"])/g, '\\$1');
        const open = f.wenc === 'nopass';
        return `WIFI:T:${f.wenc};S:${esc(f.ssid)};${open ? '' : 'P:' + esc(f.wpass) + ';'}H:${f.whidden ? 'true' : 'false'};;`;
      }
      case 'contact': {
        if (!f.cname.trim() && !f.cphone.trim() && !f.cemail.trim()) return '';
        const lines = ['BEGIN:VCARD', 'VERSION:3.0', 'FN:' + (f.cname.trim() || f.cphone.trim() || f.cemail.trim())];
        if (f.corg.trim()) lines.push('ORG:' + f.corg.trim());
        if (f.cphone.trim()) lines.push('TEL:' + f.cphone.trim());
        if (f.cemail.trim()) lines.push('EMAIL:' + f.cemail.trim());
        if (f.curl.trim()) lines.push('URL:' + (/^https?:\/\//i.test(f.curl.trim()) ? f.curl.trim() : 'https://' + f.curl.trim()));
        lines.push('END:VCARD');
        return lines.join('\n');
      }
      case 'email': {
        if (!f.eto.trim()) return '';
        const q = [];
        if (f.esub.trim()) q.push('subject=' + encodeURIComponent(f.esub.trim()));
        if (f.ebody.trim()) q.push('body=' + encodeURIComponent(f.ebody.trim()));
        return 'mailto:' + f.eto.trim() + (q.length ? '?' + q.join('&') : '');
      }
      case 'phone':
        return f.phone.trim() ? 'tel:' + f.phone.replace(/[\s()-]+/g, '') : '';
    }
    return '';
  }

  // A logo in the middle needs the strongest error correction
  const effEcc = () => (logoImg ? 'H' : state.ecc);

  function logoZone(n, m, ox, oy) {
    const full = n * m;
    const box = full * state.logoSize / 100;
    return { cx: ox + full / 2, cy: oy + full / 2, box, pad: m * 0.7, half: box / 2 + m * 0.7, shape: state.logoShape };
  }
  function inZone(z, x, y) {
    const dx = Math.abs(x - z.cx), dy = Math.abs(y - z.cy);
    return z.shape === 'circle' ? Math.hypot(dx, dy) <= z.half : (dx <= z.half && dy <= z.half);
  }
  function drawLogo(ctx, z) {
    const { cx, cy, box, pad, shape } = z, half = box / 2;
    const path = r => {
      ctx.beginPath();
      if (shape === 'circle') ctx.arc(cx, cy, r, 0, Math.PI * 2);
      else rrPath(ctx, cx - r, cy - r, 2 * r, 2 * r, shape === 'rounded' ? r * 0.36 : 0);
    };
    if (state.logoPad) { path(half + pad); ctx.fillStyle = state.bg; ctx.fill(); }
    ctx.save();
    path(half); ctx.clip();
    const iw = logoImg.width || 200, ih = logoImg.height || 200;
    const sc = Math.min(box / iw, box / ih);
    ctx.drawImage(logoImg, cx - iw * sc / 2, cy - ih * sc / 2, iw * sc, ih * sc);
    ctx.restore();
  }

  function getQR(data, ecc) {
    const key = ecc + '|' + data;
    if (key === qrKey && qrObj) return qrObj;
    const qr = qrcode(0, ecc);
    qr.addData(data);
    qr.make();
    qrKey = key;
    qrObj = qr;
    return qr;
  }

  /* --------------------------------------------------------- drawing utils */
  function rrPath(ctx, x, y, w, h, r) {
    let [tl, tr, br, bl] = Array.isArray(r) ? r : [r, r, r, r];
    ctx.moveTo(x + tl, y);
    ctx.lineTo(x + w - tr, y); ctx.arcTo(x + w, y, x + w, y + tr, tr);
    ctx.lineTo(x + w, y + h - br); ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
    ctx.lineTo(x + bl, y + h); ctx.arcTo(x, y + h, x, y + h - bl, bl);
    ctx.lineTo(x, y + tl); ctx.arcTo(x, y, x + tl, y, tl);
    ctx.closePath();
  }

  function eyeRadius(style, size) {
    switch (style) {
      case 'rounded': return size * 0.28;
      case 'circle': return size / 2;
      case 'leaf': return [size / 2, 0, size / 2, 0];
      default: return 0;
    }
  }

  function drawDot(ctx, style, x, y, m) {
    switch (style) {
      case 'square':
        ctx.fillRect(x, y, m + 0.5, m + 0.5);
        break;
      case 'rounded':
        ctx.beginPath(); rrPath(ctx, x, y, m, m, m * 0.32); ctx.fill();
        break;
      case 'dots':
        ctx.beginPath(); ctx.arc(x + m / 2, y + m / 2, m * 0.46, 0, Math.PI * 2); ctx.fill();
        break;
      case 'diamond':
        ctx.beginPath();
        ctx.moveTo(x + m / 2, y); ctx.lineTo(x + m, y + m / 2);
        ctx.lineTo(x + m / 2, y + m); ctx.lineTo(x, y + m / 2);
        ctx.closePath(); ctx.fill();
        break;
    }
  }

  function isEye(r, c, n) {
    return (r < 7 && c < 7) || (r < 7 && c >= n - 7) || (r >= n - 7 && c < 7);
  }

  /* ----------------------------------------------------------------- render */
  // Draws the full design onto `cv` at width W. Returns info or null when the content can't fit.
  function render(cv, W) {
    const payload = currentPayload();
    const data = payload || SAMPLE;
    let qr;
    try { qr = getQR(data, effEcc()); } catch (e) { return null; }

    const ratio = RATIOS[state.ratio] || 1;
    const H = Math.round(W * ratio);
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, W, H);

    const n = qr.getModuleCount();
    const quiet = 3;
    const hasPhoto = !!photo;
    const label = state.label.trim();

    // 1. backdrop
    if (hasPhoto) {
      const iw = photo.naturalWidth, ih = photo.naturalHeight;
      const base = Math.max(W / iw, H / ih) * (state.zoom / 100);
      const dw = iw * base, dh = ih * base;
      ctx.drawImage(photo, (W - dw) * state.px / 100, (H - dh) * state.py / 100, dw, dh);
      if (state.dim > 0) {
        ctx.fillStyle = `rgba(0,0,0,${state.dim / 100})`;
        ctx.fillRect(0, 0, W, H);
      }
    } else if (!state.transparent) {
      ctx.fillStyle = state.bg;
      ctx.fillRect(0, 0, W, H);
    }

    // 2. layout of the card (QR + quiet zone + optional label strip)
    const plateW = W * state.scale / 100;
    const m = plateW / (n + quiet * 2);
    const labelH = label ? plateW * 0.13 : 0;
    const totalH = plateW + labelH;
    const px = (W - plateW) / 2;
    const py = (H - totalH) / 2;
    const rad = state.plate === 'round' ? plateW * 0.05 : 0;
    const ink = '#171717';

    // hard shadow
    if (state.outline && hasPhoto) {
      const d = Math.max(3, W * 0.012);
      ctx.fillStyle = ink;
      ctx.beginPath(); rrPath(ctx, px + d, py + d, plateW, totalH, rad); ctx.fill();
    }

    // card
    ctx.save();
    ctx.beginPath(); rrPath(ctx, px, py, plateW, totalH, rad); ctx.clip();
    if (hasPhoto || !state.transparent) {
      ctx.globalAlpha = hasPhoto ? state.plateOpacity / 100 : 1;
      ctx.fillStyle = state.bg;
      ctx.fillRect(px, py, plateW, totalH);
      ctx.globalAlpha = 1;
    }
    if (label) {
      const sy = py + plateW;
      ctx.fillStyle = state.fg;
      ctx.fillRect(px, sy, plateW, labelH);
      let fs = labelH * 0.46;
      const fam = '"Space Grotesk", "Helvetica Neue", Arial, sans-serif';
      ctx.font = `700 ${fs}px ${fam}`;
      if ('letterSpacing' in ctx) ctx.letterSpacing = (fs * 0.12) + 'px';
      const maxW = plateW * 0.86;
      const w = ctx.measureText(label).width;
      if (w > maxW) { fs *= maxW / w; ctx.font = `700 ${fs}px ${fam}`; if ('letterSpacing' in ctx) ctx.letterSpacing = (fs * 0.12) + 'px'; }
      ctx.fillStyle = state.bg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + plateW / 2, sy + labelH / 2 + fs * 0.04);
      if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    }
    ctx.restore();

    if (state.outline) {
      ctx.strokeStyle = ink;
      ctx.lineWidth = Math.max(2, W * 0.005);
      ctx.beginPath(); rrPath(ctx, px, py, plateW, totalH, rad); ctx.stroke();
    }

    // 3. the code itself
    const ox = px + quiet * m, oy = py + quiet * m;
    if (state.grad) {
      const g = ctx.createLinearGradient(ox, oy, ox + n * m, oy + n * m);
      g.addColorStop(0, state.fg); g.addColorStop(1, state.fg2);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = state.fg;
    }
    const zone = logoImg ? logoZone(n, m, ox, oy) : null;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (isEye(r, c, n) || !qr.isDark(r, c)) continue;
        if (zone && inZone(zone, ox + c * m + m / 2, oy + r * m + m / 2)) continue;
        drawDot(ctx, state.dots, ox + c * m, oy + r * m, m);
      }
    }

    ctx.fillStyle = state.eyeColor;
    [[0, 0], [0, n - 7], [n - 7, 0]].forEach(([r, c]) => {
      const x = ox + c * m, y = oy + r * m;
      ctx.beginPath();
      rrPath(ctx, x, y, 7 * m, 7 * m, eyeRadius(state.eyes, 7 * m));
      rrPath(ctx, x + m, y + m, 5 * m, 5 * m, eyeRadius(state.eyes, 5 * m));
      ctx.fill('evenodd');
      ctx.beginPath();
      rrPath(ctx, x + 2 * m, y + 2 * m, 3 * m, 3 * m, eyeRadius(state.eyes, 3 * m));
      ctx.fill();
    });

    if (zone) drawLogo(ctx, zone);

    return { n, payload, plateFrac: state.scale / 100, hasPhoto };
  }

  function flatten(src) {
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const x = c.getContext('2d');
    x.fillStyle = '#fff';
    x.fillRect(0, 0, c.width, c.height);
    x.drawImage(src, 0, 0);
    return c;
  }

  /* ------------------------------------------------------------- scheduling */
  let raf = 0, scanTimer = 0, lastInfo = null;
  let animTimer = 0, doneTimer = 0, lastAnimPayload = '';

  // Dim the code while the content changes, then "print" it with a scan bar and stamp it.
  function onPayloadChange(p) {
    const stage = $('#stage');
    clearTimeout(animTimer); clearTimeout(doneTimer);
    stage.classList.remove('building', 'stamped');
    if (!p) { stage.classList.remove('pending'); return; }
    stage.classList.add('pending');
    $('#readyTitle').textContent = 'Generating…';
    animTimer = setTimeout(() => {
      stage.classList.remove('pending');
      void stage.offsetWidth;
      stage.classList.add('building');
      doneTimer = setTimeout(() => {
        stage.classList.remove('building');
        stage.classList.add('stamped');
        updateStatus();
      }, 880);
    }, 450);
  }

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      lastInfo = render(canvas, PREVIEW_W);
      const p = currentPayload();
      if (p !== lastAnimPayload) { lastAnimPayload = p; onPayloadChange(p); }
      updateStatus();
      clearTimeout(scanTimer);
      setChip('idle', 'Scan test: checking…');
      scanTimer = setTimeout(scanTest, 350);
      autoSaveDyn();
    });
  }

  /* ---------------------------------------------------------------- scan test */
  function setChip(stateName, text) {
    const chip = $('#scanChip');
    chip.dataset.state = stateName;
    chip.textContent = text;
  }

  let scanResult = 'idle';
  function scanTest() {
    if (!lastInfo) { scanResult = 'fail'; setChip('fail', 'Too much content'); updateHints(); return; }
    if (typeof jsQR !== 'function') { scanResult = 'idle'; setChip('idle', 'Scan test unavailable'); updateHints(); return; }
    const flat = flatten(canvas);
    const img = flat.getContext('2d').getImageData(0, 0, flat.width, flat.height);
    const res = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
    const expected = lastInfo.payload || SAMPLE;
    if (res && res.data === expected) { scanResult = 'ok'; setChip('ok', '✓ Scans fine'); }
    else if (res) { scanResult = 'warn'; setChip('warn', 'Scans, content differs'); }
    else { scanResult = 'fail'; setChip('fail', '✗ Can’t read this'); }
    updateHints();
  }

  function updateHints() {
    const list = [];
    const good = [];
    if (!lastInfo) {
      list.push('That’s more than one QR code can hold. Shorten the text, or lower the error correction in Fine tuning.');
    } else {
      if (scanResult === 'fail') list.push('The scan test couldn’t read this design, so a phone probably can’t either.');
      if (scanResult === 'ok') good.push('A scanner could read this design.');
      if (logoImg) good.push('Error correction is set to H so your logo fits in the middle.');
      if (luminance(state.fg) > luminance(state.bg)) list.push('Light dots on a dark paper confuse some phone cameras. Dark on light is safest.');
      if (contrast(state.fg, state.bg) < 4) list.push('Dots and paper are too close in color. Aim for strong contrast.');
      if (state.grad && contrast(state.fg2, state.bg) < 3) list.push('The gradient’s end color is too light against the paper.');
      if (photo && state.plateOpacity < 75) list.push('Your photo shows through the card a lot. Check it on a real phone before printing.');
      if (lastInfo.n > 61 && state.scale < 60) list.push('This code is dense. Make it bigger so each square stays easy to read.');
    }
    const ul = $('#hints');
    ul.innerHTML = '';
    list.forEach(t => { const li = document.createElement('li'); li.textContent = t; ul.appendChild(li); });
    if (lastInfo && scanResult === 'fail') {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn small lime'; b.textContent = 'Fix it for me';
      b.addEventListener('click', () => { autoFix(); toast('Tweaked until it scans.'); });
      li.appendChild(b); ul.appendChild(li);
    }
    good.forEach(t => { const li = document.createElement('li'); li.className = 'good'; li.textContent = t; ul.appendChild(li); });
  }

  function updateStatus() {
    const payload = currentPayload();
    const live = !!payload && !!lastInfo;
    $('#stage').classList.toggle('live', !!payload);
    const st = $('#stage');
    if (!payload) $('#readyTitle').textContent = 'Your QR is waiting.';
    else if (!st.classList.contains('pending') && !st.classList.contains('building')) $('#readyTitle').textContent = 'Your QR is ready.';
    ['dlPng', 'dlSvg', 'copyImg', 'saveBtn', 'dlMobile'].forEach(id => { $('#' + id).disabled = !live; });
    const note = $('#payloadNote');
    if (!payload) note.textContent = (state.type === 'url' && state.dynamic) ? 'Press “Create dynamic link” to get your short code.' : '';
    else if (state.type === 'contact' || state.type === 'wifi') note.textContent = 'Encodes ' + (state.type === 'wifi' ? 'a Wi-Fi login' : 'a contact card') + ' (' + payload.length + ' characters)';
    else note.textContent = payload.length > 90 ? payload.slice(0, 90) + '…' : payload;
  }

  /* ----------------------------------------------------------------- export */
  function slug() {
    const p = currentPayload().replace(/^(https?:\/\/|mailto:|tel:)/i, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();
    return 'qrazy-' + (p.slice(0, 28) || 'code');
  }

  function saveBlob(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  function renderBlob(cb) {
    const c = document.createElement('canvas');
    const info = render(c, +state.res);
    if (!info) { toast('Too much content for one QR.'); return; }
    c.toBlob(b => b ? cb(b) : toast('Your browser couldn’t make that size. Try a smaller width.'), 'image/png');
  }

  function downloadPNG() {
    if (!currentPayload()) return;
    renderBlob(b => { saveBlob(b, slug() + '.png'); toast('Downloaded. Enjoy.'); });
  }

  function copyImage() {
    if (!currentPayload()) return;
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') { toast('Copying images isn’t supported here. Use Download.'); return; }
    renderBlob(async b => {
      try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': b })]); toast('Copied to clipboard.'); }
      catch (e) { toast('Couldn’t copy. Use Download instead.'); }
    });
  }

  function svgRR(x, y, w, h, r) {
    const f = v => +v.toFixed(2);
    const [tl, tr, br, bl] = Array.isArray(r) ? r : [r, r, r, r];
    return `M${f(x + tl)} ${f(y)}H${f(x + w - tr)}A${f(tr)} ${f(tr)} 0 0 1 ${f(x + w)} ${f(y + tr)}` +
      `V${f(y + h - br)}A${f(br)} ${f(br)} 0 0 1 ${f(x + w - br)} ${f(y + h)}` +
      `H${f(x + bl)}A${f(bl)} ${f(bl)} 0 0 1 ${f(x)} ${f(y + h - bl)}` +
      `V${f(y + tl)}A${f(tl)} ${f(tl)} 0 0 1 ${f(x + tl)} ${f(y)}Z`;
  }

  function buildSVG() {
    const payload = currentPayload();
    if (!payload) return null;
    let qr;
    try { qr = getQR(payload, effEcc()); } catch (e) { return null; }
    const n = qr.getModuleCount(), q = 4, m = 10, o = q * m, size = (n + 2 * q) * m;
    const f = v => +v.toFixed(2);
    const zone = logoImg ? logoZone(n, m, o, o) : null;
    let d = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (isEye(r, c, n) || !qr.isDark(r, c)) continue;
        if (zone && inZone(zone, o + c * m + m / 2, o + r * m + m / 2)) continue;
        const x = o + c * m, y = o + r * m;
        if (state.dots === 'square') d += `M${x} ${y}h${m}v${m}h-${m}z`;
        else if (state.dots === 'rounded') d += svgRR(x, y, m, m, m * 0.32);
        else if (state.dots === 'dots') { const rr = m * 0.46, cx = x + m / 2, cy = y + m / 2; d += `M${f(cx - rr)} ${f(cy)}a${f(rr)} ${f(rr)} 0 1 0 ${f(2 * rr)} 0a${f(rr)} ${f(rr)} 0 1 0 ${f(-2 * rr)} 0z`; }
        else d += `M${x + m / 2} ${y}L${x + m} ${y + m / 2}L${x + m / 2} ${y + m}L${x} ${y + m / 2}Z`;
      }
    }
    let eyes = '';
    [[0, 0], [0, n - 7], [n - 7, 0]].forEach(([r, c]) => {
      const x = o + c * m, y = o + r * m;
      eyes += svgRR(x, y, 7 * m, 7 * m, eyeRadius(state.eyes, 7 * m));
      eyes += svgRR(x + m, y + m, 5 * m, 5 * m, eyeRadius(state.eyes, 5 * m));
      eyes += svgRR(x + 2 * m, y + 2 * m, 3 * m, 3 * m, eyeRadius(state.eyes, 3 * m));
    });
    const fill = state.grad ? 'url(#g)' : state.fg;
    let logoSvg = '';
    if (zone && logoData) {
      const { cx, cy, box, pad, shape } = zone, half = box / 2;
      const shp = r => shape === 'circle'
        ? `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(r)}"/>`
        : `<rect x="${f(cx - r)}" y="${f(cy - r)}" width="${f(2 * r)}" height="${f(2 * r)}" rx="${shape === 'rounded' ? f(r * 0.36) : 0}"/>`;
      if (state.logoPad && !state.transparent) logoSvg += `<g fill="${state.bg}">${shp(half + pad)}</g>`;
      logoSvg += `<clipPath id="lc">${shp(half)}</clipPath>` +
        `<image href="${logoData}" x="${f(cx - half)}" y="${f(cy - half)}" width="${f(box)}" height="${f(box)}" preserveAspectRatio="xMidYMid meet" clip-path="url(#lc)"/>`;
    }
    return `<?xml version="1.0" encoding="UTF-8"?>\n` +
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"${state.dots === 'square' ? ' shape-rendering="crispEdges"' : ''}>` +
      (state.grad ? `<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="${o}" y1="${o}" x2="${size - o}" y2="${size - o}"><stop offset="0" stop-color="${state.fg}"/><stop offset="1" stop-color="${state.fg2}"/></linearGradient></defs>` : '') +
      (state.transparent ? '' : `<rect width="${size}" height="${size}" fill="${state.bg}"/>`) +
      `<path d="${d}" fill="${fill}"/>` +
      `<path fill-rule="evenodd" d="${eyes}" fill="${state.eyeColor}"/>` + logoSvg + `</svg>`;
  }

  function downloadSVG() {
    const svg = buildSVG();
    if (!svg) { toast('Nothing to export yet.'); return; }
    saveBlob(new Blob([svg], { type: 'image/svg+xml' }), slug() + '.svg');
    toast('SVG downloaded.');
  }

  /* ------------------------------------------------------------- collection */
  function loadCol() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch (e) { return []; }
  }
  function storeCol(arr) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(arr)); return true; }
    catch (e) { toast('Couldn’t save — browser storage is full or blocked.'); return false; }
  }

  function thumb() {
    const c = document.createElement('canvas');
    if (!render(c, 360)) return '';
    return flatten(c).toDataURL('image/jpeg', 0.72);
  }

  function saveCurrent() {
    const payload = currentPayload();
    if (!payload) return;
    const nameInput = $('#saveName');
    const typeNames = { url: 'Link', text: 'Text', wifi: 'Wi-Fi', contact: 'Contact', email: 'Email', phone: 'Phone' };
    const fallback = state.type === 'url' ? payload.replace(/^https?:\/\//, '').slice(0, 32) : typeNames[state.type];
    if (isDynActive()) {
      if (upsertDyn(nameInput.value.trim())) { nameInput.value = ''; toast('Saved to My codes.'); }
      return;
    }
    const col = loadCol();
    const entry = { id: Date.now().toString(36), name: nameInput.value.trim() || fallback, type: typeNames[state.type], ts: Date.now(), state: clone(state), thumb: thumb() };
    col.unshift(entry);
    if (storeCol(col)) { nameInput.value = ''; renderCollection(); toast('Saved to My codes.'); }
  }

  function renderCollection() {
    const box = $('#collection');
    const col = loadCol();
    box.innerHTML = '';
    if (!col.length) {
      const e = document.createElement('p');
      e.className = 'empty';
      e.textContent = 'Nothing here yet. Make a code you like and hit “Save to my codes”.';
      box.appendChild(e);
      return;
    }
    col.forEach(item => {
      const el = document.createElement('article');
      el.className = 'item';
      const img = document.createElement('img');
      img.alt = 'QR code: ' + item.name;
      img.src = item.thumb || '';
      const meta = document.createElement('div');
      meta.className = 'meta';
      const b = document.createElement('b'); b.textContent = item.name;
      const s = document.createElement('span'); s.textContent = item.type + ' · ' + new Date(item.ts).toLocaleDateString();
      meta.append(b, s);
      const ops = document.createElement('div');
      ops.className = 'ops';
      [['Open', 'open'], ['Rename', 'rename'], ['Copy', 'dup'], ['Delete', 'del']].forEach(([t, act]) => {
        const btn = document.createElement('button');
        btn.className = 'btn small'; btn.type = 'button'; btn.textContent = t;
        btn.addEventListener('click', () => collectionAction(act, item.id));
        ops.appendChild(btn);
      });
      el.append(img, meta, ops);
      box.appendChild(el);
    });
  }

  function collectionAction(act, id) {
    const col = loadCol();
    const i = col.findIndex(x => x.id === id);
    if (i < 0) return;
    if (act === 'open') {
      const saved = clone(col[i].state);
      Object.assign(state, saved);
      state.fields = Object.assign(clone(DEFAULTS.fields), saved.fields);
      state.dynamic = !!saved.dynamic; state.dyn = saved.dyn || null;
      $('#dynStatsOut').hidden = true;
      syncUI(); schedule();
      $('#generator').scrollIntoView({ behavior: 'smooth' });
      toast(photo ? 'Opened. Your current photo is still behind it.' : 'Opened. Photos aren’t saved, so drop yours back in.');
    } else if (act === 'rename') {
      const n = prompt('Name this code', col[i].name);
      if (n && n.trim()) { col[i].name = n.trim().slice(0, 40); storeCol(col); renderCollection(); }
    } else if (act === 'dup') {
      if (col[i].state && col[i].state.dyn) { toast('A dynamic code has one short link, so it can’t be copied.'); return; }
      const copy = clone(col[i]);
      copy.id = Date.now().toString(36); copy.name += ' copy'; copy.ts = Date.now();
      col.splice(i + 1, 0, copy);
      if (storeCol(col)) renderCollection();
    } else if (act === 'del') {
      const d = col[i].state && col[i].state.dyn;
      if (d && !confirm('Remove this dynamic code from this browser? The link keeps working, but you will lose the edit key and can no longer change it or see its stats.')) return;
      col.splice(i, 1);
      if (storeCol(col)) { renderCollection(); if (d) vaultDel(d.slug); }
    }
  }

  /* ----------------------------------------------- scan guarantee helpers */
  // true = reads fine, false = unreadable, null = can't tell (scanner library missing)
  function checkScan() {
    if (typeof jsQR !== 'function') return null;
    const c = document.createElement('canvas');
    const info = render(c, PREVIEW_W);
    if (!info) return false;
    const flat = flatten(c);
    const img = flat.getContext('2d').getImageData(0, 0, flat.width, flat.height);
    const res = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' });
    return !!res && res.data === (info.payload || SAMPLE);
  }

  // Walk through progressively safer settings until the code scans.
  function autoFix() {
    const steps = [
      () => { state.plateOpacity = 100; },
      () => { state.logoSize = Math.min(state.logoSize, 18); },
      () => { state.dim = 0; },
      () => { state.grad = false; },
      () => { if (state.dots === 'diamond') state.dots = 'rounded'; },
      () => { if (state.eyes === 'leaf') state.eyes = 'rounded'; },
      () => { state.dots = 'square'; state.eyes = 'square'; },
      () => { state.fg = '#171717'; state.eyeColor = '#171717'; },
      () => { state.bg = '#ffffff'; },
      () => { state.scale = Math.max(state.scale, 75); state.ecc = 'Q'; }
    ];
    for (const step of steps) {
      if (checkScan() !== false) break;
      step();
    }
    syncUI(); schedule();
  }

  /* ---------------------------------------------------------- dynamic codes */
  const shortLink = slug => location.origin + '/r/' + slug;

  function normUrl(u) {
    u = (u || '').trim();
    if (!u) return '';
    return /^[a-z][a-z0-9+.-]*:/i.test(u) ? u : 'https://' + u;
  }

  async function api(path, method, body, auth) {
    const headers = { 'Content-Type': 'application/json' };
    if (auth && state.dyn) headers.Authorization = 'Bearer ' + state.dyn.token;
    let res;
    try { res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined }); }
    catch (e) { throw new Error('No connection to the server.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }

  /* The edit key is the only way to manage a dynamic link, so it is kept in three places:
     My codes (localStorage), a separate vault (localStorage) and IndexedDB. Any one of them
     is enough to bring the others back on the next visit. */
  const VAULT_KEY = 'qrazy.vault.v1';
  const vaultLoad = () => { try { return JSON.parse(localStorage.getItem(VAULT_KEY)) || {}; } catch (e) { return {}; } };
  const vaultStore = v => { try { localStorage.setItem(VAULT_KEY, JSON.stringify(v)); } catch (e) {} };

  function idb() {
    return new Promise((res, rej) => {
      if (!window.indexedDB) { rej(new Error('no idb')); return; }
      const r = indexedDB.open('qrazy', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('vault', { keyPath: 'slug' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function idbPut(entry) {
    try { const db = await idb(); db.transaction('vault', 'readwrite').objectStore('vault').put({ slug: entry.state.dyn.slug, entry }); } catch (e) {}
  }
  async function idbDel(slug) {
    try { const db = await idb(); db.transaction('vault', 'readwrite').objectStore('vault').delete(slug); } catch (e) {}
  }
  async function idbAll() {
    const db = await idb();
    return new Promise((res, rej) => {
      const q = db.transaction('vault').objectStore('vault').getAll();
      q.onsuccess = () => res(q.result || []);
      q.onerror = () => rej(q.error);
    });
  }

  function vaultPut(entry) {
    entry.upd = Date.now();
    const v = vaultLoad(); v[entry.state.dyn.slug] = entry; vaultStore(v);
    idbPut(entry);
  }
  function vaultDel(slug) {
    const v = vaultLoad(); delete v[slug]; vaultStore(v);
    idbDel(slug);
  }

  // On every visit: merge the vault and IndexedDB, then put back any dynamic code missing from My codes.
  async function vaultRestore() {
    const all = vaultLoad();
    try {
      (await idbAll()).forEach(r => {
        const cur = all[r.slug];
        if (!cur || (r.entry.upd || 0) > (cur.upd || 0)) all[r.slug] = r.entry;
      });
    } catch (e) {}
    vaultStore(all);
    Object.values(all).forEach(idbPut);
    const col = loadCol();
    let changed = false;
    Object.values(all).forEach(e => {
      if (!e.state || !e.state.dyn) return;
      if (!col.some(x => x.state && x.state.dyn && x.state.dyn.slug === e.state.dyn.slug)) { col.unshift(e); changed = true; }
    });
    if (changed) { storeCol(col); renderCollection(); toast('Restored your dynamic codes.'); }
    // ask the browser not to evict this storage when space runs low
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }

  const isDynActive = () => state.type === 'url' && state.dynamic && !!state.dyn;

  // Create or update the My codes entry for the current dynamic code, plus its vault copy.
  function upsertDyn(name) {
    if (!isDynActive()) return false;
    const col = loadCol();
    const i = col.findIndex(x => x.state && x.state.dyn && x.state.dyn.slug === state.dyn.slug);
    const prev = i >= 0 ? col[i] : null;
    let host = '';
    try { host = new URL(state.dyn.url).hostname; } catch (e) {}
    const entry = {
      id: prev ? prev.id : Date.now().toString(36),
      name: name || (prev && prev.name) || host || 'Dynamic link',
      type: 'Link (dynamic)',
      ts: prev ? prev.ts : Date.now(),
      state: clone(state),
      thumb: thumb() || (prev && prev.thumb) || ''
    };
    if (i >= 0) col[i] = entry; else col.unshift(entry);
    const ok = storeCol(col);
    vaultPut(entry);
    if (ok) renderCollection();
    return ok;
  }

  // Style changes to a dynamic code are saved by themselves a moment after you stop editing.
  let autoTimer = 0;
  function autoSaveDyn() {
    if (!isDynActive()) return;
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => { if (isDynActive()) upsertDyn(''); }, 700);
  }

  function syncDyn() {
    const on = state.type === 'url' && state.dynamic;
    $('.dyn-toggle').style.display = state.type === 'url' ? '' : 'none';
    const box = $('#dynBox');
    box.hidden = !on;
    if (!on) return;
    const has = !!state.dyn;
    const changed = has && normUrl(state.fields.url) !== state.dyn.url;
    $('#dynCreate').hidden = has;
    ['dynUpdate', 'dynStats', 'dynKey', 'dynDelete'].forEach(id => { $('#' + id).hidden = !has; });
    $('#dynUpdate').disabled = !changed;
    $('#dynHint').textContent = has
      ? 'Scanning goes to ' + state.dyn.url + (changed ? '. Press Update to point it at the new link. The printed code never changes.' : '. Edit the link above to change where it points.')
      : 'This makes a short link (' + location.host + '/r/…). The code you download points at it, so you can change the destination later without reprinting.';
  }

  async function withBusy(btn, fn) {
    btn.disabled = true;
    try { await fn(); } catch (e) { toast(e.message); }
    finally { btn.disabled = false; syncDyn(); }
  }

  const dynCreate = () => withBusy($('#dynCreate'), async () => {
    const url = normUrl(state.fields.url);
    if (!url) { toast('Paste the destination link first.'); return; }
    const d = await api('/api/links', 'POST', { url, name: $('#saveName').value.trim() });
    state.dyn = { slug: d.slug, token: d.token, url: d.url };
    syncUI(); schedule();
    upsertDyn($('#saveName').value.trim());   // the edit key lives in this browser, so keep it safe straight away
    $('#saveName').value = '';
    toast('Dynamic link created and saved in this browser.');
  });

  const dynUpdate = () => withBusy($('#dynUpdate'), async () => {
    const d = await api('/api/links/' + state.dyn.slug, 'PUT', { url: normUrl(state.fields.url) }, true);
    state.dyn.url = d.url;
    upsertDyn('');
    toast('Destination updated. Existing codes now go there.');
  });

  const dynDelete = () => withBusy($('#dynDelete'), async () => {
    if (!confirm('Delete this dynamic link? Every printed copy of the code will stop working.')) return;
    await api('/api/links/' + state.dyn.slug, 'DELETE', null, true);
    const slug = state.dyn.slug;
    const col = loadCol().filter(x => !(x.state && x.state.dyn && x.state.dyn.slug === slug));
    storeCol(col); renderCollection(); vaultDel(slug);
    state.dyn = null; $('#dynStatsOut').hidden = true;
    syncUI(); schedule();
    toast('Deleted.');
  });

  function dynKey() {
    const key = state.dyn.slug + '.' + state.dyn.token;
    if (navigator.clipboard) navigator.clipboard.writeText(key).then(() => toast('Edit key copied. Keep it somewhere safe.'), () => toast('Couldn’t copy.'));
  }

  const dynStats = () => withBusy($('#dynStats'), async () => {
    const tz = -new Date().getTimezoneOffset();   // minutes east of UTC, so days and hours match the owner's clock
    const s = await api('/api/links/' + state.dyn.slug + '?tz=' + tz, 'GET', null, true);
    const out = $('#dynStatsOut');
    out.textContent = '';
    const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
    const fmtDay = iso => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const fmtTime = ts => new Date(ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

    // headline numbers
    const tiles = el('div', 'tiles');
    [['Total', s.total], ['Last 24h', s.d1], ['Last 7 days', s.d7], ['Last 30 days', s.d30]].forEach(([k, v]) => {
      const t = el('div', 'tile'); t.append(el('b', '', String(v)), el('span', '', k)); tiles.appendChild(t);
    });
    out.appendChild(tiles);

    if (!s.total) {
      out.appendChild(el('p', 'empty-stats', 'No scans yet. Scan the code with a phone and press Scan stats again.'));
      out.hidden = false; return;
    }

    const peak = s.days.reduce((m, d) => d.n > m.n ? d : m, s.days[0]);
    const facts = el('p', 'facts');
    facts.textContent = 'First scan ' + fmtTime(s.first_scan) + '. Latest ' + fmtTime(s.last_scan) +
      (peak.n ? '. Busiest day ' + fmtDay(peak.date) + ' with ' + peak.n + '.' : '.');
    out.appendChild(facts);

    // 30-day chart with a hover/tap readout
    const card = (title) => { const c = el('section', 'sc'); c.appendChild(el('h4', '', title)); out.appendChild(c); return c; };
    const dayCard = card('Scans per day, last 30 days');
    const read = el('p', 'readout', 'Tap a bar to see the day.');
    const max = Math.max(1, ...s.days.map(d => d.n));
    const chart = el('div', 'chart');
    s.days.forEach(d => {
      const col = el('button', 'col'); col.type = 'button';
      const bar = el('i', d.n ? 'on' : ''); bar.style.height = d.n ? Math.max(8, Math.round(d.n / max * 100)) + '%' : '3px';
      col.appendChild(bar);
      const show = () => { read.textContent = fmtDay(d.date) + ': ' + d.n + (d.n === 1 ? ' scan' : ' scans'); };
      col.addEventListener('mouseenter', show); col.addEventListener('focus', show); col.addEventListener('click', show);
      chart.appendChild(col);
    });
    const axis = el('div', 'axis');
    axis.append(el('span', '', fmtDay(s.days[0].date)), el('span', '', 'max ' + max + '/day'), el('span', '', 'today'));
    dayCard.append(read, chart, axis);

    // hour of day
    const hourCard = card('When people scan (your local time)');
    const hmax = Math.max(1, ...s.hours);
    const hchart = el('div', 'chart hours');
    s.hours.forEach((n, h) => {
      const col = el('div', 'col'); const bar = el('i', n ? 'on' : '');
      bar.style.height = n ? Math.max(8, Math.round(n / hmax * 100)) + '%' : '3px';
      bar.title = String(h).padStart(2, '0') + ':00 · ' + n;
      col.appendChild(bar); hchart.appendChild(col);
    });
    const haxis = el('div', 'axis');
    ['00:00', '06:00', '12:00', '18:00', '23:00'].forEach(t => haxis.appendChild(el('span', '', t)));
    hourCard.append(hchart, haxis);

    // breakdowns with proportion bars
    let names = null;
    try { names = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) {}
    const nm = k => { try { return (names && names.of(k)) || k; } catch (e) { return k; } };
    const breakdown = (title, rows, label) => {
      if (!rows.length) return;
      const c = card(title);
      const top = rows[0].n;
      rows.forEach(r => {
        const row = el('div', 'bd');
        const meta = el('div', 'bd-meta');
        meta.append(el('span', '', label(r)), el('span', 'num', r.n + ' · ' + Math.round(r.n / s.total * 100) + '%'));
        const track = el('div', 'track'); const fill = el('i'); fill.style.width = Math.max(4, Math.round(r.n / top * 100)) + '%';
        track.appendChild(fill); row.append(meta, track); c.appendChild(row);
      });
    };
    breakdown('Countries', s.countries, r => nm(r.k));
    breakdown('Regions', s.regions, r => r.region + ', ' + nm(r.k));
    breakdown('Devices', s.devices, r => r.k.charAt(0).toUpperCase() + r.k.slice(1));
    breakdown('Systems', s.os, r => r.k);

    // latest scans
    if (s.recent.length) {
      const c = card('Latest scans');
      const ul = el('ul', 'recent');
      s.recent.forEach(r => {
        const li = el('li');
        const where = [r.region, r.country ? nm(r.country) : ''].filter(Boolean).join(', ') || 'Unknown place';
        li.append(el('span', '', fmtTime(r.ts)), el('span', '', where), el('span', '', [r.device, r.os].filter(Boolean).join(' · ')));
        ul.appendChild(li);
      });
      c.appendChild(ul);
    }
    out.hidden = false;
  });

  /* ---------------------------------------------------------------- presets */
  const PRESETS = {
    Retro:      { fg: '#3b2a20', grad: false, eyeColor: '#ff6338', bg: '#f5f0e6', dots: 'rounded', eyes: 'rounded', plate: 'round' },
    Cyber:      { fg: '#171717', grad: false, eyeColor: '#171717', bg: '#d6ff43', dots: 'square', eyes: 'leaf', plate: 'square' },
    Minimal:    { fg: '#171717', grad: false, eyeColor: '#171717', bg: '#ffffff', dots: 'square', eyes: 'square', plate: 'square' },
    Candy:      { fg: '#7a1fa2', fg2: '#ff6338', grad: true, eyeColor: '#7a1fa2', bg: '#f6ecff', dots: 'dots', eyes: 'circle', plate: 'round' },
    Brutalist:  { fg: '#171717', grad: false, eyeColor: '#ff6338', bg: '#f5f0e6', dots: 'square', eyes: 'square', plate: 'square', outline: true },
    Organic:    { fg: '#3f5b3a', grad: false, eyeColor: '#26391f', bg: '#eef1ea', dots: 'dots', eyes: 'leaf', plate: 'round' },
    Monochrome: { fg: '#000000', grad: false, eyeColor: '#000000', bg: '#ffffff', dots: 'rounded', eyes: 'rounded', plate: 'square' }
  };

  function applyPreset(name) {
    Object.assign(state, PRESETS[name]);
    if (checkScan() === false) autoFix();
    syncUI(); schedule();
  }

  const PALETTES = [
    ['#f5f0e6', '#171717', '#ff6338', '#171717'],
    ['#ffffff', '#1b2a49', '#e4572e', '#3b82f6'],
    ['#e7d8f7', '#2d1b4e', '#ff6338', '#7a1fa2'],
    ['#d6ff43', '#171717', '#171717', '#2d6a00'],
    ['#eef1ea', '#2f4a2c', '#a14a1a', '#4f7a3c'],
    ['#fff4e0', '#5a1a0c', '#d4380d', '#ff6338'],
    ['#f3f7ff', '#0b3d91', '#0b3d91', '#2563eb'],
    ['#fdf0f4', '#7b1e3a', '#c2185b', '#e11d6a']
  ];
  const pick = a => a[Math.floor(Math.random() * a.length)];

  // Every shuffle is scan-tested before it is shown: unreadable combos are thrown away.
  function shuffle() {
    let ok = false;
    for (let i = 0; i < 24 && !ok; i++) {
      const [bg, fg, eye, fg2] = pick(PALETTES);
      Object.assign(state, {
        bg, fg, eyeColor: eye, fg2, grad: Math.random() < 0.3,
        dots: pick(['square', 'rounded', 'dots', 'rounded', 'diamond']),
        eyes: pick(['square', 'rounded', 'circle', 'leaf']),
        plate: pick(['square', 'round'])
      });
      if (i >= 8 && photo) state.plateOpacity = Math.max(state.plateOpacity, 95);
      ok = checkScan() !== false;
    }
    if (!ok) { Object.assign(state, PRESETS.Minimal); autoFix(); }
    syncUI(); schedule();
  }

  /* --------------------------------------------------------------- UI sync */
  function syncUI() {
    $$('[data-k]').forEach(el => {
      const v = state[el.dataset.k];
      if (el.type === 'checkbox') el.checked = !!v;
      else if (el.value !== String(v)) el.value = v;
    });
    $$('[data-f]').forEach(el => {
      const v = state.fields[el.dataset.f];
      if (el.type === 'checkbox') el.checked = !!v;
      else if (el.value !== String(v)) el.value = v;
    });
    $$('[data-chip]').forEach(g => {
      const v = String(state[g.dataset.chip]);
      $$('button', g).forEach(b => b.classList.toggle('on', b.dataset.v === v));
    });
    $$('[data-out]').forEach(o => { o.textContent = state[o.dataset.out] + (o.dataset.unit || ''); });
    $$('[data-type]').forEach(t => t.setAttribute('aria-selected', String(t.dataset.type === state.type)));
    $$('.panel').forEach(p => p.classList.toggle('show', p.dataset.panel === state.type));
    $('#gradRow').classList.toggle('off', !state.grad);
    document.body.classList.toggle('has-photo', !!photo);
    document.body.classList.toggle('has-logo', !!logoImg);
    const ec = $('[data-chip="ecc"]');
    if (ec) ec.classList.toggle('locked', !!logoImg);
    syncDyn();
  }

  /* ----------------------------------------------------------------- photo */
  function setPhoto(file) {
    if (!file || !/^image\//.test(file.type)) { toast('That doesn’t look like an image file.'); return; }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (photoURL) URL.revokeObjectURL(photoURL);
      photo = img; photoURL = url;
      $('#dropMain').textContent = file.name.length > 36 ? file.name.slice(0, 33) + '…' : file.name;
      $('#dropSub').textContent = 'Click or drop another one to swap it.';
      $('#drop').classList.add('filled');
      syncUI(); schedule();
    };
    img.onerror = () => { URL.revokeObjectURL(url); toast('Couldn’t open that image. Try a JPG or PNG.'); };
    img.src = url;
  }

  function setLogo(file) {
    if (!file || !/^image\//.test(file.type)) { toast('That doesn’t look like an image file.'); return; }
    const fr = new FileReader();
    fr.onerror = () => toast('Couldn’t read that file.');
    fr.onload = () => {
      const img = new Image();
      img.onload = () => {
        // keep it small: it is stored in the SVG export too
        const iw = img.naturalWidth || 512, ih = img.naturalHeight || 512;
        const sc = Math.min(1, 512 / Math.max(iw, ih));
        const cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.round(iw * sc)); cv.height = Math.max(1, Math.round(ih * sc));
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        if (!logoImg) eccBefore = state.ecc;
        logoImg = cv; logoData = cv.toDataURL('image/png');
        state.ecc = 'H';
        $('#logoMain').textContent = file.name.length > 36 ? file.name.slice(0, 33) + '…' : file.name;
        $('#logoSub').textContent = 'Click or drop another one to swap it.';
        $('#logoDrop').classList.add('filled');
        if (state.logoMatch) matchColors();
        syncUI(); schedule();
      };
      img.onerror = () => toast('Couldn’t open that image. Try a PNG or JPG.');
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  }

  function removeLogo() {
    logoImg = null; logoData = '';
    state.ecc = eccBefore || 'M';
    $('#logoInput').value = '';
    $('#logoMain').textContent = 'Drop your logo here, or click to choose';
    $('#logoSub').textContent = 'A PNG with a transparent background looks best. The colors of the code will match it.';
    $('#logoDrop').classList.remove('filled');
    syncUI(); schedule();
  }

  function removePhoto() {
    if (photoURL) URL.revokeObjectURL(photoURL);
    photo = null; photoURL = '';
    $('#photoInput').value = '';
    $('#dropMain').textContent = 'Drop a photo here, or click to choose';
    $('#dropSub').textContent = 'JPG, PNG, WebP. You can also paste one. It never leaves your device.';
    $('#drop').classList.remove('filled');
    syncUI(); schedule();
  }

  /* ---------------------------------------------------------------- wiring */
  function bind() {
    // generic controls
    $$('[data-k]').forEach(el => {
      const handler = () => {
        const k = el.dataset.k;
        state[k] = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
        syncUI(); schedule();
      };
      el.addEventListener('input', handler);
      el.addEventListener('change', handler);
    });
    $$('[data-f]').forEach(el => {
      const handler = () => {
        state.fields[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value;
        if (el.dataset.f === 'url') syncDyn();
        schedule();
      };
      el.addEventListener('input', handler);
      el.addEventListener('change', handler);
    });
    $$('[data-chip]').forEach(g => {
      $$('button', g).forEach(b => b.addEventListener('click', () => {
        state[g.dataset.chip] = b.dataset.v;
        syncUI(); schedule();
      }));
    });
    $$('[data-label]').forEach(b => b.addEventListener('click', () => {
      state.label = b.dataset.label; syncUI(); schedule();
    }));
    $$('[data-type]').forEach(t => t.addEventListener('click', () => {
      state.type = t.dataset.type;
      syncUI(); schedule();
      const first = $('.panel.show input, .panel.show textarea');
      if (first) first.focus();
    }));

    // presets
    const pc = $('#presetChips');
    Object.keys(PRESETS).forEach(name => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = name;
      b.addEventListener('click', () => applyPreset(name));
      pc.appendChild(b);
    });
    $('#shuffle').addEventListener('click', shuffle);

    // photo
    const input = $('#photoInput'), drop = $('#drop');
    input.addEventListener('change', () => input.files[0] && setPhoto(input.files[0]));
    $('#removePhoto').addEventListener('click', removePhoto);
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) setPhoto(f); });
    document.addEventListener('paste', e => {
      const f = [...(e.clipboardData ? e.clipboardData.files : [])].find(x => /^image\//.test(x.type));
      if (f) { e.preventDefault(); setPhoto(f); }
    });

    // logo
    const lin = $('#logoInput'), ldrop = $('#logoDrop');
    lin.addEventListener('change', () => lin.files[0] && setLogo(lin.files[0]));
    $('#removeLogo').addEventListener('click', removeLogo);
    $('#matchLogo').addEventListener('click', matchColors);
    ['dragenter', 'dragover'].forEach(ev => ldrop.addEventListener(ev, e => { e.preventDefault(); ldrop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => ldrop.addEventListener(ev, e => { e.preventDefault(); ldrop.classList.remove('over'); }));
    ldrop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) setLogo(f); });

    // export
    $('#dlPng').addEventListener('click', downloadPNG);
    $('#dlMobile').addEventListener('click', downloadPNG);
    $('#dlSvg').addEventListener('click', downloadSVG);
    $('#copyImg').addEventListener('click', copyImage);
    $('#saveBtn').addEventListener('click', saveCurrent);

    // dynamic codes
    $('#dynCreate').addEventListener('click', dynCreate);
    $('#dynUpdate').addEventListener('click', dynUpdate);
    $('#dynStats').addEventListener('click', dynStats);
    $('#dynKey').addEventListener('click', dynKey);
    $('#dynDelete').addEventListener('click', dynDelete);
  }

  /* ------------------------------------------------------------------ boot */
  function boot() {
    if (typeof qrcode !== 'function') {
      toast('The QR library didn’t load. Check your connection and refresh.');
    }
    bind();
    syncUI();
    renderCollection();
    vaultRestore();
    schedule();
    // re-render once the display fonts are ready so the frame label uses them
    if (document.fonts && document.fonts.load) {
      Promise.all([
        document.fonts.load('700 24px "Space Grotesk"'),
        document.fonts.ready
      ]).then(schedule).catch(() => {});
    }
  }

  boot();
})();