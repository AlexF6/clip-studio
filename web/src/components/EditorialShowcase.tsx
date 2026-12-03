import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Cpu, Layers, Play, ScanFace, Sparkles } from 'lucide-react';
import type { FramingMode, Locale, SpeakerTrack } from '../types';

interface EditorialShowcaseProps {
  locale: Locale;
  track: SpeakerTrack | null;
  activeVideoTitle: string;
  onLaunchPreset: (opts: { videoId: string; mode: FramingMode; style: string; runYunet?: boolean }) => void;
  onScrollToStudio: () => void;
}

const MARQUEE_ITEMS = [
  '16:9 → 9:16 AUTONOMOUS FRAMING',
  'YUNET 640×640 ONNX WEBASSEMBLY',
  'ACTIVE SPEAKER MOUTH-LANDMARK TRACKING',
  'WORD-SNAPPED WAVEFORM TIMELINE',
  'ZERO CLOUD UPLOAD',
  'REAL-TIME .ASS KARAOKE SUBTITLES',
];

interface ScenePreviewCardProps {
  index: string;
  title: string;
  badge: string;
  description: string;
  ctaLabel: string;
  videoUrl: string;
  overlayKind: 'podcast' | 'creator' | 'tutorial';
  icon: React.ReactNode;
  onClick: () => void;
}

