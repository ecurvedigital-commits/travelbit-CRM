/**
 * The file viewer's API: one set of routes for every file in the CRM (documents, chat, email,
 * follow-up and quotation files). See services/files/resolve.ts for references and access rules.
 */
import { Router, type Request, type Response } from 'express';
import { pipeline } from 'stream/promises';
import { z } from 'zod';
import { ah, HttpError, unauthorized } from '../lib/http';
import { audit } from '../lib/audit';
import { env } from '../config/env';
import { logger } from '../lib/logger';
import { validate } from '../middleware/validate';
import { loadAuthUser } from '../middleware/auth';
import { LINK_TTL, readLink, signLink, type LinkUse } from '../services/files/links';
import { materialise, resolveFile, type ResolvedFile } from '../services/files/resolve';
import { cached, readHead, streamRange, type DiskFile } from '../services/files/store';
import { contentDisposition, detectType, sniff, type DetectedType } from '../services/files/types';
import { conversionFor, convert, imageAsPng, imageDamaged, imagePages, thumbnail } from '../services/files/convert';
import { extractEntry, listArchive } from '../services/files/archive';

const REF = z.string().max(120).regex(/^(doc|msg|followup|quote):[A-Za-z0-9_-]+(:\d{1,3})?$/, 'Unknown file');

const link = (req: Request, r: string, v: LinkUse, p?: string) => signLink({ u: req.user!.id, r, v, p });
async function load(req: Request, ref: string) {
  const file = await resolveFile(req, ref);
  const disk = await materialise(file);
  const head = await readHead(disk);
  return { file, disk, head, type: detectType(file.name, file.mime, head) };
}

/** ID proofs keep the audit entry they always had. */
const auditFile = (req: Request, f: ResolvedFile, action: 'FILE_PREVIEW' | 'FILE_DOWNLOAD', meta?: Record<string, unknown>) =>
  audit(req, f.sensitive && action === 'FILE_DOWNLOAD' ? 'DOWNLOAD_ID_PROOF' : action, f.audit.entity, f.audit.id, { name: f.name, ...meta });

const r = Router();

r.get('/limits', (_req, res) => void res.json({ maxUploadMb: env.MAX_UPLOAD_MB }));

/** Everything the viewer needs to show one file. */
r.post(
  '/open',
  validate(z.object({ ref: REF })),
  ah(async (req, res) => {
    const ref = req.body.ref as string;
    const { file, disk, head, type } = await load(req, ref);
    const kind = sniff(head);
    // Office saves password-protected .docx / .xlsx / .pptx in the old container format.
    const locked = ['docx', 'xlsx', 'pptx'].includes(type.ext) && kind === 'ole';
    const tiff = kind === 'tiff';
    const pages = tiff ? await imagePages(disk) : undefined;
    const damaged = ['png', 'jpg', 'gif', 'webp'].includes(kind ?? '') && (await imageDamaged(ref, disk));
    await auditFile(req, file, 'FILE_PREVIEW');
    res.json({
      ref,
      name: file.name,
      ...type,
      kind,
      size: disk.size,
      locked,
      pages,
      damaged,
      convert: locked || !disk.size ? null : conversionFor(type),
      expiresAt: Date.now() + LINK_TTL * 1000,
      urls: { view: link(req, ref, 'view'), download: link(req, ref, 'download'), ...(tiff ? { image: link(req, ref, 'image') } : {}) },
    });
  }),
);

/** Links for the thumbnails and players on a page, asked for in one go. Nothing is downloaded or converted here. */
r.post(
  '/links',
  validate(z.object({ refs: z.array(REF).min(1).max(100) })),
  ah(async (req, res) => {
    const one = async (ref: string) => {
      try {
        const f = await resolveFile(req, ref);
        const t = detectType(f.name, f.mime);
        return { ref, name: f.name, ...t, thumb: t.category === 'image' ? link(req, ref, 'thumb') : undefined, view: link(req, ref, 'view') };
      } catch (e) {
        if (e instanceof HttpError) return { ref, error: e.message };
        throw e;
      }
    };
    const refs = req.body.refs as string[];
    const files: Awaited<ReturnType<typeof one>>[] = [];
    for (let i = 0; i < refs.length; i += 10) files.push(...(await Promise.all(refs.slice(i, i + 10).map(one))));
    res.json({ files, expiresAt: Date.now() + LINK_TTL * 1000 });
  }),
);

/** Starts (or checks) the conversion to PDF or to a format every browser plays. 202 = ask again. */
r.post(
  '/convert',
  validate(z.object({ ref: REF })),
  ah(async (req, res) => {
    const { disk, type } = await load(req, req.body.ref);
    const to = conversionFor(type);
    if (!to) throw new HttpError(422, 'This server cannot convert this format');
    const s = await convert(req.body.ref, disk, type, to);
    if (s.status === 'failed') throw new HttpError(422, s.message);
    res.status(s.status === 'ready' ? 200 : 202).json(s.status === 'ready' ? { status: 'ready', url: link(req, req.body.ref, to) } : s);
  }),
);

