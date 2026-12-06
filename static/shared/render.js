/* Общий код витрины и админки:
 *  - Shop.*   — выбор опций и расчёт цены (повторяет app/logic.py)
 *  - Mockup.* — живое превью: картина + рамка/подрамник рисуются на canvas прямо в телефоне
 */
(function (global) {
  'use strict';

  // ======================= ЛОГИКА ОПЦИЙ И ЦЕНЫ =======================
  const Shop = {
    /** Опции товара, видимые при текущем выборе: [{option, values}] */
    visible(type, product, sel) {
      const enabled = new Set(product.enabled_values || []);
      const chosen = new Set();
      const out = [];
      for (const o of type.options) {
        const values = o.values.filter(v => enabled.has(v.id));
        if (!values.length) continue;
        if (o.visible_if_value_id && !chosen.has(o.visible_if_value_id)) continue;
        out.push({ option: o, values });
        if (sel[o.id] != null) chosen.add(sel[o.id]);
      }
      return out;
    },

    /** Цена выбранной комбинации или null, если такой вариант не продаётся */
    price(type, product, sel) {
      const keyIds = [];
      let delta = 0;
      for (const { option, values } of Shop.visible(type, product, sel)) {
        const v = values.find(x => x.id === sel[option.id]);
        if (!v) return null;
        if (option.affects_price) keyIds.push(v.id); else delta += v.price_delta || 0;
      }
      const base = (product.prices || {})[keyIds.sort((a, b) => a - b).join('-')];
      return base ? Number(base) + delta : null;
    },

    /** Все продаваемые комбинации (их немного — перебираем) */
    combos(type, product) {
      const res = [];
      const walk = (i, sel) => {
        const vis = Shop.visible(type, product, sel);
        const next = vis.find(x => sel[x.option.id] == null);
        if (!next) { const p = Shop.price(type, product, sel); if (p) res.push({ sel: { ...sel }, price: p }); return; }
        for (const v of next.values) walk(i + 1, { ...sel, [next.option.id]: v.id });
      };
      walk(0, {});
      return res;
    },

    /** Лучший рабочий вариант: обязательно с `fixed` значениями, максимально похожий на текущий выбор */
    nearest(type, product, current, fixed = {}) {
      let best = null, bestScore = -1;
      for (const c of Shop.combos(type, product)) {
        if (Object.entries(fixed).some(([k, v]) => c.sel[k] !== v)) continue;
        let score = 0;
        for (const [k, v] of Object.entries(current)) if (c.sel[k] === v) score++;
        if (score > bestScore) { best = c; bestScore = score; }
      }
      return best;
    },

    /** Начальный выбор: самый дешёвый вариант */
    initial(type, product) {
      const all = Shop.combos(type, product);
      all.sort((a, b) => a.price - b.price);
      return all[0] || null;
    },

    /** Значение доступно, если есть хоть одна продаваемая комбинация с ним */
    availableValues(type, product) {
      const s = new Set();
      for (const c of Shop.combos(type, product)) Object.values(c.sel).forEach(v => s.add(v));
      return s;
    },

    /** Что рисовать: размер, рамка, основа */
    renderParams(type, product, sel, frames) {
      let size = null, frame = null;
      for (const { option, values } of Shop.visible(type, product, sel)) {
        const v = values.find(x => x.id === sel[option.id]);
        if (!v) continue;
        if (option.kind === 'size' && v.width_cm && v.height_cm) size = v;
        if (option.kind === 'frame' && v.frame_id) frame = frames.find(f => f.id === v.frame_id) || null;
      }
      return { base: type.base || 'canvas', size, frame };
    },
  };

  // ======================= ПРЕВЬЮ =======================
  const texCache = new Map();
  function loadImage(url) {
    if (!url) return Promise.resolve(null);
    if (texCache.has(url)) return texCache.get(url);
    const p = new Promise(res => {
      const im = new Image();
      im.crossOrigin = 'anonymous';
      im.onload = () => res(im);
      im.onerror = () => res(null);
      im.src = url;
    });
    texCache.set(url, p);
    return p;
  }

  let canvasGrain = null;
  function grainPattern(ctx) {
    if (canvasGrain) return ctx.createPattern(canvasGrain, 'repeat');
    const N = 96, c = document.createElement('canvas');
    c.width = c.height = N;
    const g = c.getContext('2d');
    const d = g.createImageData(N, N);
    const rnd = () => Math.random() * 2 - 1;
    const rowJ = Array.from({ length: N }, () => rnd() * 10), colJ = Array.from({ length: N }, () => rnd() * 10);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      // нити основы и утка: синусы по x и y + неровность нитей + шум
      const warp = Math.sin(x * Math.PI / 1.5) * 16 + colJ[x];
      const weft = Math.sin(y * Math.PI / 1.5) * 16 + rowJ[y];
      const over = ((x >> 1) + (y >> 1)) % 2 ? warp : weft;
      const v = 128 + over + rnd() * 9;
      d.data[i] = d.data[i + 1] = d.data[i + 2] = v;
      d.data[i + 3] = 255;
    }
    g.putImageData(d, 0, 0);
    canvasGrain = c;
    return ctx.createPattern(c, 'repeat');
  }

  /** Какая часть картинки попадёт на холст: обрезка вокруг главной точки кадра */
  function cropRect(iw, ih, Wcm, Hcm, crop) {
    const target = Wcm / Hcm;
    let sw = iw, sh = ih;
    if (iw / ih > target) sw = ih * target; else sh = iw / target;
    const fx = crop && crop.x != null ? +crop.x : 0.5, fy = crop && crop.y != null ? +crop.y : 0.5;
    const sx = Math.min(Math.max(fx * iw - sw / 2, 0), iw - sw);
    const sy = Math.min(Math.max(fy * ih - sh / 2, 0), ih - sh);
    return { sx, sy, sw, sh };
  }

  /** Ориентация: размер «70×50» поворачиваем под картинку */
  function orient(size, img) {
    const a = size ? +size.width_cm : img.width, b = size ? +size.height_cm : img.height;
    const L = Math.max(a, b), S = Math.min(a, b);
    return img.width >= img.height ? [L, S] : [S, L];
  }

  /** Лицевая сторона (рамка + картина) в отдельный canvas. px — пикселей на см. */
  function drawFront(img, p, pxPerCm, tex) {
    const [Wcm, Hcm] = orient(p.size, img);
    const f = p.frame;
    const fw = f ? (+f.width_cm || 0) * pxPerCm : 0;
    const mat = f ? (+f.mat_cm || 0) * pxPerCm : 0;
    const aw = Wcm * pxPerCm, ah = Hcm * pxPerCm;
    const OW = Math.round(aw + 2 * (fw + mat)), OH = Math.round(ah + 2 * (fw + mat));
    const c = document.createElement('canvas');
    c.width = OW; c.height = OH;
    const ctx = c.getContext('2d');
    const ax = fw + mat, ay = fw + mat;

    // паспарту
    if (mat > 0) { ctx.fillStyle = '#f3f0e8'; ctx.fillRect(fw, fw, OW - 2 * fw, OH - 2 * fw); }

    // картина: заполняем формат, лишнее срезается вокруг главной точки кадра
    const cr = cropRect(img.width, img.height, Wcm, Hcm, p.crop);
    ctx.drawImage(img, cr.sx, cr.sy, cr.sw, cr.sh, ax, ay, aw, ah);

    if (p.base === 'canvas') { // фактура холста
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.globalCompositeOperation = 'soft-light';
      ctx.fillStyle = grainPattern(ctx);
      ctx.fillRect(ax, ay, aw, ah);
      ctx.restore();
    } else if (mat <= 0) { // бумага постера: едва заметная матовость
      ctx.save();
      ctx.globalAlpha = 0.06;
      ctx.globalCompositeOperation = 'soft-light';
      ctx.fillStyle = grainPattern(ctx);
      ctx.fillRect(ax, ay, aw, ah);
      ctx.restore();
    }

    if (f) {
      // тень от рамки на картину
      const sh2 = Math.max(4, fw * 0.35);
      const shade = (x0, y0, x1, y1, rx, ry, rw, rh) => {
        const g = ctx.createLinearGradient(x0, y0, x1, y1);
        g.addColorStop(0, 'rgba(0,0,0,0.38)'); g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g; ctx.fillRect(rx, ry, rw, rh);
      };
      shade(0, fw, 0, fw + sh2, fw, fw, OW - 2 * fw, sh2);
      shade(fw, 0, fw + sh2, 0, fw, fw, sh2, OH - 2 * fw);
      shade(0, OH - fw, 0, OH - fw - sh2 * 0.5, fw, OH - fw - sh2 * 0.5, OW - 2 * fw, sh2 * 0.5);

      if (f.glass) { // блик стекла / акрила
        ctx.save();
        ctx.beginPath(); ctx.rect(fw, fw, OW - 2 * fw, OH - 2 * fw); ctx.clip();
        const g = ctx.createLinearGradient(0, 0, OW, OH);
        g.addColorStop(0.0, 'rgba(255,255,255,0.00)');
        g.addColorStop(0.28, 'rgba(255,255,255,0.00)');
        g.addColorStop(0.36, 'rgba(255,255,255,0.11)');
        g.addColorStop(0.44, 'rgba(255,255,255,0.03)');
        g.addColorStop(0.62, 'rgba(255,255,255,0.00)');
        g.addColorStop(0.70, 'rgba(255,255,255,0.08)');
        g.addColorStop(0.74, 'rgba(255,255,255,0.00)');
        ctx.fillStyle = g; ctx.fillRect(0, 0, OW, OH);
        ctx.restore();
      }
      drawFrame(ctx, OW, OH, fw, f, tex);
    } else if (p.base === 'canvas') {
      // край подрамника: холст огибает рейку — светлее сверху/слева, темнее справа/снизу
      const e = Math.max(1.5, Math.min(OW, OH) * 0.006);
      const edge = (x0, y0, x1, y1, rx, ry, rw, rh, col) => {
        const g = ctx.createLinearGradient(x0, y0, x1, y1);
        g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g; ctx.fillRect(rx, ry, rw, rh);
      };
      edge(0, 0, 0, e * 3, 0, 0, OW, e * 3, 'rgba(255,255,255,0.22)');
      edge(0, 0, e * 3, 0, 0, 0, e * 3, OH, 'rgba(255,255,255,0.12)');
      edge(OW, 0, OW - e * 3, 0, OW - e * 3, 0, e * 3, OH, 'rgba(0,0,0,0.28)');
      edge(0, OH, 0, OH - e * 3, 0, OH - e * 3, OW, e * 3, 'rgba(0,0,0,0.34)');
    }

    // общий свет галереи: сверху слева светлее, к правому нижнему углу темнее
    const light = ctx.createLinearGradient(0, 0, OW, OH);
    light.addColorStop(0, 'rgba(255,248,235,0.10)');
    light.addColorStop(0.45, 'rgba(255,248,235,0)');
    light.addColorStop(1, 'rgba(0,0,0,0.14)');
    ctx.fillStyle = light; ctx.fillRect(0, 0, OW, OH);
    return { c, OW, OH, fw, Wcm, Hcm };
  }

  /** Рамка: 4 стороны с запилом под 45°, текстура тянется вдоль стороны */
  /** Настоящая рамка с фото: 9 кусков. Углы как есть, стороны тянутся по длине — подходит под любой размер */
  function drawPhotoFrame(ctx, OW, OH, fw, tex, s) {
    const W = tex.width, H = tex.height;
    s = Math.max(1, Math.min(s || Math.round(Math.min(W, H) * 0.05), W / 2 - 1, H / 2 - 1));
    const d = (sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(tex, sx, sy, sw, sh, dx, dy, dw, dh);
    d(0, 0, s, s, 0, 0, fw, fw);                                   // углы
    d(W - s, 0, s, s, OW - fw, 0, fw, fw);
    d(0, H - s, s, s, 0, OH - fw, fw, fw);
    d(W - s, H - s, s, s, OW - fw, OH - fw, fw, fw);
    d(s, 0, W - 2 * s, s, fw, 0, OW - 2 * fw, fw);                 // стороны
    d(s, H - s, W - 2 * s, s, fw, OH - fw, OW - 2 * fw, fw);
    d(0, s, s, H - 2 * s, 0, fw, fw, OH - 2 * fw);
    d(W - s, s, s, H - 2 * s, OW - fw, fw, fw, OH - 2 * fw);
  }

  function drawFrame(ctx, OW, OH, fw, f, tex) {
    if (f.kind === 'photo' && tex) return drawPhotoFrame(ctx, OW, OH, fw, tex, f.slice_px);
    const light = ['rgba(255,255,255,0.10)', 'rgba(0,0,0,0.10)', 'rgba(0,0,0,0.24)', 'rgba(255,255,255,0.03)'];
    for (let k = 0; k < 4; k++) {
      const A = k % 2 ? OH : OW, B = k % 2 ? OW : OH;
      ctx.save();
      ctx.translate(OW / 2, OH / 2);
      ctx.rotate(k * Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(-A / 2, -B / 2); ctx.lineTo(A / 2, -B / 2);
      ctx.lineTo(A / 2 - fw, -B / 2 + fw); ctx.lineTo(-A / 2 + fw, -B / 2 + fw);
      ctx.closePath();
      ctx.clip();
      if (tex) {
        const tw = tex.width * (fw / tex.height);
        for (let x = -A / 2; x < A / 2; x += tw) ctx.drawImage(tex, x, -B / 2, tw + 1, fw);
      } else {
        ctx.fillStyle = f.color || '#222';
        ctx.fillRect(-A / 2, -B / 2, A, fw);
        const g = ctx.createLinearGradient(0, -B / 2, 0, -B / 2 + fw); // объём профиля
        g.addColorStop(0, 'rgba(0,0,0,0.25)'); g.addColorStop(0.15, 'rgba(255,255,255,0.12)');
        g.addColorStop(0.7, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.3)');
        ctx.fillStyle = g; ctx.fillRect(-A / 2, -B / 2, A, fw);
      }
      ctx.fillStyle = light[k];
      ctx.fillRect(-A / 2, -B / 2, A, fw);
      ctx.restore();
    }
    // фаска: светлая кромка снаружи сверху/слева, тёмная внизу/справа
    const b = Math.max(1, fw * 0.06);
    ctx.fillStyle = 'rgba(255,255,255,0.16)'; ctx.fillRect(0, 0, OW, b); ctx.fillRect(0, 0, b, OH);
    ctx.fillStyle = 'rgba(0,0,0,0.30)'; ctx.fillRect(0, OH - b, OW, b); ctx.fillRect(OW - b, 0, b, OH);
    // внутренний уступ у картины
    const lip = Math.max(1, fw * 0.07);
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = lip;
    ctx.strokeRect(fw - lip / 2, fw - lip / 2, OW - 2 * fw + lip, OH - 2 * fw + lip);
    ctx.strokeStyle = 'rgba(255,255,255,0.10)'; ctx.lineWidth = Math.max(1, lip * 0.5);
    ctx.strokeRect(fw - lip * 1.6, fw - lip * 1.6, OW - 2 * fw + lip * 3.2, OH - 2 * fw + lip * 3.2);
    // тонкие линии запила
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    [[0, 0, fw, fw], [OW, 0, OW - fw, fw], [0, OH, fw, OH - fw], [OW, OH, OW - fw, OH - fw]]
      .forEach(([a, b, c2, d]) => { ctx.moveTo(a, b); ctx.lineTo(c2, d); });
    ctx.stroke();
  }

  /** Боковая грань (для вида в наклоне): у холста — завёрнутый край картины, у рамки — торец */
  function sideStrip(img, p, front, depthPx, tex) {
    const c = document.createElement('canvas');
    c.width = Math.max(2, Math.round(depthPx)); c.height = front.OH;
    const ctx = c.getContext('2d');
    if (p.frame) {
      if (tex && p.frame.kind === 'photo') {
        const sl = p.frame.slice_px || 20;   // торец — внешний край левой стороны рамки с фото
        ctx.drawImage(tex, 0, sl, Math.max(2, sl * 0.3), tex.height - 2 * sl, 0, 0, c.width, c.height);
      } else if (tex) ctx.drawImage(tex, 0, 0, tex.width, Math.max(2, tex.height * 0.08), 0, 0, c.width, c.height);
      else { ctx.fillStyle = p.frame.color || '#222'; ctx.fillRect(0, 0, c.width, c.height); }
    } else {
      // край картины, завёрнутый на подрамник (столбец 0 — у лицевой стороны)
      ctx.drawImage(front.c, 0, 0, c.width, front.OH, 0, 0, c.width, c.height);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    ctx.fillRect(0, 0, c.width, c.height);
    return c;
  }

  /**
   * Нарисовать превью в canvas.
   * opts: {img, base, size, frame, maxCm, tilt}
   *   maxCm — самая большая сторона среди размеров товара: так разные размеры видны в масштабе
   */
  async function render(canvas, opts) {
    const img = opts.img;
    if (!img) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    const tex = opts.frame && (opts.frame.kind === 'texture' || opts.frame.kind === 'photo') ? await loadImage(opts.frame.texture_url) : null;
    const [Wcm, Hcm] = orient(opts.size, img);
    const fwcm = opts.frame ? (+opts.frame.width_cm || 0) + (+opts.frame.mat_cm || 0) : 0;
    const ref = Math.max(opts.maxCm || 0, Math.max(Wcm, Hcm)) + 2 * (opts.maxFrameCm || fwcm);
    const box = Math.min(cw, ch) * (opts.tilt ? 0.74 : 0.82);
    const pxPerCm = box / ref;
    const front = drawFront(img, opts, pxPerCm * dpr, tex);
    const OW = front.OW / dpr, OH = front.OH / dpr;
    const cx = cw / 2, cy = ch / 2 - ch * 0.02;

    if (!opts.tilt) {
      const X = cx - OW / 2, Y = cy - OH / 2;
      const depthPx = (opts.frame ? 2.5 : 3.5) * pxPerCm;     // толщина подрамника/рамки
      const shadow = (color, blur, dx, dy) => {
        ctx.save();
        ctx.shadowColor = color; ctx.shadowBlur = blur * dpr; ctx.shadowOffsetX = dx * dpr; ctx.shadowOffsetY = dy * dpr;
        ctx.fillStyle = '#000'; ctx.fillRect(X, Y, OW, OH);
        ctx.restore();
      };
      shadow('rgba(40,28,14,0.22)', Math.max(14, OW * 0.10), OW * 0.012, Math.max(8, OW * 0.05));   // мягкая дальняя
      shadow('rgba(25,16,8,0.40)', Math.max(3, depthPx * 0.9), depthPx * 0.25, depthPx * 0.55);       // контактная
      ctx.drawImage(front.c, X, Y, OW, OH);
      return;
    }

    // ----- вид в наклоне: честная перспектива полосками -----
    const theta = 26 * Math.PI / 180, cos = Math.cos(theta), sin = Math.sin(theta);
    const focal = Math.max(OW, OH) * 2.4;
    const depthCm = opts.frame ? Math.max(2.5, +opts.frame.width_cm * 0.6) : 3.5;
    const depth = depthCm * pxPerCm;
    const proj = (x, z0) => {               // поворот вокруг вертикальной оси + перспектива
      const xr = x * cos - z0 * sin, zr = x * sin + z0 * cos;
      const s = focal / (focal + zr);
      return { X: cx + xr * s, s };
    };
    const side = sideStrip(img, opts, front, depth * dpr, tex);

    // тень на стене. Без ctx.filter (его нет в Safari на iPhone): рисуем фигуру далеко за краем,
    // а на место выводим только её размытую тень (shadowBlur работает везде)
    const l = proj(-OW / 2, 0), r = proj(OW / 2, 0);
    const blurPoly = (pts, color, blur) => {
      const far = 10000;
      ctx.save();
      ctx.shadowColor = color; ctx.shadowBlur = blur * dpr; ctx.shadowOffsetX = far * dpr; ctx.shadowOffsetY = 0;
      ctx.fillStyle = '#000';
      ctx.beginPath();
      pts.forEach(([x, y], i) => i ? ctx.lineTo(x - far, y) : ctx.moveTo(x - far, y));
      ctx.closePath(); ctx.fill();
      ctx.restore();
    };
    const sh = Math.max(6, OW * 0.03);
    blurPoly([[l.X + sh * 0.6, cy - OH * l.s / 2 + sh], [r.X + sh * 1.6, cy - OH * r.s / 2 + sh * 1.2],
              [r.X + sh * 1.6, cy + OH * r.s / 2 + sh * 1.8], [l.X + sh * 0.6, cy + OH * l.s / 2 + sh * 1.5]],
             'rgba(40,28,14,0.30)', Math.max(14, OW * 0.07));
    blurPoly([[l.X + 2, cy - OH * l.s / 2 + 3], [r.X + 5, cy - OH * r.s / 2 + 4],
              [r.X + 5, cy + OH * r.s / 2 + 6], [l.X + 2, cy + OH * l.s / 2 + 5]],
             'rgba(25,16,8,0.35)', Math.max(4, depth * 0.8));

    const strips = 220;
    // боковая грань (слева — ближе к зрителю)
    for (let i = 0; i < 40; i++) {
      const t0 = i / 40, t1 = (i + 1) / 40;
      const a = proj(-OW / 2, depth * t1), b = proj(-OW / 2, depth * t0);
      const h = OH * (a.s + b.s) / 2;
      ctx.drawImage(side, side.width * t0, 0, Math.max(1, side.width / 40), side.height,
        a.X, cy - h / 2, Math.max(0.6, b.X - a.X + 0.6), h);
    }
    // лицевая сторона
    for (let i = 0; i < strips; i++) {
      const x0 = -OW / 2 + OW * i / strips, x1 = -OW / 2 + OW * (i + 1) / strips;
      const a = proj(x0, 0), b = proj(x1, 0);
      const h = OH * (a.s + b.s) / 2;
      ctx.drawImage(front.c, front.OW * i / strips, 0, front.OW / strips, front.OH,
        a.X, cy - h / 2, b.X - a.X + 0.7, h);
    }
  }

  global.Shop = Shop;
  global.Mockup = { render, loadImage, orient, cropRect };
})(window);
