// The source code was taken from: https://codepen.io/hakimel/pen/bzrZGo
// I made a couple of changes to the structure of the JavaScript script
// And added small changes to the styles of the stars

document.addEventListener("DOMContentLoaded", function () {
  // Approximate blackbody colours by spectral class, weighted by how common
  // they look to the naked eye (mostly white / pale yellow, few blue or orange)
  const STAR_COLORS = [
    ["#9bb0ff", 0.04], // O/B
    ["#cad7ff", 0.14], // A
    ["#f8f7ff", 0.3], // F
    ["#fff4ea", 0.26], // G
    ["#ffd2a1", 0.17], // K
    ["#ffbd6f", 0.09], // M
  ];
  const STAR_MIN_SIZE = 0.35;
  const STAR_MAX_SIZE = 1.9;
  const STAR_FRAME_MS = 50;
  // Everything in the scene moves slowly: 30 fps looks the same as 120 fps
  // and keeps the browser from recompositing the whole screen every vsync
  const FRAME_MS = 1000 / 30;
  const STAR_MIN_SCALE = 0.3;
  const OVERFLOW_THRESHOLD = 50;
  const STAR_COUNT = Math.max(60, (window.innerWidth * window.innerHeight) / 2600);

  const canvas = document.querySelector("canvas");
  if (!canvas) {
    console.error("Canvas element not found");
    return;
  }
  const context = canvas.getContext("2d");

  // Static backdrop (Milky Way + nebulae) on its own layer behind the animated canvas,
  // drawn once per viewport size instead of every frame
  const skyCanvas = document.createElement("canvas");
  skyCanvas.setAttribute("aria-hidden", "true");
  skyCanvas.style.width = "100%";
  skyCanvas.style.height = "100%";
  canvas.before(skyCanvas);
  const skyContext = skyCanvas.getContext("2d");

  let scale = window.devicePixelRatio || 1;
  let width;
  let height;
  let stars = [];
  let cytapeuta = { x: 0, y: 0, radius: 0 };
  let velocity = { x: 0, y: 0, tx: 0, ty: 0, z: 0.0005 };
  const starRenderer = window.createStar();
  let starImage = null;
  let starRenderedAt = 0;
  const nebula = window.createNebula();
  let nebulaTimer = null;
  let lastFrameAt = -Infinity;

  function pickStarColor() {
    let r = Math.random();
    for (const [color, weight] of STAR_COLORS) {
      if ((r -= weight) <= 0) return color;
    }
    return STAR_COLORS[3][0];
  }

  function init() {
    generate();
    resize();
    // The backdrop is cheap (~60 ms): build it before the first frame so it shows immediately
    buildNebula();
    requestAnimationFrame(step);

    // The star surface is heavier: build it after the first frame so the page paints right away
    setTimeout(() => starRenderer.generate(), 50);

    window.addEventListener("resize", resize);
  }

  function generate() {
    stars = [];
    for (let i = 0; i < STAR_COUNT; i++) {
      // Brightness follows a steep power law: most stars are faint points
      const brightness = Math.pow(Math.random(), 3.5);
      stars.push({
        x: 0,
        y: 0,
        z: STAR_MIN_SCALE + Math.random() * (1 - STAR_MIN_SCALE),
        size: STAR_MIN_SIZE + brightness * (STAR_MAX_SIZE - STAR_MIN_SIZE),
        color: pickStarColor(),
        alpha: 0.35 + brightness * 0.65,
        glow: brightness > 0.55,
        twinkle: 0.1 + Math.random() * 0.3,
        twinkleSpeed: 0.001 + Math.random() * 0.004,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  function placeStar(star) {
    star.x = Math.random() * width;
    star.y = Math.random() * height;
  }

  function recycleStar(star) {
    let direction = "z";

    let vx = Math.abs(velocity.x),
      vy = Math.abs(velocity.y);

    if (vx > 1 || vy > 1) {
      let axis;

      if (vx > vy) {
        axis = Math.random() < vx / (vx + vy) ? "h" : "v";
      } else {
        axis = Math.random() < vy / (vx + vy) ? "v" : "h";
      }

      if (axis === "h") {
        direction = velocity.x > 0 ? "l" : "r";
      } else {
        direction = velocity.y > 0 ? "t" : "b";
      }
    }

    star.z = STAR_MIN_SCALE + Math.random() * (1 - STAR_MIN_SCALE);

    if (direction === "z") {
      star.z = 0.1;
      star.x = Math.random() * width;
      star.y = Math.random() * height;
    } else if (direction === "l") {
      star.x = -OVERFLOW_THRESHOLD;
      star.y = height * Math.random();
    } else if (direction === "r") {
      star.x = width + OVERFLOW_THRESHOLD;
      star.y = height * Math.random();
    } else if (direction === "t") {
      star.x = width * Math.random();
      star.y = -OVERFLOW_THRESHOLD;
    } else if (direction === "b") {
      star.x = width * Math.random();
      star.y = height + OVERFLOW_THRESHOLD;
    }
  }

  function resize() {
    scale = window.devicePixelRatio || 1;

    width = window.innerWidth;
    height = window.innerHeight;

    canvas.width = width * scale;
    canvas.height = height * scale;
    canvas.style.width = width + "px";
    canvas.style.height = height + "px";

    context.setTransform(scale, 0, 0, scale, 0, 0);

    cytapeuta.x = width * 0.18;
    cytapeuta.y = height * 0.8;
    cytapeuta.radius = Math.max(34, Math.min(width, height) * 0.065);

    stars.forEach(placeStar);

    // Rebuild the backdrop for the new size once resizing settles
    // (meanwhile the old one is stretched to fit by CSS)
    clearTimeout(nebulaTimer);
    nebulaTimer = setTimeout(buildNebula, 250);
  }

  function buildNebula() {
    const image = nebula.build(width, height, scale);
    skyCanvas.width = image.width;
    skyCanvas.height = image.height;
    skyContext.drawImage(image, 0, 0);
  }

  function step(now) {
    requestAnimationFrame(step);

    // Skip vsyncs until a frame is due: untouched frames cost nothing to composite
    const elapsed = now - lastFrameAt;
    if (elapsed < FRAME_MS - 2) return;
    lastFrameAt = now;

    context.clearRect(0, 0, width, height);
    // Motion was tuned per 60 Hz frame: scale it by the real elapsed time
    update(Math.min(4, elapsed / (1000 / 60)));
    render(now);
  }

  function update(k) {
    velocity.tx *= 0.96;
    velocity.ty *= 0.96;

    velocity.x += (velocity.tx - velocity.x) * 0.8;
    velocity.y += (velocity.ty - velocity.y) * 0.8;

    stars.forEach((star) => {
      star.x += velocity.x * star.z * k;
      star.y += velocity.y * star.z * k;

      star.x += (star.x - width / 2) * velocity.z * star.z * k;
      star.y += (star.y - height / 2) * velocity.z * star.z * k;
      star.z += velocity.z * k;

      if (
        star.x < -OVERFLOW_THRESHOLD ||
        star.x > width + OVERFLOW_THRESHOLD ||
        star.y < -OVERFLOW_THRESHOLD ||
        star.y > height + OVERFLOW_THRESHOLD
      ) {
        recycleStar(star);
      }
    });
  }

  function drawStar(now) {
    if (!starRenderer.ready) return;

    const t = now / 1000;
    const fade = Math.min(1, (now - starRenderer.readyAt) / 1500);
    const radiusPx = cytapeuta.radius * scale;

    if (!starImage || now - starRenderedAt > STAR_FRAME_MS || starImage.width !== Math.ceil(radiusPx * 2) + 2) {
      starImage = starRenderer.renderDisk(radiusPx, t);
      starRenderedAt = now;
    }

    starRenderer.drawHalo(context, cytapeuta.x, cytapeuta.y, cytapeuta.radius, t, fade);

    const size = starImage.width / scale;
    context.save();
    context.globalAlpha = fade;
    context.drawImage(starImage, cytapeuta.x - size / 2, cytapeuta.y - size / 2, size, size);
    context.restore();

    starRenderer.drawGlare(context, cytapeuta.x, cytapeuta.y, cytapeuta.radius, t, fade);
  }

  function renderStar(star, now) {
    const twinkle = 1 - star.twinkle * (0.5 + 0.5 * Math.sin(now * star.twinkleSpeed + star.phase));
    const radius = star.size * (0.6 + 0.4 * star.z);
    const alpha = star.alpha * twinkle;

    if (star.glow) {
      const glowRadius = radius * 5;
      const glow = context.createRadialGradient(star.x, star.y, 0, star.x, star.y, glowRadius);
      glow.addColorStop(0, star.color);
      glow.addColorStop(1, "rgba(0, 0, 0, 0)");
      context.globalAlpha = alpha * 0.22;
      context.fillStyle = glow;
      context.beginPath();
      context.arc(star.x, star.y, glowRadius, 0, Math.PI * 2);
      context.fill();
    }

    context.globalAlpha = alpha;
    context.fillStyle = star.color;
    context.beginPath();
    context.arc(star.x, star.y, radius, 0, Math.PI * 2);
    context.fill();
  }

  function render(now) {
    context.globalAlpha = 1;
    stars.forEach((star) => renderStar(star, now));
    context.globalAlpha = 1;
    drawStar(now);
  }

  init();
});
