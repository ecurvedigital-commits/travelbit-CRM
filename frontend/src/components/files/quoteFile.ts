import type { FileItem } from './types';

/** An uploaded quotation opens as the original file; one made in the builder as the PDF the API generates. */
export const quoteFile = (q: { id: string; code: string; version: number; itinerary?: unknown }): FileItem => {
  const up = (q.itinerary as { uploadedFile?: { filename: string } } | null)?.uploadedFile;
  return up ? { name: up.filename, fileRef: `quote:${q.id}` } : { name: `${q.code}-v${q.version}.pdf`, apiPath: `/quotations/${q.id}/file` };
};
