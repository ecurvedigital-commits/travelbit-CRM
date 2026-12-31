/**
 * The one file viewer of the CRM. `useFileViewer().open(files, index)` works from any page;
 * the viewer itself is loaded the first time somebody opens a file.
 */
import { createContext, lazy, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { FileItem } from './types';

const FilePreviewModal = lazy(() => import('./FilePreviewModal'));

interface ViewerApi {
  open: (files: FileItem | FileItem[], index?: number) => void;
}
const Ctx = createContext<ViewerApi>({ open: () => undefined });
export const useFileViewer = () => useContext(Ctx);

export function FileViewerProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ files: FileItem[]; index: number } | null>(null);
  const open = useCallback<ViewerApi['open']>((files, index = 0) => setState({ files: Array.isArray(files) ? files : [files], index }), []);
  const api = useMemo(() => ({ open }), [open]);
  return (
    <Ctx.Provider value={api}>
      {children}
      {state && (
        <Suspense fallback={<div className="fixed inset-0 z-[70] bg-navy/60" />}>
          <FilePreviewModal files={state.files} index={state.index} onIndex={(index) => setState((s) => s && { ...s, index })} onClose={() => setState(null)} />
        </Suspense>
      )}
    </Ctx.Provider>
  );
}
