import { useEffect, useState } from 'react';
import { Info } from 'lucide-react';
import { Loading } from '../ui';
import { Fallback } from './Fallback';
import PdfViewer from './PdfViewer';
import { PreviewError, readBytes, type OpenedFile } from './types';
import { useConversion } from './useConversion';

const MAX = 60 * 1024 * 1024;

/** Word and PowerPoint: an exact PDF made by the server where possible, else rendered here from the file itself. */
export default function OfficeViewer({ file }: { file: OpenedFile }) {
  const server = file.convert === 'pdf';
  const pdf = useConversion(file.fileRef, server);
  if (pdf.url) return <PdfViewer file={file} url={pdf.url} />;
  if (server && !pdf.error) return <Loading label="Preparing preview…" />;
  return <BuiltIn file={file} />;
}

const TEXT_ONLY = 'Text-only preview of an old Office format. Download the file to see pictures and layout.';

async function render(file: OpenedFile, signal: AbortSignal): Promise<{ html: string; note: string }> {
  const buf = await readBytes(file, MAX, signal);
  const [{ frameHtml }, docs, slides] = await Promise.all([import('./office/html'), import('./office/documents'), import('./office/slides')]);
  const b = new Uint8Array(buf.slice(0, 8));
  // By content: a .doc is often an RTF or a renamed .docx.
  const kind = b[0] === 0x50 && b[1] === 0x4b ? 'zip' : b[0] === 0xd0 && b[1] === 0xcf ? 'ole' : b[0] === 0x7b ? 'rtf' : null;
  const simple = 'Simplified preview: fonts and layout may differ from the original.';
  const out = (body: string, note = simple) => ({ html: frameHtml(body), note });
  if (kind === 'rtf') return out(docs.rtfHtml(buf));
  if (kind === 'ole') {
    if (/x$/.test(file.ext)) throw new PreviewError('This document is password-protected. Download it and open it with the password.');
    return out(file.category === 'slides' ? await slides.pptHtml(buf) : await docs.docHtml(buf), TEXT_ONLY);
  }
  if (kind === 'zip') {
    if (file.ext === 'odt') return out(docs.odtHtml(buf));
    if (file.ext === 'odp') return out(slides.odpHtml(buf));
    return out(file.category === 'slides' ? slides.pptxHtml(buf) : await docs.docxHtml(buf));
  }
  throw new PreviewError('This document is damaged and cannot be opened.');
}

function BuiltIn({ file }: { file: OpenedFile }) {
  const [state, set] = useState<{ html?: string; note?: string; error?: string }>({});
  useEffect(() => {
    const stop = new AbortController();
    render(file, stop.signal).then(
      (r) => !stop.signal.aborted && set(r),
      (e) => !stop.signal.aborted && set({ error: e instanceof PreviewError ? e.message : 'This document is damaged and cannot be opened.' }),
    );
    return () => stop.abort();
  }, [file]);
  if (state.error) return <Fallback file={file} message={state.error} />;
  if (!state.html) return <Loading label="Preparing preview…" />;
  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5 border-b border-ink-line bg-white px-3 py-1.5 text-xs text-ink-muted">
        <Info className="h-3.5 w-3.5 shrink-0" /> {state.note}
      </div>
      {/* No scripts, no forms, no access to the CRM: the document cannot do anything but be read. */}
      <iframe title={file.name} sandbox="allow-popups allow-popups-to-escape-sandbox" srcDoc={state.html} className="min-h-0 w-full flex-1 border-0" />
    </>
  );
}
