import { guessContentType, SAVE_FORMATS, withExtension, type FileAdapter } from '../types';

/** Files are kept inside the request (IndexedDB), so keep them small. */
const MAX_WEB_FILE_BYTES = 10 * 1024 * 1024;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Browser: hidden <input type="file"> for opening, Blob download for saving. */
export const webFileAdapter: FileAdapter = {
  openTextFiles(extensions) {
    return new Promise<Array<{ name: string; content: string }> | null>((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = true;
      input.accept = extensions.map((e) => `.${e}`).join(',');
      input.style.display = 'none';
      input.addEventListener('change', () => {
        const list = [...(input.files ?? [])];
        input.remove();
        if (!list.length) return resolve(null);
        Promise.all(list.map(async (f) => ({ name: f.name, content: await f.text() }))).then(resolve, reject);
      });
      input.addEventListener('cancel', () => {
        input.remove();
        resolve(null);
      });
      document.body.appendChild(input);
      input.click();
    });
  },
  async pickPaths() {
    // Browsers do not expose file paths.
    return null;
  },
  openTextFile(extensions) {
    return new Promise<string | null>((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = extensions.map((e) => `.${e}`).join(',');
      input.style.display = 'none';
      const done = () => input.remove();
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        done();
        if (!file) return resolve(null);
        file.text().then(resolve, reject);
      });
      input.addEventListener('cancel', () => {
        done();
        resolve(null);
      });
      document.body.appendChild(input);
      input.click();
    });
  },
  pickFile() {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.style.display = 'none';
      input.addEventListener('change', () => {
        const file = input.files?.[0];
        input.remove();
        if (!file) return resolve(null);
        if (file.size > MAX_WEB_FILE_BYTES) return reject(new Error(`${file.name} is larger than 10 MB (web limit)`));
        file.arrayBuffer().then(
          (buf) => resolve({ name: file.name, contentType: file.type || guessContentType(file.name), dataBase64: toBase64(buf) }),
          reject,
        );
      });
      input.addEventListener('cancel', () => {
        input.remove();
        resolve(null);
      });
      document.body.appendChild(input);
      input.click();
    });
  },
  async saveFile(defaultName, content, format) {
    const url = URL.createObjectURL(new Blob([content], { type: SAVE_FORMATS[format].mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = withExtension(defaultName, format);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  },
};
