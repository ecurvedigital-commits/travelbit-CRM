import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { env } from '../config/env';
import { badRequest } from '../lib/http';
import { cleanName, utf8Name } from '../services/files/types';

const BLOCKED_EXT = /\.(exe|bat|cmd|msi|sh|ps1|vbs|js|mjs|cjs|dll|scr)$/i;

/** Documents go to a private folder on disk first (large files stay out of memory); the route checks and moves them. */
export const documentUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      const dir = path.resolve(env.UPLOAD_DIR, 'incoming');
      fs.mkdir(dir, { recursive: true }, (e) => cb(e, dir));
    },
    filename: (_req, _file, cb) => cb(null, crypto.randomUUID()),
  }),
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    file.originalname = cleanName(utf8Name(file.originalname));
    cb(null, true);
  },
});

/** Chat attachments: any document, image, video or audio up to 25 MB. */
const chatFiles = (files: number) => multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files },
  fileFilter: (_req, file, cb) => {
    file.originalname = cleanName(utf8Name(file.originalname));
    if (BLOCKED_EXT.test(file.originalname)) cb(badRequest('Executable files are not allowed'));
    else cb(null, true);
  },
});
export const chatUpload = chatFiles(1);
/** Files sent with a follow-up. */
export const followUpUpload = chatFiles(5);