r.post(
  '/archive',
  validate(z.object({ ref: REF })),
  ah(async (req, res) => {
    const { disk, type } = await load(req, req.body.ref);
    if (type.category !== 'archive') throw new HttpError(422, 'This file is not an archive');
    res.json(await listArchive(disk));
  }),
);

/** A link to download one file out of an archive. It is always sent as a download, never opened. */
r.post(
  '/archive/entry',
  validate(z.object({ ref: REF, path: z.string().min(1).max(1000) })),
  ah(async (req, res) => {
    await resolveFile(req, req.body.ref);
    res.json({ url: link(req, req.body.ref, 'entry', req.body.path) });
  }),
);

export default r;

// ── Content (no access token: the signed link identifies the user) ──
export const fileContentRouter = Router();

function headers(res: Response, type: string, disposition: 'inline' | 'attachment', name: string) {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', contentDisposition(disposition, name));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Opened on its own, an HTML or SVG file gets a sandbox without scripts and without the CRM's origin.
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
  res.setHeader('Referrer-Policy', 'no-referrer');
}

async function send(req: Request, res: Response, disk: DiskFile) {
  res.setHeader('Accept-Ranges', 'bytes');
  let start = 0;
  let end = disk.size - 1;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  if (range && (range[1] || range[2])) {
    if (range[1]) {
      start = Number(range[1]);
      if (range[2]) end = Math.min(end, Number(range[2]));
    } else start = Math.max(0, disk.size - Number(range[2]));
    if (start > end) {
      res.setHeader('Content-Range', `bytes */${disk.size}`);
      return res.status(416).end();
    }
    res.status(206).setHeader('Content-Range', `bytes ${start}-${end}/${disk.size}`);
  }
  res.setHeader('Content-Length', Math.max(0, end - start + 1));
  if (req.method === 'HEAD' || !disk.size) return res.end();
  try {
    await pipeline(await streamRange(disk, start, end), res);
  } catch (e) {
    // The browser stops a video or PDF request whenever it has enough.
    if ((e as { code?: string }).code !== 'ERR_STREAM_PREMATURE_CLOSE') logger.warn({ err: e }, 'file stream failed');
  }
}

const TEXT_SAFE = (t: DetectedType) => t.category === 'text' || t.ext === 'csv';

fileContentRouter.get(
  '/:token',
  ah(async (req, res) => {
    const l = readLink(req.params.token);
    const user = await loadAuthUser(l.u);
    if (!user) throw unauthorized('Account disabled');
    req.user = user;
    const { file, disk, type } = await load(req, l.r);
    res.setHeader('Cache-Control', file.sensitive ? 'private, no-store' : 'private, max-age=3600');
    const from = req.headers.range;
    const first = !from || /^bytes=0-/.test(from);

    if (l.v === 'entry') {
      const data = await extractEntry(disk, l.p!);
      const name = l.p!.split('/').pop() || 'file';
      await auditFile(req, file, 'FILE_DOWNLOAD', { entry: l.p });
      headers(res, 'application/octet-stream', 'attachment', name);
      res.setHeader('Content-Length', data.length);
      return res.end(data);
    }
    if (l.v === 'thumb') {
      const t = await thumbnail(l.r, disk);
      if (!t && type.category !== 'image') throw new HttpError(422, 'No thumbnail for this file');
      headers(res, t ? 'image/webp' : type.mime, 'inline', file.name);
      return send(req, res, t ?? disk);
    }
    if (l.v === 'image') {
      const page = Math.min(999, Math.max(0, Math.trunc(Number(req.query.page) || 0)));
      headers(res, 'image/png', 'inline', `${file.name}.png`);
      return send(req, res, await imageAsPng(l.r, disk, page));
    }
    if (l.v === 'pdf' || l.v === 'media') {
      const made = await cached(l.r, l.v, disk.encrypted);
      if (!made) throw new HttpError(410, 'This preview has expired. Open the file again.', undefined, 'LINK_EXPIRED');
      headers(res, l.v === 'pdf' ? 'application/pdf' : type.category === 'audio' ? 'audio/mp4' : 'video/mp4', 'inline', file.name);
      return send(req, res, made);
    }
    if (l.v === 'download' && first && req.method === 'GET') await auditFile(req, file, 'FILE_DOWNLOAD');
    // Source code and HTML go out as plain text, so that no browser ever runs them.
    headers(res, TEXT_SAFE(type) ? 'text/plain' : type.mime, l.v === 'download' ? 'attachment' : 'inline', file.name);
    return send(req, res, disk);
  }),
);
