import multer from 'multer';
import { badRequest } from '../lib/http';

const ALLOWED = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

/** Files are kept in memory, then encrypted (ID proofs) and written by the documents service. */
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED.includes(file.mimetype)) cb(null, true);
    else cb(badRequest('Only PDF, JPG, PNG or WEBP files are allowed'));
  },
});
