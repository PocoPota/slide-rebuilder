import React, { ChangeEvent, DragEvent, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.mjs?url';
import './styles.css';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

type SourcePdf = {
  id: string;
  name: string;
  bytes: ArrayBuffer;
  pageCount: number;
};

type Slide = {
  id: string;
  fileId: string;
  fileName: string;
  pageIndex: number;
  previewUrl: string;
  included: boolean;
};

type BuildState = 'idle' | 'loading' | 'building' | 'done' | 'error';

const pageKey = (fileId: string, pageIndex: number) => `${fileId}-${pageIndex}`;

async function renderPagePreview(pdf: pdfjsLib.PDFDocumentProxy, pageNumber: number) {
  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 0.82 });
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');

  if (!context) {
    throw new Error('Canvasを初期化できませんでした。');
  }

  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  await page.render({ canvas, canvasContext: context, viewport }).promise;
  return canvas.toDataURL('image/jpeg', 0.82);
}

async function readPdfFile(file: File): Promise<{ source: SourcePdf; slides: Slide[] }> {
  const bytes = await file.arrayBuffer();
  const fileId = crypto.randomUUID();
  const loadingTask = pdfjsLib.getDocument({ data: bytes.slice(0) });
  const pdf = await loadingTask.promise;
  const pageCount = pdf.numPages;
  const slides: Slide[] = [];

  for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
    const previewUrl = await renderPagePreview(pdf, pageNumber);
    slides.push({
      id: pageKey(fileId, pageNumber - 1),
      fileId,
      fileName: file.name,
      pageIndex: pageNumber - 1,
      previewUrl,
      included: true,
    });
  }

  await pdf.destroy();

  return {
    source: {
      id: fileId,
      name: file.name,
      bytes,
      pageCount,
    },
    slides,
  };
}

