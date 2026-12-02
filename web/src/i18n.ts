import type { FramingMode, Locale } from './types';

export interface Copy {
  appName: string;
  editorTab: string;
  exportsTab: string;
  demoModeBadge: string;
  localModeBadge: string;
  uploadVideo: string;
  uploadHint: string;
  sourceMonitor: string;
  outputMonitor: string;
  cvHudLabel: string;
  safeZonesLabel: string;
  safeOff: string;
  runYunet: string;
  runningYunet: string;
  detectCamera: string;
  detectTwoPeople: string;
  swapZones: string;
  resetZones: string;
  playRange: string;
  markIn: string;
  markOut: string;
  snapWords: string;
  snapSentences: string;
  transcriptTab: string;
  highlightsTab: string;
  cliTab: string;
  searchTranscript: string;
  dictionary: string;
  followPlayhead: string;
  transcriptTip: string;
  editPhrase: string;
  save: string;
  cancel: string;
  dictTitle: string;
  dictHelp: string;
  dictFrom: string;
  dictTo: string;
  addRule: string;
  findHighlights: string;
  applyHighlight: string;
  previewHighlight: string;
  aspectSection: string;
  framingSection: string;
  captionsSection: string;
  overlaysSection: string;
  hookLabel: string;
  hookPlaceholder: string;
  hookDurationLabel: string;
  hookEntireClip: string;
  watermarkLabel: string;
  progressBarLabel: string;
  exportClip: string;
  exportingClip: string;
  renderLocal: string;
  downloadAss: string;
  copyCli: string;
  copied: string;
  exportsEmptyTitle: string;
  exportsEmptyBody: string;
  download: string;
  deleteClip: string;
  missingDemoTitle: string;
  missingDemoBody: string;
  dropOwnVideo: string;
  useSyntheticStage: string;
  splitRatio: string;
  topFit: string;
  bottomFit: string;
  fitCover: string;
  fitContain: string;
  pipSize: string;
  pipCorner: string;
  pipShape: string;
  pipCircle: string;
  pipRect: string;
  pipBg: string;
  pipBgBlur: string;
  bgColor: string;
  modeNames: Record<FramingMode, { title: string; short: string; help?: string }>;
}

