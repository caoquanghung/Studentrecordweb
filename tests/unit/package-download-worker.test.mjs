import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../public/workers/package-download.js', import.meta.url), 'utf8');
const CHUNK = 65_536;

/** In-memory FileSystemSyncAccessHandle. */
class MemoryFile {
  constructor() { this.bytes = new Uint8Array(0); this.open = false; }
  createSyncAccessHandle() {
    if (this.open) {
      const error = new Error('locked');
      error.name = 'NoModificationAllowedError';
      return Promise.reject(error);
    }
    this.open = true;
    return Promise.resolve({
      getSize: () => this.bytes.length,
      read: (view, { at }) => {
        const part = this.bytes.subarray(at, at + view.length);
        view.set(part);
        return part.length;
      },
      write: (view, { at }) => {
        const end = at + view.length;
        if (end > this.bytes.length) {
          const grown = new Uint8Array(end);
          grown.set(this.bytes);
          this.bytes = grown;
        }
        this.bytes.set(view, at);
        return view.length;
      },
      truncate: (size) => { this.bytes = this.bytes.slice(0, size); },
      flush: () => {},
      close: () => { this.open = false; },
    });
  }
}

function memoryDirectory() {
  const entries = new Map();
  return {
    entries,
    async getDirectoryHandle(name) {
      if (!entries.has(name)) entries.set(name, memoryDirectory());
      return entries.get(name);
    },
    async getFileHandle(name) {
      if (!entries.has(name)) entries.set(name, new MemoryFile());
      return entries.get(name);
    },
  };
}

function digests(bytes, chunkSize = CHUNK) {
  const result = [];
  for (let start = 0; start < bytes.length; start += chunkSize) {
    result.push(createHash('sha256').update(bytes.subarray(start, start + chunkSize)).digest('hex'));
  }
  return result;
}

/** A response streaming `body` in pieces of `piece` bytes, optionally failing after `failAfter` bytes. */
function response(body, { status = 200, type = 'video/mp4', length = body.length, piece = 10_000, failAfter = Infinity } = {}) {
  let sent = 0;
  const headers = new Headers({ 'content-type': type });
  if (length !== null) headers.set('content-length', String(length));
  return {
    status,
    headers,
    body: new ReadableStream({
      pull(controller) {
        if (sent >= failAfter) { controller.error(new TypeError('network reset')); return; }
        if (sent >= body.length) { controller.close(); return; }
        const end = Math.min(body.length, sent + piece, failAfter);
        controller.enqueue(body.slice(sent, end));
        sent = end;
      },
    }),
  };
}

