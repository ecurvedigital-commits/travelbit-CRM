/** Virus check of uploads by a ClamAV daemon (clamd), used when CLAMAV_HOST is set. */
import net from 'net';
import fs from 'fs';
import { Readable } from 'stream';
import { env } from '../../config/env';
import { HttpError } from '../../lib/http';
import { logger } from '../../lib/logger';

/** clamd's INSTREAM protocol: length-prefixed chunks, a zero length, then one line of verdict. */
function ask(content: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: env.CLAMAV_HOST, port: env.CLAMAV_PORT });
    let reply = '';
    const fail = (e: Error) => {
      content.destroy();
      sock.destroy();
      reject(e);
    };
    sock.setTimeout(60_000, () => fail(new Error('clamd timed out')));
    sock.on('error', fail);
    sock.on('data', (d) => (reply += d.toString()));
    sock.on('close', () => resolve(reply.replace(/\0/g, '').trim()));
    sock.on('connect', async () => {
      try {
        const write = (b: Buffer) => new Promise<void>((ok, no) => sock.write(b, (e) => (e ? no(e) : ok())));
        await write(Buffer.from('zINSTREAM\0'));
        for await (const chunk of content) {
          const b = Buffer.from(chunk as Buffer);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(b.length);
          await write(Buffer.concat([len, b]));
        }
        await write(Buffer.alloc(4));
      } catch (e) {
        fail(e as Error);
      }
    });
  });
}

/** Throws when the file is infected, or when the configured scanner cannot answer: unchecked files are not stored. */
export async function assertClean(file: string | Buffer, name: string) {
  if (!env.CLAMAV_HOST) return;
  let verdict: string;
  try {
    verdict = await ask(typeof file === 'string' ? fs.createReadStream(file) : Readable.from([file]));
  } catch (e) {
    logger.error({ err: e }, 'virus scanner unreachable');
    throw new HttpError(503, 'The virus scanner is not reachable, so the file was not saved. Try again in a few minutes.');
  }
  if (/FOUND$/.test(verdict)) {
    logger.warn({ verdict }, 'infected upload refused');
    throw new HttpError(422, `"${name}" was refused: the virus scanner found a threat in it`);
  }
  if (!/OK$/.test(verdict)) {
    logger.error({ verdict }, 'unexpected virus scanner answer');
    throw new HttpError(503, 'The virus scanner could not check this file, so it was not saved');
  }
}
