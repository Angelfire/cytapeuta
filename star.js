// Cytapeuta: a procedural, luminous blue-white star.
//
// Photosphere: large, slowly evolving convection patches (tinted cooler) over
// fine cellular granulation; both are pairs of layers that cross-fade so the
// surface "boils". Mild limb darkening keeps the disk bright to the edge.
// Around it: a soft blue-white corona with short fuzzy rays, glare spilling
// over the limb and a wide bloom. The light flickers irregularly (smooth
// 1D noise at several rates), like a star seen through the air at night.

(function () {
  // Full-detail surface texture, and a quick low-res preview used until it is ready
  const TEX_W = 768;
  const TEX_H = 384;
  const PREVIEW_W = 256;
  const PREVIEW_H = 128;
  const TWO_PI = Math.PI * 2;

  // ---------- deterministic noise ----------

  function hash3(x, y, z, seed) {
    let h = seed ^ Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1440670441);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  }

  function valueNoise(x, y, z, seed) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const w = zf * zf * zf * (zf * (zf * 6 - 15) + 10);

    const c000 = hash3(xi, yi, zi, seed), c100 = hash3(xi + 1, yi, zi, seed);
    const c010 = hash3(xi, yi + 1, zi, seed), c110 = hash3(xi + 1, yi + 1, zi, seed);
    const c001 = hash3(xi, yi, zi + 1, seed), c101 = hash3(xi + 1, yi, zi + 1, seed);
    const c011 = hash3(xi, yi + 1, zi + 1, seed), c111 = hash3(xi + 1, yi + 1, zi + 1, seed);

    const x00 = c000 + (c100 - c000) * u, x10 = c010 + (c110 - c010) * u;
    const x01 = c001 + (c101 - c001) * u, x11 = c011 + (c111 - c011) * u;
    const y0 = x00 + (x10 - x00) * v, y1 = x01 + (x11 - x01) * v;
    return (y0 + (y1 - y0) * w) * 2 - 1; // [-1, 1]
  }

  function fbm(x, y, z, octaves, gain, seed) {
    let amp = 1, freq = 1, sum = 0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * valueNoise(x * freq, y * freq, z * freq, seed + i * 1013);
      norm += amp;
      amp *= gain;
      freq *= 2.03;
    }
    return sum / norm;
  }

  // Smooth 1D noise in [-1, 1] for time-based flicker
  function noise1(t, seed) {
    return valueNoise(t, 0.5, 0.5, seed);
  }

  // Granule brightness from 3D cellular noise: bright cell centres, dark lanes
  function granule(x, y, z, seed) {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    let d1 = 9, d2 = 9;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cx = xi + dx, cy = yi + dy, cz = zi + dz;
          const fx = cx + hash3(cx, cy, cz, seed) - x;
          const fy = cy + hash3(cx, cy, cz, seed + 1) - y;
          const fz = cz + hash3(cx, cy, cz, seed + 2) - z;
          const d = fx * fx + fy * fy + fz * fz;
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) {
            d2 = d;
          }
        }
      }
    }
    const lane = smoothstep(0, 0.35, Math.sqrt(d2) - Math.sqrt(d1));
    return lane * (1.1 - 0.5 * Math.sqrt(d1));
  }

  function smoothstep(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  // ---------- photosphere texture ----------

  function patchField(px, py, pz, seed) {
    // Billowy convection cells with ragged, wispy edges
    const warp = 0.35 * fbm(px * 3, py * 3, pz * 3, 3, 0.5, seed + 3);
    const p = fbm(px * 2.2 + warp, py * 2.2 - warp, pz * 2.2 + warp, 6, 0.58, seed);
    const detail = 0.55 + 0.45 * (0.5 + 0.5 * fbm(px * 14, py * 14, pz * 14, 3, 0.55, seed + 7));
    return smoothstep(0.02, 0.32, p) * detail;
  }

  // Builds the surface texture row by row. Each call to the returned step()
  // works until the deadline (ms timestamp) and returns the surface when done.
  function surfaceBuilder(seed, w, h) {
    const n = w * h;
    const surface = {
      w,
      h,
      granA: new Float32Array(n),
      granB: new Float32Array(n),
      patchA: new Float32Array(n),
      patchB: new Float32Array(n),
    };
    const F = 26; // granulation frequency
    let ty = 0;

    return function step(deadline) {
      while (ty < h) {
        const lat = (0.5 - (ty + 0.5) / h) * Math.PI;
        const cl = Math.cos(lat), sl = Math.sin(lat);

        for (let tx = 0; tx < w; tx++) {
          const lon = ((tx + 0.5) / w) * TWO_PI - Math.PI;
          const px = cl * Math.sin(lon), py = sl, pz = cl * Math.cos(lon);
          const i = ty * w + tx;

          surface.granA[i] = granule(px * F, py * F, pz * F, seed + 101);
          surface.granB[i] = granule(px * F + 0.5, py * F + 0.31, pz * F + 0.77, seed + 202);
          surface.patchA[i] = patchField(px, py, pz, seed + 301);
          surface.patchB[i] = patchField(px, py, pz, seed + 401);
        }
        ty++;
        if (performance.now() > deadline) break;
      }
      return ty >= h ? surface : null;
    };
  }

  // ---------- corona sprite ----------

  const CORONA_EXTENT = 3.2; // sprite half-size in stellar radii

  function generateCorona(seed, color) {
    const size = 640;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const image = ctx.createImageData(size, size);
    const data = image.data;
    const c = size / 2;
    const unit = c / CORONA_EXTENT;

    // The rays vary mostly with angle and only slowly with radius, so sample the
    // noise on a small polar table and interpolate (~10x cheaper than per pixel)
    const A = 720, R = 24;
    const rayTable = new Float32Array(A * R);
    for (let ai = 0; ai < A; ai++) {
      const a = (ai / A) * TWO_PI;
      const ca = Math.cos(a), sa = Math.sin(a);
      for (let ri = 0; ri < R; ri++) {
        const rr = 1 + (ri / (R - 1)) * (CORONA_EXTENT - 1);
        rayTable[ai * R + ri] = fbm(ca * 9, sa * 9, rr * 0.6, 4, 0.55, seed + 71);
      }
    }

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x + 0.5 - c) / unit;
        const dy = (y + 0.5 - c) / unit;
        const rr = Math.max(1, Math.hypot(dx, dy));
        // Many short, soft rays: angular noise barely changing with radius
        const fa = (((Math.atan2(dy, dx) + TWO_PI) % TWO_PI) / TWO_PI) * A;
        const fr = Math.min(R - 1, ((rr - 1) / (CORONA_EXTENT - 1)) * (R - 1));
        const a0 = (fa | 0) % A, a1 = (a0 + 1) % A, r0 = fr | 0, r1 = Math.min(R - 1, r0 + 1);
        const wa = fa - a0, wr = fr - r0;
        const rays =
          (rayTable[a0 * R + r0] * (1 - wr) + rayTable[a0 * R + r1] * wr) * (1 - wa) +
          (rayTable[a1 * R + r0] * (1 - wr) + rayTable[a1 * R + r1] * wr) * wa;
        const rayI = Math.max(0, 0.35 + 1.1 * rays);

        const halo = Math.exp(-(rr - 1) / 0.18) * 0.5; // soft glow hugging the limb
        const streak = Math.exp(-(rr - 1) / 0.45) * rayI * 0.45; // fuzzy rays
        const wide = Math.pow(rr, -3) * 0.25;
        const edgeFade = 1 - smoothstep(CORONA_EXTENT * 0.7, CORONA_EXTENT, rr);

        const I = (halo + streak + wide) * edgeFade;
        const alpha = 1 - Math.exp(-I * 1.1);

        const o = (y * size + x) * 4;
        data[o] = color[0] * 255;
        data[o + 1] = color[1] * 255;
        data[o + 2] = color[2] * 255;
        data[o + 3] = alpha * 255;
      }
    }

    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  // ---------- renderer ----------

  function createStar(options) {
    const opts = Object.assign(
      {
        seed: 612,
        // Linear RGB: hot blue-white photosphere, cooler bluish convection patches
        color: [0.96, 0.98, 1.0],
        patchColor: [0.2, 0.28, 0.72],
        patchStrength: 0.9,
        patchDarken: 0.65, // how much patches dim the surface (0 = only tint)
        limb: [0.22, 0.2, 0.16], // weak limb darkening, slightly less in blue
        brightness: 2.8,
        glow: [205, 220, 255], // sRGB colour of corona / bloom
        tilt: 0.25,
        spin: 0.012, // radians per second
        boil: 0.3, // granulation cross-fade speed
        drift: 0.05, // convection patch cross-fade speed
      },
      options
    );

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    let image = null;
    let surface = null;
    let corona = null;

    const LUT_SIZE = 4096;
    const LUT_MAX = 4;
    const lut = new Uint8ClampedArray(LUT_SIZE);
    for (let i = 0; i < LUT_SIZE; i++) {
      const v = (i / (LUT_SIZE - 1)) * LUT_MAX;
      const mapped = 1 - Math.exp(-v);
      const srgb = mapped <= 0.0031308 ? mapped * 12.92 : 1.055 * Math.pow(mapped, 1 / 2.4) - 0.055;
      lut[i] = Math.round(srgb * 255);
    }
    const toByte = (v) => lut[Math.min(LUT_SIZE - 1, (v * ((LUT_SIZE - 1) / LUT_MAX)) | 0)];

    // Irregular twinkle: a slow swell plus quicker, smaller shimmers
    function flicker(timeSec) {
      return (
        1 +
        0.18 * noise1(timeSec * 0.6, opts.seed + 1) +
        0.12 * noise1(timeSec * 2.3, opts.seed + 2) +
        0.07 * noise1(timeSec * 7.1, opts.seed + 3)
      );
    }

    // "Breathing": every 20-45 s the star swells in light for a few seconds
    // (quick inhale, slow exhale). Returns 0..1.
    let breathStart = -Infinity;
    let breathDur = 6;
    let nextBreath = 6 + Math.random() * 4; // first one soon after load
    function breath(timeSec) {
      if (timeSec >= nextBreath) {
        breathStart = nextBreath;
        breathDur = 5 + Math.random() * 3;
        nextBreath = breathStart + breathDur + 20 + Math.random() * 25;
      }
      const p = (timeSec - breathStart) / breathDur;
      if (p <= 0 || p >= 1) return 0;
      const rise = 0.3;
      return p < rise ? smoothstep(0, 1, p / rise) : 1 - smoothstep(0, 1, (p - rise) / (1 - rise));
    }

    // Overall light intensity: twinkle times breath
    function intensity(timeSec) {
      return flicker(timeSec) * (1 + 0.7 * breath(timeSec));
    }

    // Ready for the very first frame: corona + low-res surface (~50 ms together).
    // The full-detail surface is then built in small slices between frames and
    // swapped in when complete; it is the same pattern, only sharper.
    function generate() {
      corona = generateCorona(opts.seed, opts.glow.map((v) => v / 255));
      surface = surfaceBuilder(opts.seed, PREVIEW_W, PREVIEW_H)(Infinity);

      const build = surfaceBuilder(opts.seed, TEX_W, TEX_H);
      const idle = window.requestIdleCallback || ((cb) => setTimeout(() => cb({ timeRemaining: () => 8 }), 16));
      const work = (deadline) => {
        const full = build(performance.now() + Math.max(4, Math.min(10, deadline.timeRemaining())));
        if (full) surface = full;
        else idle(work);
      };
      idle(work);
    }

    function renderDisk(radiusPx, timeSec) {
      const size = Math.ceil(radiusPx * 2) + 2;
      if (canvas.width !== size) {
        canvas.width = size;
        canvas.height = size;
        image = ctx.createImageData(size, size);
      }

      const data = image.data;
      const c = size / 2;

      const th = timeSec * opts.spin;
      const ct = Math.cos(opts.tilt), st = Math.sin(opts.tilt);
      const cs = Math.cos(th), ss = Math.sin(th);
      const m00 = cs * ct, m01 = cs * st, m02 = -ss;
      const m10 = -st, m11 = ct;
      const m20 = ss * ct, m21 = ss * st, m22 = cs;

      const gMix = 0.5 + 0.5 * Math.sin(timeSec * opts.boil);
      const pMix = 0.5 + 0.5 * Math.sin(timeSec * opts.drift);

      const { w: TW, h: TH, granA, granB, patchA, patchB } = surface;
      const [cr, cg, cb] = opts.color;
      const [pr, pg, pb] = opts.patchColor;
      const [ur, ug, ub] = opts.limb;
      const ps = opts.patchStrength;
      const pd = opts.patchDarken;
      const B = opts.brightness * (1 + 0.5 * (flicker(timeSec) - 1)) * (1 + 0.3 * breath(timeSec));
      const invR = 1 / radiusPx;
      const lonScale = TW / TWO_PI;
      const latScale = TH / Math.PI;

      for (let py = 0; py < size; py++) {
        const vy = -(py + 0.5 - c) * invR;
        for (let px = 0; px < size; px++) {
          const o = (py * size + px) * 4;
          const vx = (px + 0.5 - c) * invR;
          const r2 = vx * vx + vy * vy;
          const edge = (1 - Math.sqrt(r2)) * radiusPx + 0.5;
          if (edge <= 0) {
            data[o + 3] = 0;
            continue;
          }
          const mu = Math.sqrt(Math.max(0, 1 - r2));

          const bx = m00 * vx + m01 * vy + m02 * mu;
          const by = m10 * vx + m11 * vy;
          const bz = m20 * vx + m21 * vy + m22 * mu;

          let fx = (Math.atan2(bx, bz) + Math.PI) * lonScale - 0.5;
          let fy = (Math.PI / 2 - Math.asin(by < -1 ? -1 : by > 1 ? 1 : by)) * latScale - 0.5;
          if (fx < 0) fx += TW;
          if (fy < 0) fy = 0;
          if (fy > TH - 1) fy = TH - 1;
          const x0 = fx | 0, y0 = fy | 0;
          const ax = fx - x0, ay = fy - y0;
          const x1 = x0 + 1 >= TW ? 0 : x0 + 1;
          const y1 = y0 + 1 >= TH ? TH - 1 : y0 + 1;
          const i00 = y0 * TW + x0, i10 = y0 * TW + x1;
          const i01 = y1 * TW + x0, i11 = y1 * TW + x1;
          const w00 = (1 - ax) * (1 - ay), w10 = ax * (1 - ay), w01 = (1 - ax) * ay, w11 = ax * ay;
          const sample = (a) => a[i00] * w00 + a[i10] * w10 + a[i01] * w01 + a[i11] * w11;

          const gran = sample(granA) * (1 - gMix) + sample(granB) * gMix;
          // Patches wash out toward the limb, where we look through more hot gas
          const patch = (sample(patchA) * (1 - pMix) + sample(patchB) * pMix) * ps * (0.35 + 0.65 * mu);
          const oneMinusMu = 1 - mu;
          const I = B * (0.92 + 0.14 * gran) * (1 - pd * patch);

          data[o] = toByte(I * (cr * (1 - patch) + pr * patch) * (1 - ur * oneMinusMu));
          data[o + 1] = toByte(I * (cg * (1 - patch) + pg * patch) * (1 - ug * oneMinusMu));
          data[o + 2] = toByte(I * (cb * (1 - patch) + pb * patch) * (1 - ub * oneMinusMu));
          data[o + 3] = edge >= 1 ? 255 : (edge * 255) | 0;
        }
      }

      ctx.putImageData(image, 0, 0);
      return canvas;
    }

    // Corona and bloom — call before drawing the disk
    function drawHalo(context, x, y, radius, timeSec, alpha) {
      const f = intensity(timeSec);
      const br = breath(timeSec);
      const [r, g, b] = opts.glow;
      context.save();
      context.globalCompositeOperation = "lighter";

      // Wide bloom tinting the nearby sky
      const bloomR = radius * 7 * (0.96 + 0.04 * f) * (1 + 0.45 * br);
      const k = Math.min(2.5, f);
      const bloom = context.createRadialGradient(x, y, radius * 0.8, x, y, bloomR);
      bloom.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${0.22 * k})`);
      bloom.addColorStop(0.15, `rgba(${r}, ${g}, ${b}, ${0.1 * k})`);
      bloom.addColorStop(0.45, `rgba(${r - 60}, ${g - 50}, ${b}, ${0.03 * k})`);
      bloom.addColorStop(1, "rgba(0, 0, 0, 0)");
      context.globalAlpha = alpha;
      context.fillStyle = bloom;
      context.beginPath();
      context.arc(x, y, bloomR, 0, TWO_PI);
      context.fill();

      // Corona: two slowly counter-rotating copies so the rays shimmer
      const cSize = radius * CORONA_EXTENT * 2 * (0.94 + 0.08 * f) * (1 + 0.22 * br);
      for (const [rot, a] of [[timeSec * 0.02, 0.6], [-timeSec * 0.015 + 1.3, 0.35]]) {
        context.save();
        context.globalAlpha = Math.min(1, alpha * a * f);
        context.translate(x, y);
        context.rotate(rot);
        context.drawImage(corona, -cSize / 2, -cSize / 2, cSize, cSize);
        context.restore();
      }
      context.restore();
    }

    // Light spilling over the limb, as in an overexposed photograph — call after the disk
    function drawGlare(context, x, y, radius, timeSec, alpha) {
      const k = Math.min(2.5, intensity(timeSec));
      const [r, g, b] = opts.glow;
      context.save();
      context.globalCompositeOperation = "lighter";
      context.globalAlpha = alpha;
      // Starts just inside the limb so it softens the edge without washing out the disk
      const glare = context.createRadialGradient(x, y, radius * 0.9, x, y, radius * 1.6);
      glare.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`);
      glare.addColorStop(0.22, `rgba(${r}, ${g}, ${b}, ${0.22 * k})`);
      glare.addColorStop(0.4, `rgba(${r}, ${g}, ${b}, ${0.08 * k})`);
      glare.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      context.fillStyle = glare;
      context.beginPath();
      context.arc(x, y, radius * 1.6, 0, TWO_PI);
      context.fill();
      context.restore();
    }

    return {
      generate,
      renderDisk,
      drawHalo,
      drawGlare,
      breath,
      get ready() {
        return surface !== null;
      },
    };
  }

  window.createStar = createStar;
})();
