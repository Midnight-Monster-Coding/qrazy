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
  let manageMode = false;   // dynamic codes get their own screen
  let skipAnim = false;     // opening something that already exists must not replay the build animation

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
      if (p !== lastAnimPayload) { lastAnimPayload = p; if (skipAnim) instantStamp(); else onPayloadChange(p); }
      skipAnim = false;
      updateStatus();
      clearTimeout(scanTimer);
      setChip('idle', 'Scan test: checking…');
      scanTimer = setTimeout(scanTest, 350);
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
    let res = null;
    try { res = jsQR(img.data, img.width, img.height, { inversionAttempts: 'attemptBoth' }); }
    catch (e) { scanResult = 'idle'; setChip('idle', 'Scan test unavailable'); updateHints(); return; }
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
      const dyn = item.state && item.state.dyn;
      const el = document.createElement('article');
      el.className = 'item' + (dyn ? ' dynamic' : '');
      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'thumb';
      const img = document.createElement('img');
      img.alt = 'QR code: ' + item.name;
      img.src = item.thumb || '';
      thumbWrap.appendChild(img);
      if (dyn) {
        const pill = document.createElement('span');
        pill.className = 'pill'; pill.textContent = '⚡ Dynamic';
        thumbWrap.appendChild(pill);
      }
      const meta = document.createElement('div');
      meta.className = 'meta';
      const b = document.createElement('b'); b.textContent = item.name;
      const s = document.createElement('span');
      s.textContent = (dyn ? '/r/' + dyn.slug : item.type) + ' · ' + new Date(item.ts).toLocaleDateString();
      meta.append(b, s);
      const ops = document.createElement('div');
      ops.className = 'ops';
      const buttons = dyn
        ? [['Manage', 'open'], ['Rename', 'rename'], ['Duplicate', 'dup'], ['Delete', 'del']]
        : [['Open', 'open'], ['Rename', 'rename'], ['Copy', 'dup'], ['Delete', 'del']];
      buttons.forEach(([t, act]) => {
        const btn = document.createElement('button');
        btn.className = 'btn small' + (dyn && act === 'open' ? ' lime' : ''); btn.type = 'button'; btn.textContent = t;
        btn.addEventListener('click', () => collectionAction(act, item.id));
        ops.appendChild(btn);
      });
      el.append(thumbWrap, meta, ops);
      box.appendChild(el);
    });
  }

  function collectionAction(act, id) {
    const col = loadCol();
    const i = col.findIndex(x => x.id === id);
    if (i < 0) return;
    if (act === 'open') {
      if (col[i].state && col[i].state.dyn) { openDynamic(col[i]); return; }
      skipAnim = true;
      if (manageMode) { manageMode = false; removePhoto(); removeLogo(); }
      const saved = clone(col[i].state);
      Object.assign(state, saved);
      state.fields = Object.assign(clone(DEFAULTS.fields), saved.fields);
      state.dynamic = !!saved.dynamic; state.dyn = saved.dyn || null;
      syncUI(); schedule();
      $('#generator').scrollIntoView({ behavior: 'smooth' });
      toast(photo ? 'Opened. Your current photo is still behind it.' : 'Opened. Photos aren’t saved, so drop yours back in.');
    } else if (act === 'rename') {
      const n = prompt('Name this code', col[i].name);
      if (n && n.trim()) {
        col[i].name = n.trim().slice(0, 40); storeCol(col); renderCollection();
        if (col[i].state && col[i].state.dyn) vaultPut(col[i]);
      }
    } else if (act === 'dup') {
      if (col[i].state && col[i].state.dyn) { duplicateDynamic(col[i]); return; }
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
     is enough to bring the others back on the next visit. The photo and logo behind a dynamic
     code live in IndexedDB too, so the code can be shown and downloaded exactly as it was made. */
  const VAULT_KEY = 'qrazy.vault.v1';
  const vaultLoad = () => { try { return JSON.parse(localStorage.getItem(VAULT_KEY)) || {}; } catch (e) { return {}; } };
  const vaultStore = v => { try { localStorage.setItem(VAULT_KEY, JSON.stringify(v)); } catch (e) {} };

  function idb() {
    return new Promise((res, rej) => {
      if (!window.indexedDB) { rej(new Error('no idb')); return; }
      const r = indexedDB.open('qrazy', 2);
      r.onupgradeneeded = () => {
        const db = r.result;
        ['vault', 'assets'].forEach(n => { if (!db.objectStoreNames.contains(n)) db.createObjectStore(n, { keyPath: 'slug' }); });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function idbSet(store, rec) {
    try {
      const db = await idb();
      await new Promise((res, rej) => {
        const tx = db.transaction(store, 'readwrite');
        tx.objectStore(store).put(rec);
        tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
      });
      return true;
    } catch (e) { return false; }
  }
  async function idbRemove(store, slug) {
    try { const db = await idb(); db.transaction(store, 'readwrite').objectStore(store).delete(slug); } catch (e) {}
  }
  async function idbGet(store, slug) {
    const db = await idb();
    return new Promise((res, rej) => {
      const q = db.transaction(store).objectStore(store).get(slug);
      q.onsuccess = () => res(q.result || null);
      q.onerror = () => rej(q.error);
    });
  }
  async function idbAll(store) {
    const db = await idb();
    return new Promise((res, rej) => {
      const q = db.transaction(store).objectStore(store).getAll();
      q.onsuccess = () => res(q.result || []);
      q.onerror = () => rej(q.error);
    });
  }

  function vaultPut(entry) {
    entry.upd = Date.now();
    const v = vaultLoad(); v[entry.state.dyn.slug] = entry; vaultStore(v);
    idbSet('vault', { slug: entry.state.dyn.slug, entry });
  }
  function vaultDel(slug) {
    const v = vaultLoad(); delete v[slug]; vaultStore(v);
    idbRemove('vault', slug); idbRemove('assets', slug);
  }

  // On every visit: merge the vault and IndexedDB, then put back any dynamic code missing from My codes.
  async function vaultRestore() {
    const all = vaultLoad();
    try {
      (await idbAll('vault')).forEach(r => {
        const cur = all[r.slug];
        if (!cur || (r.entry.upd || 0) > (cur.upd || 0)) all[r.slug] = r.entry;
      });
    } catch (e) {}
    vaultStore(all);
    Object.values(all).forEach(e => idbSet('vault', { slug: e.state.dyn.slug, entry: e }));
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

  /* ---- photo + logo behind a dynamic code ---- */
  function photoData() {
    if (!photo) return '';
    const iw = photo.naturalWidth, ih = photo.naturalHeight;
    const sc = Math.min(1, 1600 / Math.max(iw, ih));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(iw * sc)); c.height = Math.max(1, Math.round(ih * sc));
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(photo, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.88);
  }
  async function saveAssets(slug) {
    const rec = { slug, photo: photoData(), logo: logoData || '' };
    if (!rec.photo && !rec.logo) { await idbRemove('assets', slug); return; }
    await idbSet('assets', rec);
  }
  function loadImage(src) {
    return new Promise(res => {
      if (!src) { res(null); return; }
      const i = new Image();
      const t = setTimeout(() => res(null), 4000);
      i.onload = () => { clearTimeout(t); res(i); };
      i.onerror = () => { clearTimeout(t); res(null); };
      i.src = src;
    });
  }
  async function restoreAssets(dyn) {
    const want = dyn.assets || {};
    let rec = null;
    try { rec = await idbGet('assets', dyn.slug); } catch (e) {}
    const pi = rec ? await loadImage(rec.photo) : null;
    const li = rec ? await loadImage(rec.logo) : null;
    if (pi) {
      photo = pi; photoURL = '';
      $('#dropMain').textContent = 'Saved photo';
      $('#dropSub').textContent = 'Click or drop another one to swap it.';
      $('#drop').classList.add('filled');
    }
    if (li) {
      const cv = document.createElement('canvas');
      cv.width = li.naturalWidth || li.width || 200; cv.height = li.naturalHeight || li.height || 200;
      cv.getContext('2d').drawImage(li, 0, 0);
      logoImg = cv; logoData = rec.logo; eccBefore = 'M';
      $('#logoMain').textContent = 'Saved logo';
      $('#logoSub').textContent = 'Click or drop another one to swap it.';
      $('#logoDrop').classList.add('filled');
    }
    if ((want.photo && !pi) || (want.logo && !li)) toast('The saved photo or logo isn’t on this device, so the preview and downloads won’t include it.');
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
      type: 'Dynamic link',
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

  /* ---- the manage screen (dynamic codes have their own interface) ---- */
  function instantStamp() {
    clearTimeout(animTimer); clearTimeout(doneTimer);
    $('#stage').classList.remove('pending', 'building', 'stamped');
  }

  function scrollToStudio() { $('#generator').scrollIntoView({ behavior: 'smooth' }); }

  async function openDynamic(item) {
    const saved = clone(item.state);
    skipAnim = true;
    removePhoto(); removeLogo();
    Object.assign(state, saved);
    state.fields = Object.assign(clone(DEFAULTS.fields), saved.fields);
    state.dynamic = true; state.dyn = saved.dyn;
    manageMode = true;
    $('#manageUrl').value = state.dyn.url;
    $('#manageName').value = item.name || '';
    $('#dynStatsOut').textContent = '';
    syncUI(); schedule();
    scrollToStudio();
    await restoreAssets(state.dyn);
    syncUI(); schedule();
    dynStats();
  }

  // Same design, brand-new short link: the editor opens with everything filled in.
  function duplicateCurrent() {
    if (!state.dyn) return;
    skipAnim = true;
    state.fields.url = state.dyn.url;
    state.dyn = null; state.dynamic = true;
    manageMode = false;
    syncUI(); schedule();
    scrollToStudio();
    toast('Editing a copy. Change anything, then press “Create dynamic link”.');
  }
  async function duplicateDynamic(item) {
    await openDynamic(item);
    duplicateCurrent();
  }

  function resetToNew() {
    manageMode = false;
    removePhoto(); removeLogo();
    Object.assign(state, clone(DEFAULTS));
    eccBefore = 'M';
    $('#dynStatsOut').textContent = '';
    syncUI(); schedule();
    scrollToStudio();
  }

  function syncDyn() {
    $('.dyn-toggle').style.display = state.type === 'url' ? '' : 'none';
    const on = state.type === 'url' && state.dynamic && !manageMode;
    $('#dynBox').hidden = !on;
    if (on) {
      $('#dynHint').textContent = 'This makes a short link (' + location.host + '/r/…). The code you download points at it, so you can change the destination later without reprinting.';
    }
    $('#managePanel').hidden = !manageMode;
    if (manageMode && state.dyn) {
      const link = shortLink(state.dyn.slug);
      $('#shortOut').value = link;
      $('#openShort').href = link;
      const v = normUrl($('#manageUrl').value);
      const changed = !!v && v !== state.dyn.url;
      $('#dynUpdate').disabled = !changed;
      $('#manageHint').textContent = changed
        ? 'Press Update and every scan goes to the new link. The printed code stays the same.'
        : 'Scanners land on ' + state.dyn.url;
    }
  }

  async function withBusy(btn, fn) {
    btn.disabled = true;
    try { await fn(); } catch (e) { toast(e.message); }
    finally { btn.disabled = false; syncDyn(); }
  }

  const dynCreate = () => withBusy($('#dynCreate'), async () => {
    const url = normUrl(state.fields.url);
    if (!url) { toast('Paste the destination link first.'); return; }
    const nameIn = $('#saveName');
    const name = nameIn.value.trim();
    const d = await api('/api/links', 'POST', { url, name });
    state.dyn = { slug: d.slug, token: d.token, url: d.url, assets: { photo: !!photo, logo: !!logoImg } };
    await saveAssets(d.slug);
    upsertDyn(name);                       // the edit key lives in this browser, so keep it safe straight away
    nameIn.value = '';
    manageMode = true;
    $('#manageUrl').value = state.dyn.url;
    $('#manageName').value = name || '';
    syncUI(); schedule();
    scrollToStudio();
    toast('Dynamic link created and saved in this browser.');
    dynStats();
  });

  const dynUpdate = () => withBusy($('#dynUpdate'), async () => {
    const d = await api('/api/links/' + state.dyn.slug, 'PUT', { url: normUrl($('#manageUrl').value) }, true);
    state.dyn.url = d.url; state.fields.url = d.url;
    $('#manageUrl').value = d.url;
    upsertDyn('');
    toast('Destination updated. Every printed code now goes there.');
  });

  const dynDelete = () => withBusy($('#dynDelete'), async () => {
    if (!confirm('Delete this dynamic link? Every printed copy of the code will stop working.')) return;
    const slug = state.dyn.slug;
    await api('/api/links/' + slug, 'DELETE', null, true);
    storeCol(loadCol().filter(x => !(x.state && x.state.dyn && x.state.dyn.slug === slug)));
    vaultDel(slug);
    renderCollection();
    resetToNew();
    toast('Deleted.');
  });

  function dynKey() {
    const key = state.dyn.slug + '.' + state.dyn.token;
    if (navigator.clipboard) navigator.clipboard.writeText(key).then(() => toast('Edit key copied. Keep it somewhere safe.'), () => toast('Couldn’t copy.'));
  }

  /* ---- stats ---- */
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in (attrs || {})) e.setAttribute(k, attrs[k]); return e; };
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  function renderStats(s) {
    const out = $('#dynStatsOut');
    out.textContent = '';
    const fmtDay = iso => new Date(iso + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    const fmtTime = ts => new Date(ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const hourName = h => (h % 12 || 12) + ' ' + (h < 12 ? 'AM' : 'PM');
    const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
    let names = null;
    try { names = new Intl.DisplayNames(['en'], { type: 'region' }); } catch (e) {}
    const nm = k => { try { return (names && names.of(k)) || k; } catch (e) { return k; } };
    const pct = (n, t) => Math.round(n / t * 100) + '%';

    /* ---------- the important part, always visible ---------- */
    const tiles = mk('div', 'tiles');
    const trend = (cur, prev) => prev ? (cur >= prev ? '▲ ' : '▼ ') + Math.round(Math.abs(cur - prev) / prev * 100) + '% vs week before' : (cur ? 'new this week' : '');
    [['Total scans', s.total, 'all time'], ['Last 24 hours', s.d1, ''], ['Last 7 days', s.d7, trend(s.d7, s.p7)], ['Last 30 days', s.d30, '']].forEach(([k, v, hint]) => {
      const t = mk('div', 'tile');
      t.append(mk('span', 'k', k), mk('b', '', String(v)), mk('em', '', hint));
      tiles.appendChild(t);
    });
    out.appendChild(tiles);

    if (!s.total) {
      out.appendChild(mk('p', 'empty-stats', 'No scans yet. Scan the code with a phone, then press Refresh.'));
      return;
    }

    // area chart with 7 / 14 / 30 day switch
    const chartCard = mk('section', 'sc');
    const head = mk('div', 'sc-head');
    head.appendChild(mk('h4', '', 'Scans over time'));
    const seg = mk('div', 'seg');
    const read = mk('p', 'readout');
    const wrap = mk('div', 'areawrap');
    const axis = mk('div', 'axis');
    let summary = '';
    function draw(range) {
      const days = s.days.slice(-range), n = days.length;
      const max = Math.max(1, ...days.map(d => d.n));
      const W = 600, H = 140, pad = 10;
      const x = i => (i + 0.5) * W / n, y = v => H - pad - v / max * (H - pad * 2);
      wrap.textContent = '';
      const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, preserveAspectRatio: 'none', class: 'area', 'aria-hidden': 'true' });
      const defs = svgEl('defs');
      const g = svgEl('linearGradient', { id: 'areaGrad', x1: 0, y1: 0, x2: 0, y2: 1 });
      g.append(svgEl('stop', { offset: '0', 'stop-color': '#FF6338', 'stop-opacity': '.55' }), svgEl('stop', { offset: '1', 'stop-color': '#FF6338', 'stop-opacity': '0' }));
      defs.appendChild(g); svg.appendChild(defs);
      [0, 0.5, 1].forEach(f => { const yy = H - pad - f * (H - pad * 2); svg.appendChild(svgEl('line', { x1: 0, x2: W, y1: yy, y2: yy, class: 'grid' })); });
      const line = 'M' + days.map((d, i) => x(i).toFixed(1) + ' ' + y(d.n).toFixed(1)).join('L');
      svg.appendChild(svgEl('path', { d: line + 'L' + x(n - 1).toFixed(1) + ' ' + H + 'L' + x(0).toFixed(1) + ' ' + H + 'Z', fill: 'url(#areaGrad)' }));
      svg.appendChild(svgEl('path', { d: line, class: 'ln' }));
      wrap.appendChild(svg);
      const guide = mk('i', 'guide'), dot = mk('i', 'dot');
      wrap.append(guide, dot, mk('span', 'ymax', 'max ' + max + '/day'));
      const hits = mk('div', 'hits');
      days.forEach((d, i) => {
        const b = mk('button', 'hit'); b.type = 'button';
        b.setAttribute('aria-label', fmtDay(d.date) + ': ' + d.n + ' scans');
        const show = () => {
          guide.style.left = dot.style.left = ((i + 0.5) / n * 100) + '%';
          dot.style.top = y(d.n) + 'px';
          wrap.classList.add('on');
          read.textContent = fmtDay(d.date) + ' · ' + d.n + (d.n === 1 ? ' scan' : ' scans');
        };
        b.addEventListener('mouseenter', show); b.addEventListener('focus', show); b.addEventListener('click', show);
        hits.appendChild(b);
      });
      wrap.appendChild(hits);
      const total = days.reduce((a, d) => a + d.n, 0);
      summary = total + (total === 1 ? ' scan' : ' scans') + ' in the last ' + range + ' days';
      read.textContent = summary;
      wrap.onmouseleave = () => { wrap.classList.remove('on'); read.textContent = summary; };
      axis.textContent = '';
      axis.append(mk('span', '', fmtDay(days[0].date)), mk('span', '', fmtDay(days[Math.floor(n / 2)].date)), mk('span', '', 'Today'));
    }
    [7, 14, 30].forEach(r => {
      const b = mk('button', r === 30 ? 'on' : '', r + 'd'); b.type = 'button';
      b.addEventListener('click', () => { $$('button', seg).forEach(x => x.classList.toggle('on', x === b)); draw(r); });
      seg.appendChild(b);
    });
    head.appendChild(seg);
    chartCard.append(head, read, wrap, axis);
    out.appendChild(chartCard);
    draw(30);

    // three quick facts
    const facts = mk('div', 'quick');
    const fact = (k, v, sub) => { if (!v) return; const f = mk('div', 'fact'); f.append(mk('span', '', k), mk('b', '', v)); if (sub) f.appendChild(mk('em', '', sub)); facts.appendChild(f); };
    const cTot = s.countries.reduce((a, r) => a + r.n, 0), dTot = s.devices.reduce((a, r) => a + r.n, 0);
    fact('Top country', s.countries[0] ? nm(s.countries[0].k) : '', s.countries[0] ? pct(s.countries[0].n, cTot) + ' of scans' : '');
    fact('Top device', s.devices[0] ? cap(s.devices[0].k) : '', s.devices[0] ? pct(s.devices[0].n, dTot) + ' of scans' : '');
    const hmax = Math.max(...s.hours);
    fact('Busiest hour', hmax ? hourName(s.hours.indexOf(hmax)) : '', hmax ? hmax + (hmax === 1 ? ' scan' : ' scans') : '');
    out.appendChild(facts);

    /* ---------- everything else, folded away ---------- */
    const more = mk('details', 'more');
    more.appendChild(mk('summary', '', 'More details'));
    const body = mk('div', 'more-body');
    more.appendChild(body);
    out.appendChild(more);
    const card = title => { const c = mk('section', 'sc'); c.appendChild(mk('h4', '', title)); body.appendChild(c); return c; };

    if (s.devices.length) {
      const c = card('Devices');
      const row = mk('div', 'donut-wrap');
      const R = 44, C = 2 * Math.PI * R, colors = ['#FF6338', '#171717', '#D6FF43', '#A9B8A0', '#E7D8F7'];
      const svg = svgEl('svg', { viewBox: '0 0 120 120', width: 120, height: 120, class: 'donut', 'aria-hidden': 'true' });
      svg.appendChild(svgEl('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: 'rgba(23,23,23,.1)', 'stroke-width': 18 }));
      let off = 0;
      s.devices.forEach((r, i) => {
        const len = r.n / dTot * C;
        svg.appendChild(svgEl('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: colors[i % 5], 'stroke-width': 18, 'stroke-dasharray': len + ' ' + (C - len), 'stroke-dashoffset': -off, transform: 'rotate(-90 60 60)' }));
        off += len;
      });
      const mid = svgEl('text', { x: 60, y: 66, 'text-anchor': 'middle', 'font-size': 20, 'font-weight': 700, 'font-family': 'Space Grotesk, sans-serif' });
      mid.textContent = String(dTot); svg.appendChild(mid);
      const legend = mk('ul', 'legend');
      s.devices.forEach((r, i) => {
        const li = mk('li'); const sw = mk('i'); sw.style.background = colors[i % 5];
        li.append(sw, mk('span', '', cap(r.k)), mk('em', '', r.n + ' · ' + pct(r.n, dTot)));
        legend.appendChild(li);
      });
      row.append(svg, legend); c.appendChild(row);
    }

    const bars = (title, rows, label, tot) => {
      if (!rows.length) return;
      const c = card(title);
      const top = rows[0].n;
      rows.forEach(r => {
        const row = mk('div', 'bd');
        const meta = mk('div', 'bd-meta');
        meta.append(mk('span', '', label(r)), mk('span', 'num', r.n + ' · ' + pct(r.n, tot)));
        const track = mk('div', 'track'); const fill = mk('i'); fill.style.width = Math.max(4, Math.round(r.n / top * 100)) + '%';
        track.appendChild(fill); row.append(meta, track); c.appendChild(row);
      });
    };
    bars('Countries', s.countries, r => nm(r.k), cTot);
    bars('Regions', s.regions, r => r.region + ', ' + nm(r.k), s.regions.reduce((a, r) => a + r.n, 0));
    bars('Systems', s.os, r => r.k, s.os.reduce((a, r) => a + r.n, 0));

    const hc = card('Time of day (your local time)');
    const hchart = mk('div', 'chart hours');
    s.hours.forEach((n, h) => {
      const col = mk('div', 'col'); const bar = mk('i', n && n === hmax ? 'on peak' : n ? 'on' : '');
      bar.style.height = n ? Math.max(8, Math.round(n / hmax * 100)) + '%' : '3px';
      bar.title = String(h).padStart(2, '0') + ':00 · ' + n;
      col.appendChild(bar); hchart.appendChild(col);
    });
    const haxis = mk('div', 'axis');
    ['12 AM', '6 AM', '12 PM', '6 PM', '11 PM'].forEach(t => haxis.appendChild(mk('span', '', t)));
    hc.append(hchart, haxis);

    if (s.recent.length) {
      const c = card('Latest scans');
      const ul = mk('ul', 'recent');
      s.recent.forEach(r => {
        const li = mk('li');
        const where = [r.region, r.country ? nm(r.country) : ''].filter(Boolean).join(', ') || 'Unknown place';
        li.append(mk('span', '', fmtTime(r.ts)), mk('span', '', where), mk('span', '', [r.device, r.os].filter(Boolean).join(' · ')));
        ul.appendChild(li);
      });
      c.appendChild(ul);
    }
    body.appendChild(mk('p', 'facts', 'First scan ' + fmtTime(s.first_scan) + '. Latest ' + fmtTime(s.last_scan) + '. Bots and link previews are not counted.'));
  }

  const dynStats = () => withBusy($('#dynStats'), async () => {
    if (!state.dyn) return;
    const out = $('#dynStatsOut');
    if (!out.children.length) out.appendChild(mk('p', 'empty-stats', 'Loading stats…'));
    const tz = -new Date().getTimezoneOffset();   // minutes east of UTC, so days and hours match the owner's clock
    const s = await api('/api/links/' + state.dyn.slug + '?tz=' + tz, 'GET', null, true);
    const keepOpen = out.querySelector('details.more') && out.querySelector('details.more').open;
    renderStats(s);
    if (keepOpen) out.querySelector('details.more').open = true;
    $('#statsAt').textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  });

  /* ---------------------------------------------------------- no accidental zoom */
  // iOS Safari ignores user-scalable=no for pinch, so block the gesture events as well.
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(t => document.addEventListener(t, e => e.preventDefault()));
  document.addEventListener('touchmove', e => { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
  let lastTouchEnd = 0;   // belt and braces for browsers that still zoom on a quick second tap
  document.addEventListener('touchend', e => {
    const t = Date.now();
    if (t - lastTouchEnd < 300 && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) e.preventDefault();
    lastTouchEnd = t;
  }, { passive: false });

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
    document.body.classList.toggle('manage', manageMode);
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
    $('#manageUrl').addEventListener('input', syncDyn);
    $('#manageUrl').addEventListener('keydown', e => { if (e.key === 'Enter' && !$('#dynUpdate').disabled) dynUpdate(); });
    $('#manageName').addEventListener('change', () => { const n = $('#manageName').value.trim(); if (n) { upsertDyn(n); toast('Renamed.'); } });
    $('#manageDup').addEventListener('click', duplicateCurrent);
    $('#manageNew').addEventListener('click', resetToNew);
    $('#copyShort').addEventListener('click', () => {
      if (navigator.clipboard) navigator.clipboard.writeText($('#shortOut').value).then(() => toast('Short link copied.'), () => toast('Couldn’t copy.'));
    });
  }

  /* ------------------------------------------------------------------ boot */
  function boot() {
    if (typeof qrcode !== 'function') {
      toast('The QR library didn’t load. Check your connection and refresh.');
    }
    $$('input, select, textarea').forEach((el, i) => { if (!el.id && !el.name) el.name = el.dataset.f || el.dataset.k || 'field' + i; });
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