export const COPY: Record<Locale, Copy> = {
  en: {
    appName: 'Clips Studio',
    editorTab: 'Cutting Room',
    exportsTab: 'Exports',
    demoModeBadge: 'Browser ONNX · Zero Backend',
    localModeBadge: 'Local FastAPI · Vulkan / FFmpeg',
    uploadVideo: 'Load video',
    uploadHint: 'Drop any MP4/WebM — processed 100% locally in your browser',
    sourceMonitor: 'Source 16:9',
    outputMonitor: 'Live Output',
    cvHudLabel: 'CV Reticle',
    safeZonesLabel: 'Safe Zones',
    safeOff: 'Off',
    runYunet: 'Run YuNet ONNX',
    runningYunet: 'Tracking faces…',
    detectCamera: 'Detect face',
    detectTwoPeople: 'Detect 2 hosts',
    swapZones: 'Swap top/bottom',
    resetZones: 'Reset boxes',
    playRange: 'Loop cut',
    markIn: 'In',
    markOut: 'Out',
    snapWords: 'Snap to words',
    snapSentences: 'Full sentences',
    transcriptTab: 'Transcript',
    highlightsTab: 'Auto Highlights',
    cliTab: 'FFmpeg / .ASS',
    searchTranscript: 'Filter words or phrases…',
    dictionary: 'Dictionary',
    followPlayhead: 'Auto-scroll',
    transcriptTip: 'Click to jump · Shift+click extends cut · double-click edits caption words',
    editPhrase: 'Edit',
    save: 'Save',
    cancel: 'Cancel',
    dictTitle: 'Subtitle corrections dictionary',
    dictHelp: 'Applied automatically to captions and exports. Leave replacement empty to strip filler words.',
    dictFrom: 'Whisper writes…',
    dictTo: 'Show as…',
    addRule: '+ Add rule',
    findHighlights: 'Score moments',
    applyHighlight: 'Use cut + hook',
    previewHighlight: 'Preview',
    aspectSection: 'Aspect ratio',
    framingSection: 'Framing engine',
    captionsSection: 'Caption preset',
    overlaysSection: 'Hook & overlays',
    hookLabel: 'Top hook banner',
    hookPlaceholder: 'STOP PAYING FOR CLOUD EDITORS',
    hookDurationLabel: 'Hook duration',
    hookEntireClip: 'Entire clip',
    watermarkLabel: 'Watermark',
    progressBarLabel: 'Top progress bar',
    exportClip: 'Export clip',
    exportingClip: 'Recording clip…',
    renderLocal: 'Queue FFmpeg render',
    downloadAss: 'Download .ass',
    copyCli: 'Copy CLI command',
    copied: 'Copied',
    exportsEmptyTitle: 'No exported clips yet',
    exportsEmptyBody: 'Set an In/Out range in the Cutting Room and click Export clip to record a real video file right in your browser.',
    download: 'Download',
    deleteClip: 'Remove',
    missingDemoTitle: 'Demo video file not placed yet',
    missingDemoBody: 'Drop the generated MP4 into clips-tudio/web/public/demo/ or load any local video right now.',
    dropOwnVideo: 'Open local video',
    useSyntheticStage: 'Run synthetic studio feed',
    splitRatio: 'Top zone height',
    topFit: 'Top fit',
    bottomFit: 'Bottom fit',
    fitCover: 'Fill (cover)',
    fitContain: 'Fit whole frame',
    pipSize: 'Camera size',
    pipCorner: 'Corner',
    pipShape: 'Shape',
    pipCircle: 'Circle',
    pipRect: 'Rectangle',
    pipBg: 'Background',
    pipBgBlur: 'Fit + blur',
    bgColor: 'Backdrop color',
    modeNames: {
      smart_crop: { title: 'Smart Crop', short: 'YuNet active speaker' },
      split_screen: { title: 'Split Screen', short: 'Left / right stacked' },
      blur_bg: { title: 'Blur Backdrop', short: 'Full 16:9 + blur' },
      center_crop: { title: 'Center Crop', short: 'Static center cut' },
      manual_crop: {
        title: 'Manual Crop',
        short: 'Draggable viewport',
        help: 'Drag the frame on the 16:9 monitor to pick your exact crop; pull corners to zoom.',
      },
      fit_color: {
        title: 'Fit Color',
        short: 'Letterbox + tint',
        help: 'Fits the full source over a solid backdrop. Trim edges with the box on the monitor.',
      },
      stack: {
        title: 'Cam + Screen',
        short: '2 stacked regions',
        help: 'Position Zone A (top, e.g. presenter camera) and Zone B (bottom, e.g. screen/timeline) directly on the source monitor.',
      },
      pip: {
        title: 'Picture-in-Pic',
        short: 'Floating webcam',
        help: 'Drag the Camera box over the presenter; Background fills the vertical canvas.',
      },
    },
  },
  es: {
    appName: 'Clips Studio',
    editorTab: 'Sala de corte',
    exportsTab: 'Exports',
    demoModeBadge: 'ONNX en navegador · Sin servidor',
    localModeBadge: 'FastAPI local · Vulkan / FFmpeg',
    uploadVideo: 'Cargar video',
    uploadHint: 'Arrastra cualquier MP4/WebM — se procesa 100 % local en tu navegador',
    sourceMonitor: 'Fuente 16:9',
    outputMonitor: 'Salida en vivo',
    cvHudLabel: 'Retícula CV',
    safeZonesLabel: 'Zonas seguras',
    safeOff: 'No',
    runYunet: 'Ejecutar YuNet ONNX',
    runningYunet: 'Rastreando rostros…',
    detectCamera: 'Detectar rostro',
    detectTwoPeople: 'Detectar 2 personas',
    swapZones: 'Intercambiar zonas',
    resetZones: 'Restablecer cajas',
    playRange: 'Ver corte',
    markIn: 'Inicio',
    markOut: 'Fin',
    snapWords: 'Ajustar a palabras',
    snapSentences: 'Frases completas',
    transcriptTab: 'Transcripción',
    highlightsTab: 'Mejores momentos',
    cliTab: 'FFmpeg / .ASS',
    searchTranscript: 'Buscar palabras o frases…',
    dictionary: 'Diccionario',
    followPlayhead: 'Seguir cabezal',
    transcriptTip: 'Clic para saltar · Shift+clic extiende el rango · doble clic corrige subtítulos',
    editPhrase: 'Editar',
    save: 'Guardar',
    cancel: 'Cancelar',
    dictTitle: 'Diccionario de correcciones',
    dictHelp: 'Se aplica automáticamente a subtítulos y exports. Deja el reemplazo vacío para eliminar muletillas.',
    dictFrom: 'Whisper escribe…',
    dictTo: 'Mostrar como…',
    addRule: '+ Añadir regla',
    findHighlights: 'Analizar momentos',
    applyHighlight: 'Aplicar corte + hook',
    previewHighlight: 'Ver',
    aspectSection: 'Formato',
    framingSection: 'Motor de encuadre',
    captionsSection: 'Estilo de subtítulos',
    overlaysSection: 'Hook y capas',
    hookLabel: 'Hook superior',
    hookPlaceholder: 'EL SECRETO QUE NADIE TE CUENTA',
    hookDurationLabel: 'Duración del hook',
    hookEntireClip: 'Todo el clip',
    watermarkLabel: 'Marca de agua',
    progressBarLabel: 'Barra de progreso arriba',
    exportClip: 'Exportar clip',
    exportingClip: 'Grabando clip…',
    renderLocal: 'Enviar a cola FFmpeg',
    downloadAss: 'Descargar .ass',
    copyCli: 'Copiar comando CLI',
    copied: 'Copiado',
    exportsEmptyTitle: 'Aún no hay clips exportados',
    exportsEmptyBody: 'Define un rango Inicio/Fin en la Sala de corte y pulsa Exportar clip para generar un video descargable desde tu navegador.',
    download: 'Descargar',
    deleteClip: 'Eliminar',
    missingDemoTitle: 'Video de muestra aún no copiado',
    missingDemoBody: 'Coloca los MP4 en clips-tudio/web/public/demo/ o carga cualquier video local ahora mismo.',
    dropOwnVideo: 'Abrir video local',
    useSyntheticStage: 'Usar escena sintética en vivo',
    splitRatio: 'Altura zona superior',
    topFit: 'Arriba',
    bottomFit: 'Abajo',
    fitCover: 'Rellenar',
    fitContain: 'Encajar entero',
    pipSize: 'Tamaño cámara',
    pipCorner: 'Esquina',
    pipShape: 'Forma',
    pipCircle: 'Círculo',
    pipRect: 'Rectángulo',
    pipBg: 'Fondo',
    pipBgBlur: 'Encajar + blur',
    bgColor: 'Color de fondo',
    modeNames: {
      smart_crop: { title: 'Seguir rostro', short: 'YuNet hablante activo' },
      split_screen: { title: 'Pantalla dividida', short: 'Izq / der apilados' },
      blur_bg: { title: 'Fondo difuminado', short: '16:9 completo + blur' },
      center_crop: { title: 'Recorte central', short: 'Centro estático' },
      manual_crop: {
        title: 'Encuadre manual',
        short: 'Ventana arrastrable',
        help: 'Arrastra el recuadro sobre el monitor 16:9 para elegir qué se ve; tira de las esquinas para hacer zoom.',
      },
      fit_color: {
        title: 'Encajar en color',
        short: 'Video entero + fondo',
        help: 'Muestra el video completo sobre un color sólido. Ajusta la caja en el monitor para recortar bordes.',
      },
      stack: {
        title: 'Cámara + pantalla',
        short: '2 zonas apiladas',
        help: 'Ubica la Zona A (arriba, ej. cámara) y la Zona B (abajo, ej. pantalla/timeline) sobre el monitor fuente.',
      },
      pip: {
        title: 'Imagen en imagen',
        short: 'Cámara flotante',
        help: 'Ubica la caja de Cámara sobre el presentador; el Fondo rellena el lienzo vertical.',
      },
    },
  },
};