const ScenePreviewCard: React.FC<ScenePreviewCardProps> = ({
  index,
  title,
  badge,
  description,
  ctaLabel,
  videoUrl,
  overlayKind,
  icon,
  onClick,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const [hovered, setHovered] = useState(false);

  const handleEnter = () => {
    setHovered(true);
    const v = videoRef.current;
    if (v) {
      v.play().catch(() => {});
    }
  };

  const handleLeave = () => {
    setHovered(false);
    const v = videoRef.current;
    if (v) {
      v.pause();
    }
    const card = cardRef.current;
    if (card) {
      card.style.setProperty('--mx', '50%');
      card.style.setProperty('--my', '0%');
    }
  };

  const handleMove = (e: React.MouseEvent<HTMLButtonElement>) => {
    const card = cardRef.current;
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', `${((e.clientX - r.left) / Math.max(1, r.width)) * 100}%`);
    card.style.setProperty('--my', `${((e.clientY - r.top) / Math.max(1, r.height)) * 100}%`);
  };

  return (
    <button
      ref={cardRef}
      type="button"
      className={`ed-scene-card ${hovered ? 'is-hovered' : ''}`}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onMouseMove={handleMove}
      onFocus={handleEnter}
      onBlur={handleLeave}
      onClick={onClick}
    >
      <div className="ed-scene-media">
        <video
          ref={videoRef}
          src={videoUrl}
          muted
          loop
          playsInline
          preload="metadata"
          aria-hidden="true"
        />
        <div className="ed-scene-scrim" aria-hidden="true" />

        {/* Live simulated framing reticle overlay */}
        {overlayKind === 'podcast' && (
          <div className="ed-reticle is-podcast" aria-hidden="true">
            <span className="ed-reticle-tag mono">9:16 · LOCK 96%</span>
          </div>
        )}
        {overlayKind === 'creator' && (
          <div className="ed-reticle is-creator" aria-hidden="true">
            <span className="ed-reticle-tag mono">PAN · SMOOTH</span>
          </div>
        )}
        {overlayKind === 'tutorial' && (
          <div className="ed-reticle-stack" aria-hidden="true">
            <span className="ed-reticle-b mono">B · SCREEN</span>
            <span className="ed-reticle-a mono">A · CAM</span>
          </div>
        )}

        <div className="ed-scene-media-top mono">
          <span>{index}</span>
          <span className="ed-scene-pill">
            {icon}
            {badge}
          </span>
        </div>

        <span className="ed-scene-play-badge" aria-hidden="true">
          <Play size={12} fill="currentColor" />
        </span>
      </div>

      <div className="ed-scene-body">
        <h3>{title}</h3>
        <p>{description}</p>
        <span className="ed-card-cta">
          <span>{ctaLabel}</span>
          <ArrowUpRight size={14} />
        </span>
      </div>
    </button>
  );
};

export const EditorialShowcase: React.FC<EditorialShowcaseProps> = ({
  locale,
  track,
  activeVideoTitle,
  onLaunchPreset,
  onScrollToStudio,
}) => {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [stageIdx, setStageIdx] = useState<0 | 1 | 2>(0);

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
      { threshold: 0.12 },
    );
    targets.forEach((t) => io.observe(t));
    return () => io.disconnect();
  }, []);

  const es = locale === 'es';
  const inferenceLabel = track?.inference_ms ? `${track.inference_ms} ms` : '228 KB ONNX';
  const keyframesCount = track?.keyframes?.length ?? 4;

  const pipelineStages = [
    {
      num: '01',
      title: es ? 'Detección YuNet 640×640' : 'YuNet 640×640 Detection',
      desc: es
        ? 'Inferencia ONNX WebAssembly local con 5 puntos faciales por rostro sin subir un solo byte.'
        : 'Local ONNX WebAssembly inference extracting 5 facial landmarks per face with zero cloud upload.',
    },
    {
      num: '02',
      title: es ? 'Energía labial del hablante' : 'Active-Speaker Mouth Score',
      desc: es
        ? 'Mide la apertura y movimiento labial cuadro a cuadro para identificar quién tiene la palabra.'
        : 'Measures frame-by-frame lip aperture and motion energy to lock onto whoever is speaking.',
    },
    {
      num: '03',
      title: es ? 'Paneo cinematográfico 9:16' : 'Smoothed 9:16 Camera Pan',
      desc: es
        ? 'Interpola keyframes con deadband e histéresis: transiciones suaves sin micro-temblores.'
        : 'Interpolates keyframes with deadband hysteresis for cinema-smooth pans without jitter.',
    },
  ] as const;

  const renderMarqueeGroup = (keyPrefix: string) => (
    <div className="marquee-group mono" key={keyPrefix}>
      {MARQUEE_ITEMS.map((item, idx) => (
        <React.Fragment key={`${keyPrefix}-${idx}`}>
          <span className="marquee-item">{item}</span>
          <span className="marquee-sep" aria-hidden="true">
            ◆
          </span>
        </React.Fragment>
      ))}
    </div>
  );

  return (
    <section id="experience-story" ref={rootRef} className="editorial-experience">
      {/* Seamless Infinite Kinetic Marquee (2 identical flex groups -> zero jump at -50%) */}
      <div className="marquee-band" aria-hidden="true">
        <div className="marquee-track">
          {renderMarqueeGroup('g1')}
          {renderMarqueeGroup('g2')}
        </div>
      </div>

      <div className="ed-container">
        {/* Chapter 01 — Interactive Neural Vision Stage */}
        <article className="ed-chapter" data-reveal>
          <div className="ed-chapter-index mono">
            <span>01</span>
            <span className="ed-rule" />
            <span>{es ? 'VISIÓN NEURAL EN TIEMPO REAL' : 'REAL-TIME NEURAL VISION'}</span>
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

              {/* Interactive 3-stage pipeline selector */}
              <div className="ed-stage-list" role="tablist" aria-label={es ? 'Etapas del motor' : 'Engine pipeline stages'}>
                {pipelineStages.map((st, idx) => {
                  const active = stageIdx === idx;
                  return (
                    <button
                      key={st.num}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`ed-stage-item ${active ? 'is-active' : ''}`}
                      onClick={() => setStageIdx(idx as 0 | 1 | 2)}
                    >
                      <span className="ed-stage-num mono">{st.num}</span>
                      <span className="ed-stage-copy">
                        <strong>{st.title}</strong>
                        <small>{st.desc}</small>
                      </span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                className="c-btn brass"
                onClick={() =>
                  onLaunchPreset({
                    videoId: 'podcast-2p',
                    mode: 'smart_crop',
                    style: 'hormozi',
                    runYunet: true,
                  })
                }
              >
                <ScanFace size={15} />
                <span>{es ? 'Ejecutar tracking en vivo (Podcast 2 Hosts)' : 'Run live tracking (Podcast 2 Hosts)'}</span>
                <ArrowUpRight size={15} />
              </button>
            </div>

            {/* Interactive Cinema Viewfinder Stage + Live Telemetry Grid */}
            <div className="ed-telemetry-panel">
              <div className={`ed-viz-stage is-stage-${stageIdx}`} aria-hidden="true">
                <div className="ed-viz-grid" />
                <div className="ed-viz-scanline" />

                {/* Simulated 16:9 dual-speaker frame */}
                <div className="ed-viz-face is-left">
                  <span className="ed-viz-face-tag mono">
                    {stageIdx === 0 ? 'F1 · 96%' : stageIdx === 1 ? 'SPEAKING · 0.88' : 'LOCK · 96%'}
                  </span>
                  <span className="ed-viz-dots">
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                </div>

                <div className="ed-viz-face is-right">
                  <span className="ed-viz-face-tag mono">
                    {stageIdx === 0 ? 'F2 · 94%' : stageIdx === 1 ? 'IDLE · 0.14' : 'STANDBY'}
                  </span>
                  <span className="ed-viz-dots">
                    <i />
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                </div>

                {/* Smoothed 9:16 crop window gliding across the frame */}
                <div className="ed-viz-crop">
                  <span className="ed-viz-crop-pill mono">9:16 · AUTO CAM</span>
                </div>

                <div className="ed-viz-footer mono">
                  <span>YUNET 640×640 · WASM</span>
                  <span className="is-live">● {stageIdx === 0 ? 'DETECT' : stageIdx === 1 ? 'SPEAKER LOCK' : 'SMOOTH PAN'}</span>
                </div>
              </div>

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

        {/* Chapter 02 — Interactive Cinema Scene Reel Cards (Live Video Previews on Hover) */}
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
            <p className="ed-sub-hint">
              {es
                ? 'Pasa el cursor sobre cada escena para previsualizar el encuadre en movimiento o haz clic para cargarla en el estudio.'
                : 'Hover any scene to preview live framing in motion, or click to load it directly into the studio.'}
            </p>
          </div>

          <div className="ed-scene-cards">
            <ScenePreviewCard
              index="SCENE 01"
              title="Podcast · 2 Hosts"
              badge="Smart Crop"
              videoUrl="/demo/podcast-2p.mp4"
              overlayKind="podcast"
              icon={<ScanFace size={13} />}
              description={
                es
                  ? 'Seguimiento activo entre dos interlocutores con cambio de plano suavizado y subtítulos estilo Hormozi.'
                  : 'Active-speaker switching between two hosts with smoothed pans and bold Hormozi power-word captions.'
              }
              ctaLabel={es ? 'Abrir en el estudio' : 'Load in Studio'}
              onClick={() =>
                onLaunchPreset({ videoId: 'podcast-2p', mode: 'smart_crop', style: 'hormozi' })
              }
            />

            <ScenePreviewCard
              index="SCENE 02"
              title="Creator · Solo Pan"
              badge="Motion Track"
              videoUrl="/demo/creator-solo.mp4"
              overlayKind="creator"
              icon={<Sparkles size={13} />}
              description={
                es
                  ? 'Seguimiento fluido de creador en movimiento con deadband inteligente que elimina micro-temblores.'
                  : 'Fluid creator pan-tracking with hysteresis deadband that eliminates jitter while following motion.'
              }
              ctaLabel={es ? 'Abrir en el estudio' : 'Load in Studio'}
              onClick={() =>
                onLaunchPreset({ videoId: 'creator-solo', mode: 'smart_crop', style: 'tiktok' })
              }
            />

            <ScenePreviewCard
              index="SCENE 03"
              title="Tutorial · Cam + Screen"
              badge="Stack A/B"
              videoUrl="/demo/tutorial-pip.mp4"
              overlayKind="tutorial"
              icon={<Layers size={13} />}
              description={
                es
                  ? 'Composición apilada 1:1 arrastrable: cámara arriba y pantalla abajo con recorte exacto WYSIWYG.'
                  : 'Draggable 1:1 stacked composition: presenter camera on top and screen below with exact WYSIWYG framing.'
              }
              ctaLabel={es ? 'Abrir en el estudio' : 'Load in Studio'}
              onClick={() =>
                onLaunchPreset({ videoId: 'tutorial-pip', mode: 'stack', style: 'minimal' })
              }
            />
          </div>
        </article>

        {/* Chapter 03 — Local-First Production Theater */}
        <article className="ed-chapter ed-closing" data-reveal>
          <div className="ed-closing-inner">
            <div className="ed-closing-glow" aria-hidden="true" />
            <span className="ed-closing-kicker mono">
              <Cpu size={14} />
              <span>{es ? 'LISTO PARA PRODUCIR · 100% LOCAL' : 'BUILT FOR REAL PRODUCTION · 100% LOCAL'}</span>
            </span>
            <h2 className="ed-display" style={{ textAlign: 'center', maxWidth: 780 }}>
              {es ? (
                <>
                  Corta directo en el navegador o exporta tu pipeline <span className="serif-italic">FFmpeg</span> exacto.
                </>
              ) : (
                <>
                  Cut directly in browser or copy your exact <span className="serif-italic">FFmpeg</span> pipeline.
                </>
              )}
            </h2>
            <div className="ed-closing-pills mono">
              <span>WASM YuNet ONNX</span>
              <span>Zero Cloud Upload</span>
              <span>FFmpeg CLI</span>
              <span>.ASS Karaoke</span>
            </div>
            <div className="ed-closing-actions">
              <button type="button" className="c-btn brass" onClick={onScrollToStudio}>
                <span>{es ? 'Volver a la cabina de edición ↑' : 'Return to Cutting Room ↑'}</span>
              </button>
              <button
                type="button"
                className="m-btn"
                onClick={() =>
                  onLaunchPreset({
                    videoId: 'podcast-2p',
                    mode: 'smart_crop',
                    style: 'hormozi',
                    runYunet: true,
                  })
                }
              >
                <ScanFace size={14} />
                <span>{es ? 'Probar YuNet ahora' : 'Run YuNet now'}</span>
              </button>
            </div>
          </div>
        </article>
      </div>
    </section>
  );
};