function moveItem<T>(items: T[], from: number, to: number) {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function App() {
  const [sources, setSources] = useState<SourcePdf[]>([]);
  const [slides, setSlides] = useState<Slide[]>([]);
  const [status, setStatus] = useState<BuildState>('idle');
  const [message, setMessage] = useState('PDFを追加してください。');
  const [outputUrl, setOutputUrl] = useState<string | null>(null);
  const [draggedSlideId, setDraggedSlideId] = useState<string | null>(null);
  const [draggedSourceId, setDraggedSourceId] = useState<string | null>(null);
  const outputUrlRef = useRef<string | null>(null);

  const includedSlides = useMemo(() => slides.filter((slide) => slide.included), [slides]);
  const excludedCount = slides.length - includedSlides.length;

  const setDownloadUrl = (url: string | null) => {
    if (outputUrlRef.current) {
      URL.revokeObjectURL(outputUrlRef.current);
    }
    outputUrlRef.current = url;
    setOutputUrl(url);
  };

  const addFiles = async (fileList: FileList | File[]) => {
    const pdfFiles = Array.from(fileList).filter((file) => file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf'));

    if (pdfFiles.length === 0) {
      setStatus('error');
      setMessage('PDFファイルを選択してください。');
      return;
    }

    setStatus('loading');
    setMessage(`${pdfFiles.length}件のPDFを読み込んでいます。`);
    setDownloadUrl(null);

    try {
      const loaded: Array<{ source: SourcePdf; slides: Slide[] }> = [];
      for (const file of pdfFiles) {
        loaded.push(await readPdfFile(file));
      }

      setSources((current) => [...current, ...loaded.map((item) => item.source)]);
      setSlides((current) => [...current, ...loaded.flatMap((item) => item.slides)]);
      setStatus('idle');
      setMessage('PDFまたはスライドをドラッグして順番を調整し、不要なスライドを除外してください。');
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'PDFの読み込みに失敗しました。');
    }
  };

  const onFileInput = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) {
      void addFiles(event.target.files);
      event.target.value = '';
    }
  };

  const onDropFiles = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    void addFiles(event.dataTransfer.files);
  };

  const toggleSlide = (slideId: string) => {
    setDownloadUrl(null);
    setSlides((current) =>
      current.map((slide) => (slide.id === slideId ? { ...slide, included: !slide.included } : slide)),
    );
  };

  const removeSource = (sourceId: string) => {
    setDownloadUrl(null);
    setSources((current) => current.filter((source) => source.id !== sourceId));
    setSlides((current) => current.filter((slide) => slide.fileId !== sourceId));
  };

  const moveSource = (sourceId: string, targetSourceId: string) => {
    if (sourceId === targetSourceId) {
      return;
    }

    setDownloadUrl(null);
    setSources((current) => {
      const from = current.findIndex((source) => source.id === sourceId);
      const to = current.findIndex((source) => source.id === targetSourceId);

      if (from < 0 || to < 0 || from === to) {
        return current;
      }

      const nextSources = moveItem(current, from, to);
      const slideBuckets = new Map(nextSources.map((source) => [source.id, [] as Slide[]]));
      const ungroupedSlides: Slide[] = [];

      for (const slide of slides) {
        const bucket = slideBuckets.get(slide.fileId);
        if (bucket) {
          bucket.push(slide);
        } else {
          ungroupedSlides.push(slide);
        }
      }

      setSlides([...nextSources.flatMap((source) => slideBuckets.get(source.id) ?? []), ...ungroupedSlides]);
      return nextSources;
    });
  };

  const resetAll = () => {
    setDownloadUrl(null);
    setSources([]);
    setSlides([]);
    setStatus('idle');
    setMessage('PDFを追加してください。');
  };

  const onDragStart = (slideId: string) => {
    setDraggedSlideId(slideId);
  };

  const onSourceDragOver = (event: DragEvent<HTMLElement>, targetSourceId: string) => {
    event.preventDefault();
    if (!draggedSourceId) {
      return;
    }

    moveSource(draggedSourceId, targetSourceId);
  };

  const onDragOverSlide = (event: DragEvent<HTMLElement>, targetSlideId: string) => {
    event.preventDefault();
    if (!draggedSlideId || draggedSlideId === targetSlideId) {
      return;
    }

    setDownloadUrl(null);
    setSlides((current) => {
      const from = current.findIndex((slide) => slide.id === draggedSlideId);
      const to = current.findIndex((slide) => slide.id === targetSlideId);

      if (from < 0 || to < 0 || from === to) {
        return current;
      }

      return moveItem(current, from, to);
    });
  };

  const buildPdf = async () => {
    if (includedSlides.length === 0) {
      setStatus('error');
      setMessage('マージ対象のスライドがありません。');
      return;
    }

    setStatus('building');
    setMessage('PDFを書き出しています。');
    setDownloadUrl(null);

    try {
      const outputPdf = await PDFDocument.create();
      const loadedDocs = new Map<string, PDFDocument>();

      for (const slide of includedSlides) {
        let sourceDoc = loadedDocs.get(slide.fileId);
        const source = sources.find((item) => item.id === slide.fileId);

        if (!source) {
          throw new Error(`${slide.fileName} が見つかりません。`);
        }

        if (!sourceDoc) {
          sourceDoc = await PDFDocument.load(source.bytes.slice(0));
          loadedDocs.set(slide.fileId, sourceDoc);
        }

        const [copiedPage] = await outputPdf.copyPages(sourceDoc, [slide.pageIndex]);
        outputPdf.addPage(copiedPage);
      }

      const outputBytes = await outputPdf.save();
      const outputBuffer = new ArrayBuffer(outputBytes.byteLength);
      new Uint8Array(outputBuffer).set(outputBytes);
      const blob = new Blob([outputBuffer], { type: 'application/pdf' });
      setDownloadUrl(URL.createObjectURL(blob));
      setStatus('done');
      setMessage(`${includedSlides.length}枚のスライドを書き出しました。`);
    } catch (error) {
      setStatus('error');
      setMessage(error instanceof Error ? error.message : 'PDFの書き出しに失敗しました。');
    }
  };

  return (
    <main className="app-shell">
      <section className="workspace">
        <header className="topbar">
          <div>
            <p className="eyebrow">Slide Rebuilder</p>
            <h1>PDFスライドを選んで並べ替え、1つのPDFに出力</h1>
          </div>
          <div className="actions">
            <button className="secondary" onClick={resetAll} disabled={slides.length === 0 || status === 'loading' || status === 'building'}>
              クリア
            </button>
            <button onClick={buildPdf} disabled={includedSlides.length === 0 || status === 'loading' || status === 'building'}>
              PDFを出力
            </button>
          </div>
        </header>

        <div className="layout">
          <aside className="sidebar">
            <label
              className="dropzone"
              onDragOver={(event) => event.preventDefault()}
              onDrop={onDropFiles}
            >
              <input type="file" accept="application/pdf,.pdf" multiple onChange={onFileInput} />
              <span>PDFを追加</span>
              <small>クリックまたはドラッグ&ドロップ</small>
            </label>

            <div className="stats">
              <div>
                <strong>{sources.length}</strong>
                <span>PDF</span>
              </div>
              <div>
                <strong>{includedSlides.length}</strong>
                <span>出力</span>
              </div>
              <div>
                <strong>{excludedCount}</strong>
                <span>除外</span>
              </div>
            </div>

            <div className="source-list">
              <h2>PDFの順番</h2>
              {sources.length === 0 ? (
                <p className="muted">まだPDFはありません。</p>
              ) : (
                sources.map((source, index) => (
                  <div
                    className="source-item"
                    draggable
                    key={source.id}
                    onDragStart={() => setDraggedSourceId(source.id)}
                    onDragEnd={() => setDraggedSourceId(null)}
                    onDragOver={(event) => onSourceDragOver(event, source.id)}
                  >
                    <span className="source-order">{index + 1}</span>
                    <div>
                      <strong>{source.name}</strong>
                      <span>{source.pageCount}枚 / ドラッグで並び替え</span>
                    </div>
                    <button className="icon-button" onClick={() => removeSource(source.id)} aria-label={`${source.name}を削除`}>
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className={`status ${status}`}>
              <span>{message}</span>
              {outputUrl && (
                <a href={outputUrl} download="rebuilt-slides.pdf">
                  ダウンロード
                </a>
              )}
            </div>
          </aside>

          <section className="slide-area" aria-label="スライド一覧">
            {slides.length === 0 ? (
              <div className="empty-state">
                <h2>複数PDFのスライドをここで編集</h2>
                <p>左の追加エリアからPDFを読み込むと、全ページがスライドとして表示されます。</p>
              </div>
            ) : (
              <div className="slide-grid">
                {slides.map((slide, index) => (
                  <article
                    className={`slide-card ${slide.included ? '' : 'excluded'}`}
                    draggable
                    key={slide.id}
                    onDragStart={() => onDragStart(slide.id)}
                    onDragEnd={() => setDraggedSlideId(null)}
                    onDragOver={(event) => onDragOverSlide(event, slide.id)}
                  >
                    <div className="slide-preview">
                      <img src={slide.previewUrl} alt={`${slide.fileName} ${slide.pageIndex + 1}ページ目`} />
                      {!slide.included && <span className="excluded-label">除外</span>}
                    </div>
                    <div className="slide-meta">
                      <span className="order">#{index + 1}</span>
                      <div>
                        <strong>{slide.fileName}</strong>
                        <span>{slide.pageIndex + 1}ページ目</span>
                      </div>
                    </div>
                    <label className={`include-toggle ${slide.included ? '' : 'is-excluded'}`}>
                      <input
                        type="checkbox"
                        checked={slide.included}
                        onChange={() => toggleSlide(slide.id)}
                      />
                      <span>{slide.included ? '出力に含める' : '除外中'}</span>
                    </label>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      </section>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
