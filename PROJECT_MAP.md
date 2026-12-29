# DICOM Studio — mapa do projeto

App web (HTML + JS puro, sem build de bundler) para RM/TC: visualizador de séries DICOM,
redução de ruído da série inteira (NLM / IA Noise2Void) com exportação em DICOM, e conversão
(PNG/JPG, ZIP de imagens, mosaico, vídeo). Processamento 100% local no navegador.
Módulos expõem globais em `window` (sem ES modules). `build.py` inline os js/*.js marcados com
`<!-- INLINE:js/x.js -->` em `dist/index.html`. Bibliotecas externas (CDN, já no index.html):
tf.js 4.22.0 (jsdelivr) e JSZip 3.10.1 (cdnjs: https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js).

```
dicom-studio/
├── PROJECT_MAP.md      este mapa + contrato de APIs (abaixo)
├── index.html          UI e cola entre módulos (window.App)
├── build.py            gera dist/index.html (arquivo único)
├── js/
│   ├── dicom.js        window.Dicom — parser, tags, escrita DICOM, agrupamento de séries, série de exemplo
│   ├── io.js           window.IO — leitura de arquivos/pasta/zip, exportação zip, mosaico, vídeo
│   ├── viewer.js       window.Viewer — classe de visualização (cortes, W/L, zoom/pan, medidas, cortina)
│   ├── batch.js        window.Batch — denoise da série inteira
│   ├── filters.js      window.Filters — (pronto, reaproveitado) NLM, bilateral, anisotrópica, CLAHE, unsharp…
│   └── ai-denoise.js   window.AIDenoise — (pronto, reaproveitado) Noise2Void em tf.js
├── dist/index.html     saída do build (publicada como artifact)
└── test/               explicit.dcm/implicit.dcm (48x64, gradiente 0..2000); dicom.node.js, batch.node.js,
                        io.playwright.py, viewer.playwright.py; node_modules (jszip) só aqui
```

## Contrato de APIs (todos os agentes seguem isto)

`img = { data: Float32Array 0..1, width, height }` (escala de cinza, row-major).

### window.Filters (pronto)
estimateNoise(img)→σ; nlm(img,{h,patchRadius=1,searchRadius=5}); bilateral(img,{sigmaS,sigmaR});
anisotropic(img,{iterations,kappa,lambda}); clahe(img,{clipLimit,tiles}); unsharp(img,{radius,amount});
adjust(img,{brightness,contrast,gamma}); normalize(img); metrics(a,b)→{psnr,mse}. Nunca mutam a entrada.

### window.AIDenoise (pronto)
isAvailable(); train(img,{epochs,stepsPerEpoch,batchSize=8,patchSize=48,features,onProgress(frac,loss),signal})→Promise<trained>;
denoise(img, trained, {tile=256,overlap=32})→Promise<img>; dispose(trained); run(img,opts)→Promise<img>.
Qualidades: fast {epochs:15,stepsPerEpoch:10,features:8}, std {30,20,16}, high {60,25,24}.

### window.Dicom (js/dicom.js)
- isDicom(ab)→bool
- parse(ab, fileName?) → `parsed` = { fileName, buffer (ArrayBuffer original), rows, cols, bitsAllocated, bitsStored,
  pixelRepresentation, rescaleSlope, rescaleIntercept, windowCenter, windowWidth, photometric, transferSyntax,
  numberOfFrames, raw: Float32Array (valores de modalidade = stored*slope+intercept, 1º frame), min, max,
  pixelSpacing:[linha,coluna] mm | null, sliceThickness|null, instanceNumber|null, sliceLocation|null,
  imagePosition:[x,y,z]|null, imageOrientation:[6]|null, studyInstanceUID, seriesInstanceUID, sopInstanceUID,
  meta:{patientName, patientId, modality, seriesDescription, studyDescription, studyDate, manufacturer,
  institutionName, seriesNumber, protocolName},
  elements:[{tag:'(0010,0010)', name, vr, length, value (texto ≤200 chars; '‹sequência›', '‹binário N bytes›'), offset (byte do valor), depth (0 ou nível em sequência)}],
  pixelOffset, pixelLength }
  Lança Error('DICOM comprimido não suportado: <uid>') para sintaxes comprimidas.
- toImage(parsed, {center,width}) → img janelado (MONOCHROME1 invertido)
- rawToUnit(parsed, raw?) → img com (raw-min)/(max-min) (sem janela; para processamento). raw opcional (default parsed.raw)
- unitToRaw(parsed, img) → Float32Array em unidades de modalidade (inverso de rawToUnit)
- write(parsed, raw, {seriesInstanceUID, sopInstanceUID, seriesDescription}) → ArrayBuffer: cópia do arquivo
  original com PixelData sobrescrito (raw→stored = round((raw-intercept)/slope), limitado ao tipo) e os 3 campos
  substituídos no lugar (mesmo tamanho em bytes; descrição truncada/preenchida com espaço, UIDs com \0).
- newUID(len) → UID com exatamente len caracteres, começando com '2.25.'
- groupSeries(parsedList) → [{ uid, description, modality, number, slices:[parsed ordenados por imagePosition ao longo da normal, senão instanceNumber, senão fileName] }]
- makeSampleSeries(n=24, size=192) → ArrayBuffer[] de DICOMs MR válidos (Explicit VR LE, 16 bits, com ruído) de um fantoma de coluna sagital.
- fromImageElement(el)→img; loadFile(file)→{img,dicom,name}; toCanvas(img,canvas); toPNGBlob(img)

### window.IO (js/io.js)
- readInputs(files: File[]|FileList, {onProgress(frac,msg)}) → Promise<{ dicoms:[parsed], images:[{name,img}], errors:[{name,message}] }>
  (aceita .zip via JSZip, arquivos sem extensão, pastas via input webkitdirectory, PNG/JPG; ignora DICOMDIR)
- zipFiles([{name, data: ArrayBuffer|Blob|Uint8Array}]) → Promise<Blob>
- imgToCanvas(img) → canvas; canvasToBlob(canvas, type='image/png', quality=0.92) → Promise<Blob>
- imagesToZip(imgs, {format:'png'|'jpeg', prefix}) → Promise<Blob>
- mosaic(imgs, {cols, labels:[string]|null, gap=2}) → canvas
- recordVideo(imgs, {fps=10, loops=1}) → Promise<{blob, ext:'mp4'|'webm'}|null>
- saveBlob(blob, filename) → Promise (usa `await window.claude.use('downloads')` → save({filename,data:blob}); senão <a download>)

### window.Viewer (js/viewer.js) — classe
`const v = new Viewer(containerEl, {onSliceChange(i,n), onWindowChange(c,w), onMeasure(list), onStatus(text)})`
setSeries(series) · setProcessed(rawArrays|null) · setMode('original'|'processed'|'compare') · setIndex(i) · getIndex() ·
setWindow(c,w) · getWindow() · setTool('scroll'|'wl'|'pan'|'zoom'|'distance'|'angle'|'roi') · clearMeasurements() ·
setZoom('fit'|number) · resetView() · getDisplayedImage(which='current') → img janelado · render() · destroy()

### window.Batch (js/batch.js)
denoiseSeries(slices, {method:'nlm'|'bilateral'|'aniso'|'ai', strength=1, aiQuality='std', onProgress(frac,msg), signal})
→ Promise<Float32Array[]> (raw em unidades de modalidade, um por corte). estimateSeriesNoise(slices) → σ médio (0..1 de rawToUnit).

## Fase 2 — super-resolução + envio a PACS por potência (0.2T / 1.5T / 3T)

Arquivos novos/alterados:
```
├── js/superres.js        window.SuperRes — super-resolução (Lanczos, realce de bordas, IA zero-shot em tf.js)
├── js/dicom.js           + magneticFieldStrength/fieldClass, fieldClass(), writeDerived() (matriz nova)
├── js/viewer.js          + processado com matriz diferente (geom)
├── index.html            + aba "Resolução", seção "Enviar para PACS" na aba Exportar (só com o gateway)
└── gateway/
    ├── dicom_gateway.py  servidor local Python: serve dist/index.html e envia C-STORE (pynetdicom) por potência
    ├── destinations.example.json
    ├── requirements.txt  pydicom, pynetdicom
    ├── iniciar.bat / iniciar.sh
    └── README.md         instruções pt-BR
```

### Estado "processado" (app)
`{ raws: Float32Array[], rows, cols, pixelSpacing:[r,c]|null, steps:['denoise:nlm','sr:2x:edge'] }` — rows/cols podem diferir do original.

### window.Dicom (acréscimos)
- parsed.magneticFieldStrength (número em T | null, tag (0018,0087)); parsed.fieldClass ('0.2T'|'1.5T'|'3T'|null)
- fieldClass(tesla) → '0.2T' se < 0.75; '1.5T' se < 2.25; '3T' caso contrário; null se ausente/0
- writeDerived(parsed, raw, {rows, cols, pixelSpacing, seriesInstanceUID, sopInstanceUID, seriesDescription}) → ArrayBuffer
  (mesma sintaxe de transferência; Rows/Columns/PixelSpacing/PixelData/UIDs/descrição regravados; group lengths
  de grupos ≥ 0008 removidos; (0002,0000) recalculado). Se rows/cols iguais ao original, pode usar write().
- makeSampleSeries passa a incluir MagneticFieldStrength '1.5'.

### window.SuperRes (js/superres.js)
- upscale(img, {factor=2, method='edge', sharpen=0.3}) → Promise<img> (método 'lanczos' | 'edge' | 'ai')
- upscaleSeries(slices, raws|null, {factor=2, method='edge', aiQuality='fast', onProgress(frac,msg), signal})
  → Promise<{ rows, cols, pixelSpacing, raws }>  (raws em unidades de modalidade; usa Dicom.rawToUnit(slice, raw) e
  converte de volta com raw = v*(max-min)+min de cada slice; IA treina 1 vez no corte central e aplica em todos)
- isAIAvailable()

### window.Viewer (acréscimo)
setProcessed(rawArrays|null, geom?) — geom = {rows, cols, pixelSpacing}; quando difere do original, o processado é
desenhado ocupando a mesma área física do original (cortina alinhada). getDisplayedImage('processed') devolve na matriz do processado.

### Gateway HTTP (mesma origem do app: http://127.0.0.1:8765/)
- GET /api/health → {ok, version, aet}
- GET /api/destinations → {aet, destinations:[{id, name, field:'0.2T'|'1.5T'|'3T', aet, host, port, enabled}]}
- PUT /api/destinations (JSON {aet, destinations}) → salva destinations.json → {ok}
- POST /api/echo (JSON {id}) → {ok, status, message, ms}
- POST /api/send?dest=auto|<id> (corpo application/zip com .dcm) → {results:[{file, field, dest, ok, message}], summary:{sent, failed, byField:{'1.5T':n,...}}}
  auto = envia para TODOS os destinos habilitados da mesma potência do arquivo (tag 0018,0087).
- GET /api/history → últimos 200 envios

Testes da fase 2: test/superres.node.js, test/gateway_test.py (3 SCPs pynetdicom), test/viewer.playwright.py (caso geom),
test/dicom.node.js (writeDerived + fieldClass). Pacote para o usuário: DICOM_Studio_Gateway.zip (gateway/ + dist/index.html).

## Fase 3 — DICOM comprimido, prévia ao vivo, privacidade
- js/codecs.js — window.DicomCodecs: JPEG 2000 (.90/.91, OpenJPEG via jsdelivr), JPEG-LS (.80/.81, CharLS via jsdelivr),
  JPEG sem perdas (.57/.70, vendor), JPEG baseline 8 bits (.50, navegador), RLE (.5). 12 bits (.51) não suportado.
- js/vendor-jpeg-lossless.js — jpeg-lossless-decoder-js 2.1.2 (MIT) como global JpegLosslessDecoder.
- js/dicom.js — parse() aceita pixels encapsulados (parsed.compressed) + Dicom.decodePixels(parsed) assíncrono;
  write()/writeDerived() de origem comprimida/colorida gravam Explicit VR LE descomprimido, MONOCHROME2.
- index.html — aba "Processar" (ruído + resolução juntos, prévia ao vivo do corte atual em state.preview, separada de
  state.processed); botão "Ocultar paciente" (viewer.setHideInfo, máscara em Informações/tags; salvo no localStorage).
- test/codecs.node.js — compara decodificação com o pydicom.

## Versões licenciadas (sem exportação)
- build_licensed.py "Nome" "email" [saida.html] — gera, a partir de dist/index.html, uma cópia com a aba Exportar
  escondida, IO.saveBlob/zip/vídeo bloqueados, selo "Licença: …" no topo e no rodapé. Publicada sem a capacidade downloads.
- dist/dicom-studio-felipe.html — Felipe (bean73@hotmail.com), artifact "DICOM Studio — Felipe".
- dist/dicom-studio-rodrigo.html — Rodrigo (rodrilibardi@gmail.com), artifact "DICOM Studio — Rodrigo".
- dist/dicom-studio-natalia.html — Natália (natalia.vived@gmail.com), artifact "DICOM Studio — Natália".

## autonode/ (nó automático — serviço nativo)
- autonode.py — modo RECEBE: Storage SCP (recebe) -> processa série -> C-STORE ao PACS por potência.
- poller.py — modo CONSULTA: C-FIND séries novas -> C-GET/C-MOVE -> processa -> C-STORE; watermark seen_series.json.
- poll_config.example.json / _fake_qr_pacs.py — config e PACS de consulta simulado (C-FIND/C-GET/C-MOVE).
- iniciar_poller.sh / iniciar_poller.bat — inicializa o poller.
- security.py — controle de acesso (allowlist de AE Title e de IP) usado pelos dois SCPs.
- service/ — systemd (dicom-autonode/poller.service, install/uninstall_systemd.sh) e Windows (install_windows_nssm.bat, windows_nssm.md).
- processing.py — denoise NLM + super-resolução + perfis 0.2T/1.5T/3T (pydicom/numpy/cv2/skimage).
- config.example.json / test_config.json — configuração (listen, processing, routing por potência).
- _fake_pacs.py, _send_study.py — auxiliares de teste local.
- iniciar.sh / iniciar.bat / requirements.txt / README.md

## Licenciamento no Supabase (GitHub Pages + Supabase)
Mesma pilha da agenda; mesmo projeto Supabase (tabelas com prefixo ds_).
```
├── supabase/schema.sql   tabelas ds_licencas, ds_uso + RLS + funções (ds_licenca_ativa, ds_eh_admin)
│                         + gatilho ds_nova_conta (conta nova entra 'pendente')
├── web/config.js         window.DS_SUPABASE { url, key publicável }
├── web/licenca-supabase.js  overlay de login + checagem de licença; define window.DS_LIC
│                            { ativa, export, aes, cota_mes, clinica, registrarUso(potencia,pid,data,n) }
├── web/admin.html        painel admin: ativar/suspender licenças, ver uso por clínica
└── web/LEIA-ME-licenca.md passo a passo de publicação
```
- index.html carrega (no fim): supabase-js CDN → web/config.js → web/licenca-supabase.js; esconde #tabExport se a licença não permite export; grava 1 uso em ds_uso ao terminar cada série (gancho em runProcess, após "Série processada").
- Sem licença 'ativa' o overlay bloqueia a tela. Regra real no RLS (banco), não no JS.
- paciente_hash: HMAC-SHA256 no navegador (segredo em localStorage, nunca enviado).

## Pagamento (web) — adicionado dez/2026
- `web/pagamento.js` — window.DS_PAGAMENTO: planos B2B (avulso/essencial/plus/rede/setup) + abrir(id) que abre o checkout em NOVA ABA (Web Purchase Link do RevenueCat/Paddle, `link` por plano, começam vazios) + renderPlanos(container,{compact}). Mesmo formato dos apps Posicionamento (RevenueCat Web Billing + Paddle). Liberação de acesso é MANUAL pelo admin (sem webhook).
- `planos.html` — página pública de planos (propaganda) que usa DS_PAGAMENTO.renderPlanos.
- `index.html` carrega web/pagamento.js antes do licenca-supabase.js; a tela "aguardando liberação" mostra os planos (renderPlanos compact).
- Para ativar de verdade: colar os links pay.rev.cat/... em cada plano de web/pagamento.js.
