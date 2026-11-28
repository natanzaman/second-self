import { useEffect, useRef } from "react";

// The line across the capture screen. At rest it is a still baseline with the
// pen waiting at its end. While you talk, the pen writes your voice across the
// page: one continuous ink line, the way a journal page fills.

interface Props {
  /** Returns the current loudness, 0..1. Absent when nothing is being recorded. */
  level?: () => number;
}

export function InkTrace({ level }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const styles = getComputedStyle(document.documentElement);
    const ink = styles.getPropertyValue("--ink").trim();
    const line = styles.getPropertyValue("--line").trim();
    const record = styles.getPropertyValue("--record").trim();
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const STEP = 3; // CSS pixels between samples
    let samples: number[] = [];
    let frame = 0;
    let raf = 0;
    let smooth = 0;

    const draw = () => {
      const ratio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (canvas.width !== Math.round(width * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);

      const mid = height / 2;
      const penX = width - 28;
      const capacity = Math.ceil(penX / STEP) + 1;

      if (level) {
        frame += 1;
        smooth += (level() - smooth) * 0.35;
        // Alternate above and below the baseline so loudness reads as handwriting-like strokes.
        if (frame % 2 === 0 || still) {
          const sign = samples.length % 2 === 0 ? 1 : -1;
          samples.push(sign * smooth * (0.55 + Math.random() * 0.45));
          if (samples.length > capacity) samples = samples.slice(-capacity);
        }
      }

      // Baseline: where ink has not reached yet.
      context.lineWidth = 1.5;
      context.strokeStyle = line;
      context.beginPath();
      context.moveTo(0, mid);
      context.lineTo(width, mid);
      context.stroke();

      if (samples.length > 1) {
        context.lineWidth = 2;
        context.lineJoin = "round";
        context.lineCap = "round";
        context.strokeStyle = ink;
        context.beginPath();
        const start = penX - (samples.length - 1) * STEP;
        samples.forEach((sample, index) => {
          const x = start + index * STEP;
          const y = mid - sample * (height * 0.42);
          if (index === 0) context.moveTo(x, y);
          else context.lineTo(x, y);
        });
        context.stroke();
      }

      // The pen.
      context.fillStyle = level ? record : ink;
      context.beginPath();
      context.arc(penX, mid - (samples.at(-1) ?? 0) * (height * 0.42), level ? 5 : 4, 0, Math.PI * 2);
      context.fill();

      if (level) raf = requestAnimationFrame(draw);
    };

    draw();
    const onResize = () => !level && draw();
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
    };
  }, [level]);

  return <canvas ref={canvasRef} className="trace" aria-hidden="true" />;
}
