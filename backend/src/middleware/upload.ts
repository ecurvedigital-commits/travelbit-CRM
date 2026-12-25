import multer from 'multer';
import { badRequest } from '../lib/http';

const ALLOWED = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const BLOCKED_EXT = /\.(exe|bat|cmd|msi|sh|ps1|vbs|js|mjs|cjs|dll|scr)$/i;

/** Files are kept in memory, then encrypted (ID proofs) and written by the documents service. */
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED.includes(file.mimetype)) cb(null, true);
    else cb(badRequest('Only PDF, JPG, PNG or WEBP files are allowed'));
  },
});

/** Chat attachments: any document, image, video or audio up to 25 MB. */
const chatFiles = (files: number) => multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files },
  fileFilter: (_req, file, cb) => {
    if (BLOCKED_EXT.test(file.originalname)) cb(badRequest('Executable files are not allowed'));
    else cb(null, true);
  },
});
export const chatUpload = chatFiles(1);
/** Files sent with a follow-up. */
export const followUpUpload = chatFiles(5);
