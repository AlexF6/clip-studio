/**
 * Clean fallback studio feed rendered only when demo MP4s haven't been dropped into
 * `web/public/demo/` yet, so every feature of the cutting room stays interactive.
 */
export function drawSyntheticScene(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  t: number,
  sceneId: string,
): void {
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#12161e');
  bg.addColorStop(1, '#090b10');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle acoustic studio grid
  ctx.strokeStyle = 'rgba(238,240,244,0.04)';
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }

  // Warm tungsten backlight
  const glow = ctx.createRadialGradient(W * 0.5, H * 0.35, 20, W * 0.5, H * 0.35, W * 0.55);
  glow.addColorStop(0, 'rgba(245,184,46,0.14)');
  glow.addColorStop(1, 'rgba(245,184,46,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  const drawHost = (cx: number, cy: number, speaking: boolean, tint: string, label: string) => {
    const bob = speaking ? Math.sin(t * 9) * 3 : Math.sin(t * 2) * 1;
    // Shoulders
    ctx.fillStyle = tint;
    ctx.beginPath();
    ctx.ellipse(cx, cy + H * 0.25 + bob, W * 0.13, H * 0.22, 0, Math.PI, Math.PI * 2);
    ctx.fill();
    // Head
    ctx.fillStyle = '#d7b59a';
    ctx.beginPath();
    ctx.ellipse(cx, cy + bob, W * 0.052, H * 0.12, 0, 0, Math.PI * 2);
    ctx.fill();
    // Studio mic silhouette
    ctx.fillStyle = '#1f2530';
    ctx.beginPath();
    ctx.roundRect(cx - 12, cy + H * 0.13, 24, 42, 10);
    ctx.fill();
    // Speaking pulse ring
    if (speaking) {
      ctx.strokeStyle = 'rgba(45,212,160,0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy + bob, W * 0.068 + Math.sin(t * 14) * 4, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(238,240,244,0.55)';
    ctx.font = '600 14px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(label, cx, cy + H * 0.28);
    ctx.textAlign = 'left';
  };

  if (sceneId === 'tutorial-pip') {
    // Left: sleek timeline monitor graphic
    ctx.fillStyle = '#141922';
    ctx.strokeStyle = 'rgba(245,184,46,0.28)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(W * 0.04, H * 0.1, W * 0.56, H * 0.78, 12);
    ctx.fill();
    ctx.stroke();

    // Animated waveform bars inside screen
    for (let i = 0; i < 42; i++) {
      const bx = W * 0.08 + i * (W * 0.48 / 42);
      const bh = (0.2 + 0.7 * Math.abs(Math.sin(t * 3 + i * 0.45))) * H * 0.18;
      ctx.fillStyle = i < ((t * 6) % 42) ? '#f5b82e' : 'rgba(238,240,244,0.18)';
      ctx.fillRect(bx, H * 0.5 - bh / 2, 6, bh);
    }
    // Right: presenter
    drawHost(W * 0.79, H * 0.36, true, '#273142', 'PRESENTER');
  } else if (sceneId === 'creator-solo') {
    const sweepX = W * (0.34 + 0.32 * (0.5 - 0.5 * Math.cos(Math.min(1, t / 8) * Math.PI)));
    drawHost(sweepX, H * 0.38, true, '#212733', 'CREATOR');
  } else {
    // Podcast 2P: alternates speaker every 4 seconds
    const speakerRight = Math.floor(t / 4) % 2 === 1;
    drawHost(W * 0.27, H * 0.38, !speakerRight, '#202836', 'HOST A');
    drawHost(W * 0.73, H * 0.38, speakerRight, '#362e29', 'HOST B');
  }
}
