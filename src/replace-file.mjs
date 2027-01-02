import { rename } from 'node:fs/promises';

/** Puts a file that was just written in the place of another. Windows refuses
 *  that for a moment while a virus scanner or a reader holds on to either. */
export async function replaceFile(from, to) {
  for (let wait = 10; ; wait *= 2) {
    try { return await rename(from, to); }
    catch (error) { if (wait > 160 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error; }
    await new Promise(done => setTimeout(done, wait));
  }
}