function setup(file, respond) {
  const root = memoryDirectory();
  const requests = [];
  const messages = [];
  const self = { postMessage: (message) => messages.push(message) };
  self.navigator = { storage: { getDirectory: async () => root } };
  const context = {
    self, navigator: self.navigator, crypto: globalThis.crypto, AbortController, Date, Math, Number, String,
    fetch: async (url, init) => {
      requests.push(init.headers.Range ?? null);
      return respond(requests.length, init.headers.Range ?? null);
    },
  };
  vm.runInNewContext(source, context);
  const job = {
    directoryName: 'p-test', fileName: '0-video.mp4', url: 'https://media.example/video.mp4',
    mimeType: 'video/mp4; codecs="avc1.640028"', sizeBytes: file.length, chunkSizeBytes: CHUNK,
    orderedChunkDigests: digests(file),
  };
  async function run(overrides = {}) {
    const id = messages.length + 1000;
    self.onmessage({ data: { type: 'download', id, job: { ...job, ...overrides } } });
    for (;;) {
      const result = messages.find((message) => message.id === id && (message.type === 'done' || message.type === 'error'));
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }
  const stored = () => root.entries.get('studentweb-packages').entries.get('p-test').entries.get('0-video.mp4');
  return { run, requests, stored, messages };
}

test('downloads, verifies every chunk and stores the exact bytes', async () => {
  const file = randomBytes(CHUNK * 3 + 1234);
  const worker = setup(file, () => response(file));
  const result = await worker.run();
  assert.equal(result.type, 'done');
  assert.deepEqual(worker.requests, [null]);
  assert.deepEqual(Buffer.from(worker.stored().bytes), file);
  const progress = worker.messages.filter((message) => message.type === 'progress');
  assert.equal(progress.at(-1).bytes, file.length);
});

test('an interrupted download keeps verified chunks and resumes with a range request', async () => {
  const file = randomBytes(CHUNK * 4);
  const worker = setup(file, (call, range) => {
    if (call === 1) return response(file, { failAfter: CHUNK * 2 + 500 });
    const start = Number(range.match(/bytes=(\d+)-/)[1]);
    return response(file.subarray(start), { status: 206, length: file.length - start });
  });
  const first = await worker.run();
  assert.equal(first.code, 'NETWORK');
  assert.equal(worker.stored().bytes.length, CHUNK * 2, 'partial chunk is dropped');
  const second = await worker.run();
  assert.equal(second.type, 'done');
  assert.deepEqual(worker.requests, [null, `bytes=${CHUNK * 2}-`]);
  assert.deepEqual(Buffer.from(worker.stored().bytes), file);
});

test('a resume re-hashes stored chunks and refetches from the first damaged one', async () => {
  const file = randomBytes(CHUNK * 3);
  const worker = setup(file, (call, range) => {
    if (call === 1) return response(file);
    const start = Number(range.match(/bytes=(\d+)-/)[1]);
    return response(file.subarray(start), { status: 206, length: file.length - start });
  });
  assert.equal((await worker.run()).type, 'done');
  worker.stored().bytes[CHUNK + 7] ^= 0xff;
  assert.equal((await worker.run()).type, 'done');
  assert.deepEqual(worker.requests, [null, `bytes=${CHUNK}-`]);
  assert.deepEqual(Buffer.from(worker.stored().bytes), file);
});

test('a complete verified file needs no request', async () => {
  const file = randomBytes(CHUNK + 10);
  const worker = setup(file, () => response(file));
  await worker.run();
  assert.equal((await worker.run()).type, 'done');
  assert.equal(worker.requests.length, 1);
});

test('a server that ignores the range restarts the file from byte 0', async () => {
  const file = randomBytes(CHUNK * 3);
  const worker = setup(file, (call) => (call === 1 ? response(file, { failAfter: CHUNK + 1 }) : response(file)));
  await worker.run();
  const result = await worker.run();
  assert.equal(result.type, 'done');
  assert.deepEqual(worker.requests, [null, `bytes=${CHUNK}-`]);
  assert.deepEqual(Buffer.from(worker.stored().bytes), file);
});

test('an HTML sign-in page answered with 200 is rejected, not stored', async () => {
  const file = randomBytes(CHUNK);
  const page = Buffer.from('<!doctype html><title>Sign in</title>');
  const worker = setup(file, () => response(page, { type: 'text/html; charset=utf-8' }));
  const result = await worker.run();
  assert.equal(result.code, 'RESPONSE_INVALID');
  assert.equal(worker.stored().bytes.length, 0);
});

test('HTTP errors map to retryable and permanent codes', async () => {
  const file = randomBytes(CHUNK);
  const quota = Buffer.from(JSON.stringify({ error: { errors: [{ reason: 'downloadQuotaExceeded' }] } }));
  for (const [status, body, code] of [
    [403, Buffer.alloc(0), 'RESPONSE_INVALID'], [404, Buffer.alloc(0), 'RESPONSE_INVALID'],
    [403, quota, 'RATE_LIMITED'], [429, Buffer.alloc(0), 'RATE_LIMITED'],
    [403, Buffer.from('<html>Sorry... your computer or network may be sending automated queries</html>'), 'RATE_LIMITED'], [503, Buffer.alloc(0), 'NETWORK'],
  ]) {
    const worker = setup(file, () => ({ ...response(body, { status, length: null, type: 'application/json' }), text: async () => body.toString() }));
    const result = await worker.run();
    assert.equal(result.code, code, `HTTP ${status}`);
    assert.equal(result.status, status);
  }
});

test('a corrupted chunk fails integrity and keeps only the verified prefix', async () => {
  const file = randomBytes(CHUNK * 3);
  const corrupted = Buffer.from(file);
  corrupted[CHUNK * 2 - 1] ^= 0x01;
  const worker = setup(file, () => response(corrupted));
  const result = await worker.run();
  assert.equal(result.code, 'INTEGRITY');
  assert.equal(worker.stored().bytes.length, CHUNK);
});

test('size mismatches are rejected from Content-Length or from extra bytes', async () => {
  const file = randomBytes(CHUNK * 2);
  const declared = setup(file, () => response(file, { length: file.length + 1 }));
  assert.equal((await declared.run()).code, 'RESPONSE_INVALID');
  const longer = Buffer.concat([file, Buffer.from('extra')]);
  const undeclared = setup(file, () => response(longer, { length: null }));
  assert.equal((await undeclared.run()).code, 'RESPONSE_INVALID');
});

test('a short body without Content-Length is a retryable network error', async () => {
  const file = randomBytes(CHUNK * 2);
  const worker = setup(file, () => response(file.subarray(0, CHUNK + 100), { length: null }));
  const result = await worker.run();
  assert.equal(result.code, 'NETWORK');
  assert.equal(worker.stored().bytes.length, CHUNK);
});
