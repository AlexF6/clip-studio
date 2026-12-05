# 🎬 Estudio Programático de Clips (`clips`)

Herramienta en **Python + FFmpeg + Faster-Whisper + OpenCV** para transformar videos horizontales o verticales en clips cortos **9:16 (1080x1920)** con subtítulos dinámicos palabra por palabra (estilo Hormozi / TikTok), seguimiento inteligente de rostro, fondo difuminado, pantalla dividida, hooks superiores y barra de progreso.

## 🌐 App web (`web/`)

Versión de navegador del estudio (React + Vite + TypeScript): editor con timeline por palabras, subtítulos y encuadre vertical. La detección de rostro (YuNet) corre en el navegador con **ONNX Runtime Web (WASM)**, sin servidor. Para probarla: `cd web && pnpm install && pnpm dev`.

## 🚀 Estructura del Proyecto

- `input/`: Coloca aquí los videos originales que quieras procesar (o pasa cualquier ruta de tu PC).
- `output/`: Aquí se guardan los clips MP4 listos para subir a TikTok, Reels o Shorts.
- `work/`: Caché de transcripciones JSON, guiones `.txt` y archivos `.ass` generados.
- `presets.yaml`: Configuración de estilos visuales de subtítulos (`hormozi`, `tiktok`, `minimal`).
- `clip.py`: CLI principal del proyecto.

---

## 🛠️ Uso Rápido (CLI o por Chat con el Agente)

Activa el entorno virtual o usa `.venv/bin/python`:

### 0. Interfaz gráfica (`gui`)
```bash
.venv/bin/python clip.py gui            # abre http://127.0.0.1:8765
```
Biblioteca con subida por arrastre, reproductor con línea de tiempo (atajos `Espacio`, `I`, `O`, `P`, `F`, `←/→`), transcripción navegable, búsqueda automática de mejores momentos, vista previa 9:16 en vivo con subtítulos, hook y marca de agua, y una cola de renders con galería de clips para descargar.

- **Piloto automático**: un clic (o al subir un video) transcribe, elige los mejores momentos y renderiza todos los clips.
- **Línea de tiempo ampliada** con forma de onda y palabras; los bordes se ajustan solos a las palabras (`Alt` para desactivar) y `F` amplía a frases completas.
- **Corrección de subtítulos**: doble clic en una frase para editarla, y `corrections.yaml` (editable desde el botón *Diccionario*) para reemplazos automáticos o eliminar muletillas. También lo aplica la CLI.
- **Progreso real y cancelación** de cualquier trabajo en curso.

### 1. Crear un clip con tiempos específicos (`make`)
```bash
.venv/bin/python clip.py make input/mi_video.mp4 \
  --start 01:15 --end 01:55 \
  --mode smart_crop \
  --style hormozi \
  --hook "EL SECRETO QUE NADIE TE CUENTA" \
  --watermark "@mi_usuario"
```

**Modos de encuadre (`--mode`):**
- `smart_crop`: Detecta el rostro del hablante (YuNet, local) y mueve la cámara vertical suavemente sin temblores.
- `blur_bg`: Mantiene el video horizontal completo en el centro sobre un fondo 9:16 difuminado y oscurecido.
- `split_screen`: Divide el video horizontal en dos mitades (izquierda arriba, derecha abajo) ideal para entrevistas o podcasts de 2 personas.
- `center_crop`: Recorte rápido al centro exacto del video.
- `manual_crop`: Ventana elegida a mano (`--region-a`).
- `fit_color`: Video entero sobre un color liso (`--bg-color`); `--region-a` recorta bordes.
- `stack`: Dos zonas apiladas, p. ej. cámara arriba y pantalla/juego abajo (`--region-a`, `--region-b`, `--split`).
- `pip`: Imagen en imagen, fondo completo + cámara flotante en círculo o rectángulo (`--region-a`, `--pip-corner`, `--pip-shape`). Si no indicas la cámara, se detecta sola.

**Formato (`--aspect`)**: `9:16` (por defecto), `4:5` o `1:1`. Las regiones son fracciones `x,y,ancho,alto` del video original, p. ej. `--region-a 0.72,0.6,0.2,0.35`.

**Transcripción por GPU (opcional)**: con `engines.yaml` configurado, Whisper corre en la GPU con whisper.cpp + Vulkan (sirve para AMD, NVIDIA e Intel). En una AMD Radeon RX 6600, el modelo `small` va a ~8× tiempo real frente a ~3× en CPU. Para compilar whisper.cpp con Vulkan, sigue sus instrucciones de build (requiere Visual Studio Build Tools con C++, CMake y el SDK de Vulkan). Los modelos GGML se descargan solos la primera vez. Si la GPU falla, se vuelve a la CPU automáticamente; `default_engine: cpu` la desactiva.

**100 % local y gratis**: no usa API keys ni servicios en la nube. Whisper y el detector de caras (`assets/models/face_detection_yunet.onnx`) corren en tu CPU; el modelo de Whisper solo se descarga de Hugging Face la primera vez.

### 2. Extraer automáticamente los mejores clips de un video largo (`auto`)
```bash
.venv/bin/python clip.py auto input/podcast.mp4 --count 3 --mode smart_crop --style hormozi
```

### 3. Transcribir un video para revisar el guion con tiempos (`transcribe`)
```bash
.venv/bin/python clip.py transcribe input/podcast.mp4
```

### 4. Ver estilos disponibles (`presets`)
```bash
.venv/bin/python clip.py presets
```
