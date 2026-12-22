// Cytapeuta on the GPU (WebGL2).
//
// The whole star (photosphere, corona, bloom and glare) is drawn by one
// fragment shader on a small canvas that sits over the star. The surface is
// evaluated per pixel every frame with the same noise as the 2D renderer
// (star.js, same integer hash), so it looks the same but sharper and with no
// CPU work. star.js remains the fallback when WebGL2 is unavailable.
//
// Usage: const star = createStarGL(canvas); star.layout(x, y, radius, dpr); star.render(timeSec);

(function () {
  const TWO_PI = Math.PI * 2;
  const EXTENT = 10; // canvas half-size, in stellar radii (covers the bloom)
  const CORONA_EXTENT = 3.2; // corona size, in stellar radii
  const RAY_A = 720; // ray table: angles
  const RAY_R = 24; // ray table: radii

  // ---------- CPU-side noise (flicker timing and the corona ray table) ----------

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
    return (y0 + (y1 - y0) * w) * 2 - 1;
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

  function smoothstep(a, b, x) {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  }

  // ---------- shaders ----------

  const VERTEX = `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

  const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;

uniform vec2 uCenter;      // canvas centre, device px
uniform float uR;          // stellar radius, device px
uniform vec3 uM0, uM1, uM2; // view -> body rotation (rows)
uniform float uB;          // disk brightness (incl. flicker and breath)
uniform float uK;          // halo intensity, min(2.5, flicker * breath)
uniform float uBloomR;     // bloom radius, stellar radii
uniform float uCoronaScale;
uniform float uCoronaA1, uCoronaA2; // the two corona copies' opacity
uniform float uRot1, uRot2;         // and rotation
uniform float uGMix, uPMix; // granulation / patch cross-fades
uniform int uSeed;
uniform vec3 uColor, uPatchColor, uLimb, uGlow, uGlowFar;
uniform float uPatchStrength, uPatchDarken;
uniform sampler2D uRays;   // corona ray noise: x = angle, y = radius

out vec4 outColor;

// Same integer hash as star.js (Math.imul == wrapping uint multiply).
// Negative ints are mapped to their two's-complement bits via a positive offset,
// since int -> uint of a negative value is not guaranteed in GLSL ES 3.00.
float hash3(ivec3 p, int seed) {
  uvec3 q = uvec3(p + 65536) - 65536u;
  uint h = uint(seed) ^ (q.x * 374761393u) ^ (q.y * 668265263u) ^ (q.z * 1440670441u);
  h = (h ^ (h >> 13u)) * 1274126177u;
  h ^= h >> 16u;
  return float(h) / 4294967296.0;
}

float valueNoise(vec3 p, int seed) {
  vec3 i = floor(p);
  vec3 f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  ivec3 c = ivec3(i);
  float c000 = hash3(c, seed), c100 = hash3(c + ivec3(1, 0, 0), seed);
  float c010 = hash3(c + ivec3(0, 1, 0), seed), c110 = hash3(c + ivec3(1, 1, 0), seed);
  float c001 = hash3(c + ivec3(0, 0, 1), seed), c101 = hash3(c + ivec3(1, 0, 1), seed);
  float c011 = hash3(c + ivec3(0, 1, 1), seed), c111 = hash3(c + ivec3(1, 1, 1), seed);
  float x00 = mix(c000, c100, u.x), x10 = mix(c010, c110, u.x);
  float x01 = mix(c001, c101, u.x), x11 = mix(c011, c111, u.x);
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z) * 2.0 - 1.0;
}

float fbm(vec3 p, int octaves, float gain, int seed) {
  float amp = 1.0, freq = 1.0, sum = 0.0, norm = 0.0;
  for (int i = 0; i < 6; i++) {
    if (i >= octaves) break;
    sum += amp * valueNoise(p * freq, seed + i * 1013);
    norm += amp;
    amp *= gain;
    freq *= 2.03;
  }
  return sum / norm;
}

float granule(vec3 p, int seed) {
  ivec3 b = ivec3(floor(p));
  float d1 = 9.0, d2 = 9.0;
  for (int dz = -1; dz <= 1; dz++)
  for (int dy = -1; dy <= 1; dy++)
  for (int dx = -1; dx <= 1; dx++) {
    ivec3 c = b + ivec3(dx, dy, dz);
    vec3 f = vec3(c) + vec3(hash3(c, seed), hash3(c, seed + 1), hash3(c, seed + 2)) - p;
    float d = dot(f, f);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
  }
  float lane = smoothstep(0.0, 0.35, sqrt(d2) - sqrt(d1));
  return lane * (1.1 - 0.5 * sqrt(d1));
}

float patchField(vec3 p, int seed) {
  float warp = 0.35 * fbm(p * 3.0, 3, 0.5, seed + 3);
  float n = fbm(p * 2.2 + vec3(warp, -warp, warp), 6, 0.58, seed);
  float detail = 0.55 + 0.45 * (0.5 + 0.5 * fbm(p * 14.0, 3, 0.55, seed + 7));
  return smoothstep(0.02, 0.32, n) * detail;
}

vec3 toSRGB(vec3 v) {
  vec3 m = 1.0 - exp(-min(v, vec3(4.0)));
  return mix(m * 12.92, 1.055 * pow(m, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, m));
}

// Premultiplied colour of a canvas-style radial gradient with up to 4 stops
float ramp(float t, float t1, float a0, float a1, float t2, float a2) {
  if (t <= t1) return mix(a0, a1, clamp(t / t1, 0.0, 1.0));
  if (t <= t2) return mix(a1, a2, (t - t1) / (t2 - t1));
  return mix(a2, 0.0, clamp((t - t2) / (1.0 - t2), 0.0, 1.0));
}

float coronaCopy(float rr, float angle, float rot) {
  float r = max(1.0, rr / uCoronaScale);
  float a = fract((angle - rot) / 6.28318530718);
  float fr = clamp((r - 1.0) / (${CORONA_EXTENT.toFixed(1)} - 1.0), 0.0, 1.0);
  float rays = texture(uRays, vec2(a, (fr * float(${RAY_R} - 1) + 0.5) / float(${RAY_R}))).r * 2.0 - 1.0;
  float rayI = max(0.0, 0.35 + 1.1 * rays);
  float halo = exp(-(r - 1.0) / 0.18) * 0.5;
  float streak = exp(-(r - 1.0) / 0.45) * rayI * 0.45;
  float wide = pow(r, -3.0) * 0.25;
  float edgeFade = 1.0 - smoothstep(${CORONA_EXTENT.toFixed(1)} * 0.7, ${CORONA_EXTENT.toFixed(1)}, r);
  return 1.0 - exp(-(halo + streak + wide) * edgeFade * 1.1);
}

void main() {
  vec2 d = (gl_FragCoord.xy - uCenter) / uR;
  float r2 = dot(d, d);
  float rr = sqrt(r2);
  float angle = atan(d.y, d.x);

  // --- light around the star (additive, sRGB like the canvas version) ---
  float bt = max(0.0, rr - 0.8) / (uBloomR - 0.8);
  vec3 bloom = uGlow * ramp(bt, 0.15, 0.22 * uK, 0.1 * uK, 0.45, 0.0)
             + uGlowFar * ramp(bt, 0.15, 0.0, 0.0, 0.45, 0.03 * uK);
  bloom *= 1.0 - smoothstep(${(EXTENT * 0.8).toFixed(1)}, ${EXTENT.toFixed(1)}, rr);
  float corona = coronaCopy(rr, angle, uRot1) * uCoronaA1 + coronaCopy(rr, angle, uRot2) * uCoronaA2;
  vec3 halo = bloom + uGlow * corona;

  float gt = max(0.0, rr - 0.9) / 0.7;
  vec3 glare = uGlow * ramp(gt, 0.22, 0.0, 0.22 * uK, 0.4, 0.08 * uK) * step(0.0, 1.6 - rr);

  // --- photosphere ---
  float cover = clamp((1.0 - rr) * uR + 0.5, 0.0, 1.0);
  vec3 disk = vec3(0.0);
  if (cover > 0.0) {
    float mu = sqrt(max(0.0, 1.0 - r2));
    vec3 v = vec3(d, mu);
    vec3 p = vec3(dot(uM0, v), dot(uM1, v), dot(uM2, v));
    const float F = 26.0;
    float gran = mix(granule(p * F, uSeed + 101), granule(p * F + vec3(0.5, 0.31, 0.77), uSeed + 202), uGMix);
    float patchV = mix(patchField(p, uSeed + 301), patchField(p, uSeed + 401), uPMix)
                 * uPatchStrength * (0.35 + 0.65 * mu);
    float I = uB * (0.92 + 0.14 * gran) * (1.0 - uPatchDarken * patchV);
    disk = toSRGB(I * mix(uColor, uPatchColor, patchV) * (1.0 - uLimb * (1.0 - mu)));
  }

  // Disk over halo, glare on top. The glow is blended like 'screen' over the page:
  // alpha = its brightness, so it only lightens what is underneath.
  vec3 rgb = min(vec3(1.0), cover * disk + (1.0 - cover) * halo + glare);
  float alpha = max(cover, max(rgb.r, max(rgb.g, rgb.b)));
  outColor = vec4(rgb, alpha);
}`;

  // ---------- renderer ----------

  function createStarGL(canvas, options) {
    const opts = Object.assign(
      {
        seed: 612,
        color: [0.96, 0.98, 1.0],
        patchColor: [0.2, 0.28, 0.72],
        patchStrength: 0.9,
        patchDarken: 0.65,
        limb: [0.22, 0.2, 0.16],
        brightness: 2.8,
        glow: [205, 220, 255],
        tilt: 0.25,
        spin: 0.012,
        boil: 0.3,
        drift: 0.05,
        maxScale: 2, // cap device pixel ratio: the glow is soft, the disk stays sharp enough
      },
      options
    );

    const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, antialias: false, alpha: true });
    if (!gl) return null;

    let program = null;
    let uniforms = {};
    let layoutInfo = null;
    let lost = false;

    // Corona ray noise on an (angle x radius) table, as in star.js
    function rayTable() {
      const data = new Uint8Array(RAY_A * RAY_R);
      for (let ri = 0; ri < RAY_R; ri++) {
        const rr = 1 + (ri / (RAY_R - 1)) * (CORONA_EXTENT - 1);
        for (let ai = 0; ai < RAY_A; ai++) {
          const a = (ai / RAY_A) * TWO_PI;
          const v = fbm(Math.cos(a) * 9, Math.sin(a) * 9, rr * 0.6, 4, 0.55, opts.seed + 71);
          data[ri * RAY_A + ai] = Math.round((Math.max(-1, Math.min(1, v)) * 0.5 + 0.5) * 255);
        }
      }
      return data;
    }
    const rays = rayTable();

    function compile(type, src) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(s));
      }
      return s;
    }

    function setup() {
      program = gl.createProgram();
      gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
      gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAGMENT));
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
      gl.useProgram(program);

      // Full-canvas triangle
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(program, "aPos");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, RAY_A, RAY_R, 0, gl.RED, gl.UNSIGNED_BYTE, rays);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

      uniforms = {};
      const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < n; i++) {
        const name = gl.getActiveUniform(program, i).name;
        uniforms[name] = gl.getUniformLocation(program, name);
      }

      gl.uniform1i(uniforms.uRays, 0);
      gl.uniform1i(uniforms.uSeed, opts.seed);
      gl.uniform3fv(uniforms.uColor, opts.color);
      gl.uniform3fv(uniforms.uPatchColor, opts.patchColor);
      gl.uniform3fv(uniforms.uLimb, opts.limb);
      gl.uniform3fv(uniforms.uGlow, opts.glow.map((v) => v / 255));
      gl.uniform3fv(uniforms.uGlowFar, [opts.glow[0] - 60, opts.glow[1] - 50, opts.glow[2]].map((v) => v / 255));
      gl.uniform1f(uniforms.uPatchStrength, opts.patchStrength);
      gl.uniform1f(uniforms.uPatchDarken, opts.patchDarken);
      gl.disable(gl.BLEND);
      gl.clearColor(0, 0, 0, 0);
    }

    try {
      setup();
    } catch (e) {
      console.warn("WebGL star unavailable:", e);
      return null;
    }

    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      lost = true;
    });
    canvas.addEventListener("webglcontextrestored", () => {
      setup();
      lost = false;
      if (layoutInfo) layout(...layoutInfo);
    });

    // ----- light timing (same as star.js) -----
    const noise1 = (t, seed) => valueNoise(t, 0.5, 0.5, seed);
    function flicker(t) {
      return (
        1 +
        0.18 * noise1(t * 0.6, opts.seed + 1) +
        0.12 * noise1(t * 2.3, opts.seed + 2) +
        0.07 * noise1(t * 7.1, opts.seed + 3)
      );
    }
    let breathStart = -Infinity;
    let breathDur = 6;
    let nextBreath = 6 + Math.random() * 4;
    function breath(t) {
      if (t >= nextBreath) {
        breathStart = nextBreath;
        breathDur = 5 + Math.random() * 3;
        nextBreath = breathStart + breathDur + 20 + Math.random() * 25;
      }
      const p = (t - breathStart) / breathDur;
      if (p <= 0 || p >= 1) return 0;
      const rise = 0.3;
      return p < rise ? smoothstep(0, 1, p / rise) : 1 - smoothstep(0, 1, (p - rise) / (1 - rise));
    }

    // Place the canvas over the star (CSS px) and size its backing store
    function layout(x, y, radius, dpr) {
      layoutInfo = [x, y, radius, dpr];
      const scale = Math.min(dpr, opts.maxScale);
      const half = radius * EXTENT;
      canvas.style.left = x - half + "px";
      canvas.style.top = y - half + "px";
      canvas.style.width = half * 2 + "px";
      canvas.style.height = half * 2 + "px";
      const px = Math.ceil(half * 2 * scale);
      if (canvas.width !== px) {
        canvas.width = px;
        canvas.height = px;
      }
      if (!lost) {
        gl.viewport(0, 0, px, px);
        gl.uniform2f(uniforms.uCenter, px / 2, px / 2);
        gl.uniform1f(uniforms.uR, radius * scale);
      }
    }

    function render(t) {
      if (lost || !layoutInfo) return;
      const f = flicker(t);
      const br = breath(t);
      const intensity = f * (1 + 0.7 * br);

      const th = t * opts.spin;
      const ct = Math.cos(opts.tilt), st = Math.sin(opts.tilt);
      const cs = Math.cos(th), ss = Math.sin(th);
      gl.uniform3f(uniforms.uM0, cs * ct, cs * st, -ss);
      gl.uniform3f(uniforms.uM1, -st, ct, 0);
      gl.uniform3f(uniforms.uM2, ss * ct, ss * st, cs);

      gl.uniform1f(uniforms.uB, opts.brightness * (1 + 0.5 * (f - 1)) * (1 + 0.3 * br));
      gl.uniform1f(uniforms.uK, Math.min(2.5, intensity));
      gl.uniform1f(uniforms.uBloomR, 7 * (0.96 + 0.04 * intensity) * (1 + 0.45 * br));
      gl.uniform1f(uniforms.uCoronaScale, (0.94 + 0.08 * intensity) * (1 + 0.22 * br));
      gl.uniform1f(uniforms.uCoronaA1, Math.min(1, 0.6 * intensity));
      gl.uniform1f(uniforms.uCoronaA2, Math.min(1, 0.35 * intensity));
      gl.uniform1f(uniforms.uRot1, -t * 0.02);
      gl.uniform1f(uniforms.uRot2, t * 0.015 - 1.3);
      gl.uniform1f(uniforms.uGMix, 0.5 + 0.5 * Math.sin(t * opts.boil));
      gl.uniform1f(uniforms.uPMix, 0.5 + 0.5 * Math.sin(t * opts.drift));

      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    return { layout, render };
  }

  window.createStarGL = createStarGL;
})();
