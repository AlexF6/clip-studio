import React, { useEffect, useRef } from 'react';
import { ArrowUpRight, Cpu, Layers, ScanFace, Sparkles } from 'lucide-react';
import type { FramingMode, Locale, SpeakerTrack } from '../types';

interface EditorialShowcaseProps {
  locale: Locale;
  track: SpeakerTrack | null;
  activeVideoTitle: string;
  onLaunchPreset: (opts: { videoId: string; mode: FramingMode; style: string; runYunet?: boolean }) => void;
  onScrollToStudio: () => void;
}

export const EditorialShowcase: React.FC<EditorialShowcaseProps> = ({
  locale,
  track,
  activeVideoTitle,
  onLaunchPreset,
  onScrollToStudio,
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const targets = el.querySelectorAll<HTMLElement>('[data-reveal]');
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            io.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.14 },
    );
    targets.forEach((t) => io.observe(t));
    return () => io.disconnect();
  }, []);

  const es = locale === 'es';
  const inferenceLabel = track?.inference_ms ? `${track.inference_ms} ms` : '228 KB ONNX';
  const keyframesCount = track?.keyframes?.length ?? 4;

  return (
    <section id="experience-story" ref={rootRef} className="editorial-experience">
      {/* Kinetic Marquee Divider */}
      <div className="marquee-band" aria-hidden="true">
        <div className="marquee-track mono">
          <span>16:9 → 9:16 AUTONOMOUS FRAMING</span>
          <span>·</span>
          <span>YUNET 640×640 ONNX WEBASSEMBLY</span>
          <span>·</span>
          <span>ACTIVE SPEAKER MOUTH-LANDMARK TRACKING</span>
          <span>·</span>
          <span>WORD-SNAPPED WAVEFORM TIMELINE</span>
          <span>·</span>
          <span>ZERO CLOUD UPLOAD</span>
          <span>·</span>
          <span>16:9 → 9:16 AUTONOMOUS FRAMING</span>
          <span>·</span>
          <span>YUNET 640×640 ONNX WEBASSEMBLY</span>
          <span>·</span>
          <span>ACTIVE SPEAKER MOUTH-LANDMARK TRACKING</span>
        </div>
      </div>

      <div className="ed-container">
        {/* Chapter 01 — Vision Engine */}
        <article className="ed-chapter" data-reveal>
          <div className="ed-chapter-index mono">
            <span>01</span>
            <span className="ed-rule" />
            <span>{es ? 'VISIÓN NEURAL' : 'NEURAL VISION'}</span>
          </div>

          <div className="ed-split">
            <div className="ed-copy">
              <h2 className="ed-display">
                {es ? (
                  <>
                    Una cámara que <span className="serif-italic">escucha</span> quién habla.
                  </>
                ) : (
                  <>
                    A virtual camera that <span className="serif-italic">listens</span> to who speaks.
                  </>
                )}
              </h2>
              <p className="ed-lead">
                {es
                  ? 'En lugar de recortar al centro a ciegas, Clips Studio ejecuta YuNet 640×640 directamente en tu navegador vía WebAssembly, mide la energía labial de cada rostro y genera keyframes de paneo suavizado sin cortar nunca una cara a la mitad.'
                  : 'Instead of blind center-cropping, Clips Studio runs YuNet 640×640 directly inside your browser via WebAssembly, scores mouth-landmark motion on every face, and locks smoothed camera keyframes without ever slicing a speaker in half.'}
              </p>

              <button
                type="button"
                className="c-btn brass"
                onClick={() =>
                  onLaunchPreset({
                    videoId: 'demo-podcast',
                    mode: 'smart_crop',
                    style: 'hormozi',
                    runYunet: true,
                  })
                }
              >
                <ScanFace size={14} />
                <span>{es ? 'Ejecutar tracking en vivo (Podcast 2 Hosts)' : 'Run live tracking (Podcast 2 Hosts)'}</span>
                <ArrowUpRight size={14} />
              </button>
            </div>

            <div className="ed-telemetry-panel">
              <div className="ed-stat-grid">
                <div className="ed-stat-cell">
                  <span className="ed-stat-label mono">{es ? 'MODELO ONNX' : 'ONNX WEIGHTS'}</span>
                  <strong className="ed-stat-val">228 KB</strong>
                  <span className="ed-stat-sub">YuNet 2023mar · 640×640</span>
                </div>
                <div className="ed-stat-cell">
                  <span className="ed-stat-label mono">{es ? 'SESIÓN ACTUAL' : 'LIVE SESSION'}</span>
                  <strong className="ed-stat-val is-live">{inferenceLabel}</strong>
                  <span className="ed-stat-sub">
                    {keyframesCount} keyframes · {activeVideoTitle}
                  </span>
                </div>
                <div className="ed-stat-cell">
                  <span className="ed-stat-label mono">{es ? 'PRIVACIDAD' : 'PRIVACY'}</span>
                  <strong className="ed-stat-val">0 KB</strong>
                  <span className="ed-stat-sub">{es ? 'subidos a servidores' : 'uploaded to any cloud'}</span>
                </div>
                <div className="ed-stat-cell">
                  <span className="ed-stat-label mono">{es ? 'MOTOR DUAL' : 'DUAL ENGINE'}</span>
                  <strong className="ed-stat-val">WASM + GPU</strong>
                  <span className="ed-stat-sub">Browser Demo / FastAPI + FFmpeg</span>
                </div>
              </div>
            </div>
          </div>
        </article>

        {/* Chapter 02 — Interactive Scene Playbook */}
        <article className="ed-chapter" data-reveal>
          <div className="ed-chapter-index mono">
            <span>02</span>
            <span className="ed-rule" />
            <span>{es ? 'DIRECCIÓN MULTI-FORMATO' : 'MULTI-FORMAT DIRECTION'}</span>
          </div>

          <div className="ed-header-row">
            <h2 className="ed-display">
              {es ? (
                <>
                  Tres escenas reales, <span className="serif-italic">ocho</span> encuadres.
                </>
              ) : (
                <>
                  Three real scenes, <span className="serif-italic">eight</span> framing engines.
                </>
              )}
            </h2>
          </div>

          <div className="ed-scene-cards">
            <button
              type="button"
              className="ed-scene-card"
              onClick={() =>
                onLaunchPreset({ videoId: 'demo-podcast', mode: 'smart_crop', style: 'hormozi' })
              }
            >
              <div className="ed-card-top mono">
                <span>SCENE 01</span>
                <ScanFace size={15} />
              </div>
              <h3>Podcast · 2 Hosts</h3>
              <p>
                {es
                  ? 'Seguimiento activo entre dos interlocutores con cambio de plano suavizado y subtítulos estilo Hormozi.'
                  : 'Active-speaker switching between two hosts with smoothed pans and bold Hormozi power-word captions.'}
              </p>
              <span className="ed-card-cta">
                {es ? 'Abrir en el estudio' : 'Load in Studio'} <ArrowUpRight size={13} />
              </span>
            </button>

            <button
              type="button"
              className="ed-scene-card"
              onClick={() =>
                onLaunchPreset({ videoId: 'demo-creator', mode: 'smart_crop', style: 'viral' })
              }
            >
              <div className="ed-card-top mono">
                <span>SCENE 02</span>
                <Sparkles size={15} />
              </div>
              <h3>Creator · Solo Pan</h3>
              <p>
                {es
                  ? 'Seguimiento fluido de creador en movimiento con deadband inteligente que elimina micro-temblores.'
                  : 'Fluid creator pan-tracking with hysteresis deadband that eliminates jitter while following motion.'}
              </p>
              <span className="ed-card-cta">
                {es ? 'Abrir en el estudio' : 'Load in Studio'} <ArrowUpRight size={13} />
              </span>
            </button>

            <button
              type="button"
              className="ed-scene-card"
              onClick={() =>
                onLaunchPreset({ videoId: 'demo-tutorial', mode: 'stack', style: 'minimal' })
              }
            >
              <div className="ed-card-top mono">
                <span>SCENE 03</span>
                <Layers size={15} />
              </div>
              <h3>Tutorial · Cam + Screen</h3>
              <p>
                {es
                  ? 'Composición apilada arrastrable: cámara arriba y pantalla de código abajo con cajas A/B interactivas.'
                  : 'Draggable stacked composition: presenter camera on top and code screen below with live A/B regions.'}
              </p>
              <span className="ed-card-cta">
                {es ? 'Abrir en el estudio' : 'Load in Studio'} <ArrowUpRight size={13} />
              </span>
            </button>
          </div>
        </article>

        {/* Chapter 03 — Local-First Spec + Return to Studio */}
        <article className="ed-chapter ed-closing" data-reveal>
          <div className="ed-closing-inner">
            <span className="mono" style={{ fontSize: 11, color: 'var(--ink-silver)', letterSpacing: '0.14em' }}>
              <Cpu size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} />
              {es ? 'LISTO PARA PRODUCIR' : 'BUILT FOR REAL PRODUCTION'}
            </span>
            <h2 className="ed-display" style={{ textAlign: 'center', maxWidth: 740 }}>
              {es ? (
                <>
                  Prueba el estudio ahora o exporta tu comando <span className="serif-italic">FFmpeg</span> exacto.
                </>
              ) : (
                <>
                  Cut directly in browser or copy your exact <span className="serif-italic">FFmpeg</span> pipeline.
                </>
              )}
            </h2>
            <button type="button" className="c-btn brass" onClick={onScrollToStudio}>
              <span>{es ? 'Volver a la cabina de edición ↑' : 'Return to Cutting Room ↑'}</span>
            </button>
          </div>
        </article>
      </div>
    </section>
  );
};
