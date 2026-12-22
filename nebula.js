// Static deep-sky backdrop: a Milky Way band (with a dark dust rift and a
// dense field of faint unresolved stars) plus a couple of faint emission /
// reflection nebulae. Rendered once per viewport size into an offscreen canvas.

(function () {
  function hash3(x, y, z, seed) {
    let h = seed ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440670441);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function valueNoise(x, y, seed) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const a = hash3(xi, yi, 0, seed), b = hash3(xi + 1, yi, 0, seed);
    const c = hash3(xi, yi + 1, 0, seed), d = hash3(xi + 1, yi + 1, 0, seed);
    const top = a + (b - a) * u, bottom = c + (d - c) * u;
    return (top + (bottom - top) * v) * 2 - 1;
  }

  function fbm(x, y, octaves, seed) {
    let amp = 1, freq = 1, sum = 0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * valueNoise(x * freq, y * freq, seed + i * 131);
      norm += amp;
      amp *= 0.55;
      freq *= 2.05;
    }
    return sum / norm;
  }

  function smoothstep(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  function mulberry32(seed) {
    return function () {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const DUST_COLORS = ["#cad7ff", "#f8f7ff", "#fff4ea", "#ffe2c0"];

  function createNebula(options) {
    const opts = Object.assign({ seed: 612, strength: 1 }, options);

    // Band runs diagonally, from the top towards the bottom-right, clear of Cytapeuta
    function bandGeometry(w, h) {
      const ax = w * 0.32, ay = -h * 0.1;
      const bx = w * 1.02, by = h * 1.1;
      const len = Math.hypot(bx - ax, by - ay);
      return { ax, ay, nx: -(by - ay) / len, ny: (bx - ax) / len, halfWidth: Math.hypot(w, h) * 0.12 };
    }

    function build(width, height, scale) {
      const seed = opts.seed;
      const unit = Math.min(width, height);
      const band = bandGeometry(width, height);

      // 1) Soft gas and dust at low resolution (smoothly upscaled)
      const down = 3;
      const lw = Math.ceil(width / down), lh = Math.ceil(height / down);
      const low = document.createElement("canvas");
      low.width = lw;
      low.height = lh;
      const lctx = low.getContext("2d");
      const img = lctx.createImageData(lw, lh);
      const data = img.data;

      const clouds = [
        // position (fraction of the viewport), size (fraction of min side), colour of the gas
        { x: 0.74, y: 0.3, r: 0.32, c: [255, 95, 150], c2: [120, 170, 255] },
        { x: 0.5, y: 0.08, r: 0.22, c: [110, 205, 220], c2: [150, 120, 255] },
      ];

      for (let py = 0; py < lh; py++) {
        for (let px = 0; px < lw; px++) {
          const x = (px + 0.5) * down, y = (py + 0.5) * down;
          const u = x / unit, v = y / unit;

          // Milky Way band with ragged edges
          let d = (x - band.ax) * band.nx + (y - band.ay) * band.ny;
          d += fbm(u * 1.6, v * 1.6, 4, seed + 1) * band.halfWidth * 0.55;
          const t = d / band.halfWidth;
          const core = Math.exp(-t * t * 1.8);
          let glow = core * (0.5 + 0.5 * fbm(u * 3.2, v * 3.2, 6, seed + 2));
          glow = Math.max(0, glow);

          // Dark dust rift along the middle of the band
          const rift = smoothstep(-0.05, 0.35, fbm(u * 4.5 + 3, v * 4.5, 6, seed + 3)) * Math.exp(-t * t * 9);
          glow *= 1 - 0.8 * rift;

          const warm = Math.exp(-t * t * 6); // the core is yellower, the edges bluer
          // Accumulate alpha-premultiplied colour
          let a = glow * 0.32;
          let r = a * (150 + 80 * warm);
          let g = a * (160 + 50 * warm);
          let b = a * (210 - 30 * warm);

          // Faint nebulae
          for (const cl of clouds) {
            const dx = (x / width - cl.x) * (width / unit), dy = (y / height - cl.y) * (height / unit);
            const fall = Math.exp(-(dx * dx + dy * dy) / (cl.r * cl.r));
            if (fall < 0.01) continue;
            const n = fbm(u * 2.6 + cl.x * 10, v * 2.6, 6, seed + 7);
            const wisps = smoothstep(-0.1, 0.45, n) * fall;
            const mix = 0.5 + 0.5 * fbm(u * 1.8, v * 1.8 + 5, 3, seed + 9);
            const na = wisps * 0.36;
            r += na * (cl.c[0] * mix + cl.c2[0] * (1 - mix));
            g += na * (cl.c[1] * mix + cl.c2[1] * (1 - mix));
            b += na * (cl.c[2] * mix + cl.c2[2] * (1 - mix));
            a += na;
          }

          const o = (py * lw + px) * 4;
          const inv = a > 0 ? 1 / a : 0;
          data[o] = r * inv;
          data[o + 1] = g * inv;
          data[o + 2] = b * inv;
          data[o + 3] = Math.min(0.6, a) * opts.strength * 255;
        }
      }
      lctx.putImageData(img, 0, 0);

      // 2) Compose at full resolution and sprinkle unresolved stars in the band
      const out = document.createElement("canvas");
      out.width = Math.round(width * scale);
      out.height = Math.round(height * scale);
      const ctx = out.getContext("2d");
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(low, 0, 0, width, height);

      const rand = mulberry32(seed + 99);
      const attempts = Math.round((width * height) / 90);
      for (let i = 0; i < attempts; i++) {
        const x = rand() * width, y = rand() * height;
        const d = (x - band.ax) * band.nx + (y - band.ay) * band.ny;
        const t = d / band.halfWidth;
        const density = 0.06 + 0.94 * Math.exp(-t * t * 2.2);
        if (rand() > density) continue;
        const bright = Math.pow(rand(), 3);
        ctx.globalAlpha = (0.12 + 0.5 * bright) * opts.strength;
        ctx.fillStyle = DUST_COLORS[(rand() * DUST_COLORS.length) | 0];
        const s = 0.35 + bright * 0.6;
        ctx.fillRect(x - s / 2, y - s / 2, s, s);
      }
      ctx.globalAlpha = 1;

      return out;
    }

    return { build };
  }

  window.createNebula = createNebula;
})();
