import { Download, FileWarning } from 'lucide-react';
import type { OpenedFile } from './types';

/** Shown instead of a blank screen whenever a file cannot be previewed. */
export function Fallback({ file, message }: { file?: OpenedFile; message: string }) {
  return (
    <div className="m-auto flex max-w-md flex-col items-center gap-3 p-6 text-center" role="alert">
      <div className="grid h-14 w-14 place-items-center rounded-full bg-saffron-50 text-saffron-700">
        <FileWarning className="h-7 w-7" />
      </div>
      <div className="font-semibold text-ink">No preview available</div>
      <p className="text-sm text-ink-muted">{message}</p>
      {file && (
        <a className="btn-primary" href={file.urls.download} download={file.name}>
          <Download className="h-4 w-4" /> Download file
        </a>
      )}
    </div>
  );
}

/** The strip of buttons above a preview. */
export const toolbarClass = 'flex shrink-0 flex-wrap items-center gap-1.5 border-b border-ink-line bg-white px-3 py-1.5 text-xs';
