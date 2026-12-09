function drawMountainLayer(ctx, w, horizonY, color, heightScale, amp, freq) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, horizonY);
  for (let x = 0; x <= w; x += 12) {
    const y =
      horizonY -
      Math.abs(Math.sin(x * freq) * amp + Math.cos(x * freq * 2.1) * (amp * 0.45)) * heightScale;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(w, horizonY);
  ctx.closePath();
  ctx.fill();
}

function drawPineTree(ctx, x, y, tw, th) {
  ctx.fillStyle = '#064e3b';
  ctx.beginPath();
  ctx.moveTo(x, y - th);
  ctx.lineTo(x - tw / 2, y);
  ctx.lineTo(x + tw / 2, y);
  ctx.closePath();
  ctx.fill();
}

function drawCyclist(ctx, cx, cy, scale, phase, accentColor) {
  const sway = Math.sin(phase) * (scale * 0.05);
  const leftKneeY = Math.sin(phase) * (scale * 0.14);
  const rightKneeY = Math.sin(phase + Math.PI) * (scale * 0.14);

  ctx.save();
  ctx.translate(cx + sway, cy);

  // Rear wheel shadow
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.ellipse(0, scale * 0.08, scale * 0.28, scale * 0.07, 0, 0, Math.PI * 2);
  ctx.fill();

  // Rear tire
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = Math.max(4, scale * 0.09);
  ctx.beginPath();
  ctx.moveTo(0, scale * 0.05);
  ctx.lineTo(0, -scale * 0.48);
  ctx.stroke();

  // Legs (pedaling animation)
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = Math.max(4, scale * 0.12);
  ctx.lineCap = 'round';
  // Left leg
  ctx.beginPath();
  ctx.moveTo(-scale * 0.16, -scale * 0.52);
  ctx.lineTo(-scale * 0.22, -scale * 0.22 + leftKneeY);
  ctx.stroke();
  // Right leg
  ctx.beginPath();
  ctx.moveTo(scale * 0.16, -scale * 0.52);
  ctx.lineTo(scale * 0.22, -scale * 0.22 + rightKneeY);
  ctx.stroke();

  // Jersey / Torso
  ctx.fillStyle = accentColor;
  ctx.beginPath();
  ctx.moveTo(-scale * 0.24, -scale * 0.52);
  ctx.lineTo(-scale * 0.30, -scale * 0.92);
  ctx.lineTo(scale * 0.30, -scale * 0.92);
  ctx.lineTo(scale * 0.24, -scale * 0.52);
  ctx.closePath();
  ctx.fill();

  // Helmet
  ctx.fillStyle = '#f8fafc';
  ctx.beginPath();
  ctx.arc(0, -scale * 1.08, scale * 0.17, 0, Math.PI * 2);
  ctx.fill();

  // Tail light glow
  ctx.fillStyle = '#ef4444';
  ctx.shadowColor = '#ef4444';
  ctx.shadowBlur = 10;
  ctx.beginPath();
  ctx.arc(0, -scale * 0.46, Math.max(2.5, scale * 0.045), 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

/**
 * 2.5D / Pseudo-3D Alpine Road Visualizer receiving only the engine state snapshot.
 * @param {HTMLCanvasElement} canvas
 */
export function createRoad25DView(canvas) {
  const ctx = canvas.getContext('2d');
  let roadOffset = 0;
  let pedalPhase = 0;
  let lastAnimTime = performance.now();
  let rafId = null;
  let active = true;

  function resize(width, height) {
    canvas.width = width;
    canvas.height = height;
  }

  function setActive(isActive) {
    active = isActive;
  }

  function render(viewState, now = performance.now()) {
    if (!active || !canvas.width || !canvas.height) {
      lastAnimTime = now;
      return;
    }

    const dt = Math.min(0.05, (now - lastAnimTime) / 1000);
    lastAnimTime = now;

    const {
      isRunning,
      speedKmh,
      cadence,
      zone,
      currentStep,
      nextStep,
      stepRemainingSec,
      nextTargetWatts,
      nextZone
    } = viewState;

    const speedFactor = isRunning ? Math.max(0.15, speedKmh / 25) : 0.08;
    roadOffset = (roadOffset + dt * speedFactor * 2.2) % 1;

    const rpm = cadence > 0 ? cadence : isRunning ? 75 : 0;
    pedalPhase += dt * (rpm / 60) * Math.PI * 2;

    const w = canvas.width;
    const h = canvas.height;
    const horizonY = h * 0.44;

    // 1. Dynamic Sky Gradient
    const skyGrad = ctx.createLinearGradient(0, 0, 0, horizonY);
    skyGrad.addColorStop(0, zone.skyTop);
    skyGrad.addColorStop(1, zone.skyBot);
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, w, horizonY);

    // Subtle glowing sun/horizon aura
    const sunGrad = ctx.createRadialGradient(w * 0.5, horizonY, 5, w * 0.5, horizonY, w * 0.45);
    sunGrad.addColorStop(0, zone.color + '55');
    sunGrad.addColorStop(1, 'transparent');
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, w, horizonY);

    // 2. Parallax Alpine Mountains
    drawMountainLayer(ctx, w, horizonY, '#0f172a', 0.65, 55, 0.004);
    drawMountainLayer(ctx, w, horizonY, '#1e293b', 0.85, 32, 0.007);

    // 3. Ground (Alpine Meadow / Dark Terrain)
    const groundGrad = ctx.createLinearGradient(0, horizonY, 0, h);
    groundGrad.addColorStop(0, '#0f172a');
    groundGrad.addColorStop(1, '#064e3b');
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, horizonY, w, h - horizonY);

    // 4. Perspective Road & Stripes
    const roadTopW = w * 0.05;
    const roadBotW = w * 0.78;

    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.moveTo(w / 2 - roadTopW / 2, horizonY);
    ctx.lineTo(w / 2 + roadTopW / 2, horizonY);
    ctx.lineTo(w / 2 + roadBotW / 2, h);
    ctx.lineTo(w / 2 - roadBotW / 2, h);
    ctx.closePath();
    ctx.fill();

    // Road Segments (Curbs, Dashed Centerline, Roadside Trees/Posts)
    const numSegs = 14;
    for (let i = numSegs; i >= 0; i--) {
      const z1 = (i + roadOffset) / numSegs;
      const z2 = (i + 1 + roadOffset) / numSegs;
      if (z1 <= 0.01) continue;

      const p1 = Math.pow(z1, 2.2);
      const p2 = Math.pow(Math.min(1, z2), 2.2);

      const y1 = horizonY + p1 * (h - horizonY);
      const y2 = horizonY + p2 * (h - horizonY);

      const rw1 = roadTopW + p1 * (roadBotW - roadTopW);
      const rw2 = roadTopW + p2 * (roadBotW - roadTopW);

      // Alternating road edge curbs
      const isAlt = i % 2 === 0;
      ctx.fillStyle = isAlt ? zone.color : '#334155';
      const curbW1 = Math.max(2, rw1 * 0.04);
      const curbW2 = Math.max(2, rw2 * 0.04);

      // Left curb
      ctx.beginPath();
      ctx.moveTo(w / 2 - rw1 / 2 - curbW1, y1);
      ctx.lineTo(w / 2 - rw1 / 2, y1);
      ctx.lineTo(w / 2 - rw2 / 2, y2);
      ctx.lineTo(w / 2 - rw2 / 2 - curbW2, y2);
      ctx.fill();

      // Right curb
      ctx.beginPath();
      ctx.moveTo(w / 2 + rw1 / 2, y1);
      ctx.lineTo(w / 2 + rw1 / 2 + curbW1, y1);
      ctx.lineTo(w / 2 + rw2 / 2 + curbW2, y2);
      ctx.lineTo(w / 2 + rw2 / 2, y2);
      ctx.fill();

      // Center dashed line
      if (isAlt) {
        ctx.fillStyle = 'rgba(248, 250, 252, 0.75)';
        const lw1 = Math.max(1, rw1 * 0.015);
        const lw2 = Math.max(1.5, rw2 * 0.015);
        ctx.beginPath();
        ctx.moveTo(w / 2 - lw1, y1);
        ctx.lineTo(w / 2 + lw1, y1);
        ctx.lineTo(w / 2 + lw2, y2);
        ctx.lineTo(w / 2 - lw2, y2);
        ctx.fill();
      }

      // Roadside pine trees
      if (i % 2 === 0 && p1 > 0.04) {
        const treeH = p1 * h * 0.42;
        const treeW = treeH * 0.42;
        drawPineTree(ctx, w / 2 - rw1 * 0.68, y1, treeW, treeH);
        drawPineTree(ctx, w / 2 + rw1 * 0.68, y1, treeW, treeH);
      }
    }

    // 5. Approaching Interval Gate (10 seconds before next interval!)
    if (isRunning && currentStep && nextStep && stepRemainingSec <= 10 && stepRemainingSec > 0) {
      const progress = 1 - stepRemainingSec / 10; // 0 at horizon -> 1 at rider
      const p = Math.pow(progress, 2.0);
      const gy = horizonY + p * (h - horizonY) * 0.92;
      const gw = (roadTopW + p * (roadBotW - roadTopW)) * 1.15;
      const gh = Math.max(14, p * h * 0.48);

      ctx.save();
      ctx.strokeStyle = nextZone.color;
      ctx.lineWidth = Math.max(2, p * 8);
      ctx.shadowColor = nextZone.color;
      ctx.shadowBlur = 16;

      // Gate posts & top arch
      ctx.beginPath();
      ctx.moveTo(w / 2 - gw / 2, gy);
      ctx.lineTo(w / 2 - gw / 2, gy - gh);
      ctx.lineTo(w / 2 + gw / 2, gy - gh);
      ctx.lineTo(w / 2 + gw / 2, gy);
      ctx.stroke();

      // Banner plate
      const bh = Math.max(12, gh * 0.28);
      ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
      ctx.fillRect(w / 2 - gw / 2, gy - gh, gw, bh);
      ctx.strokeRect(w / 2 - gw / 2, gy - gh, gw, bh);

      // Banner text
      if (p > 0.08) {
        ctx.shadowBlur = 0;
        ctx.fillStyle = '#ffffff';
        ctx.font = `900 ${Math.max(9, Math.round(bh * 0.62))}px Inter, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`DALŠÍ: ${nextTargetWatts} W`, w / 2, gy - gh + bh / 2);
      }
      ctx.restore();
    }

    // 6. Rear-View Cyclist Silhouette with Animated Pedaling
    drawCyclist(ctx, w / 2, h * 0.91, Math.min(w, h) * 0.22, pedalPhase, zone.color);
  }

  function start(getStateFn) {
    if (rafId !== null) return;
    const frame = (now) => {
      rafId = requestAnimationFrame(frame);
      render(getStateFn(), now);
    };
    rafId = requestAnimationFrame(frame);
  }

  function stop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  }

  return {
    resize,
    setActive,
    render,
    start,
    stop
  };
}
