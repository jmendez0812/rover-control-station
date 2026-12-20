/**
 * Camera client against a real local HTTP server (real sockets, real timers).
 * Frames are minimal SOI…EOI byte sequences: the client only frames JPEGs, it does not decode them.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { CameraClient } from '../../src/main/camera/cameraClient';

const fakeJpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, n & 0xff), Buffer.from([0xff, 0xd9])]);

let server: http.Server | null = null;
let client: CameraClient | null = null;

afterEach(async () => {
  client?.stop();
  client = null;
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((r) => server!.close(() => r()));
  }
  server = null;
});

async function serve(handler: http.RequestListener): Promise<string> {
  server = http.createServer(handler);
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function waitFor(pred: () => boolean, timeoutMs = 4000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const iv = setInterval(() => {
      if (pred()) {
        clearInterval(iv);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(iv);
        reject(new Error('timeout waiting for condition'));
      }
    }, 20);
  });
}

function mjpegHandler(opts: { frames?: number; intervalMs?: number; splitWrites?: boolean } = {}): http.RequestListener {
  return (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace;boundary=123456789000000000000987654321' });
    let i = 0;
    const iv = setInterval(() => {
      if (opts.frames !== undefined && i >= opts.frames) return; // stop sending but keep the socket open (stall)
      const jpg = fakeJpeg(i++);
      const head = Buffer.from(`--123456789000000000000987654321\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpg.length}\r\n\r\n`);
      const part = Buffer.concat([head, jpg, Buffer.from('\r\n')]);
      if (opts.splitWrites) {
        // Deliver each part in awkward fragments to exercise reassembly, including a split marker.
        res.write(part.subarray(0, head.length + 1));
        res.write(part.subarray(head.length + 1, head.length + 120));
        res.write(part.subarray(head.length + 120));
      } else res.write(part);
    }, opts.intervalMs ?? 40);
    res.on('close', () => clearInterval(iv));
  };
}

describe('MJPEG stream', () => {
  it('extracts frames, measures FPS and reports streaming', async () => {
    const base = await serve(mjpegHandler({ splitWrites: true }));
    const frames: Buffer[] = [];
    client = new CameraClient({ url: `${base}/stream`, mode: 'mjpeg', snapshotIntervalMs: 250, autoReconnect: false });
    client.on('frame', (f) => frames.push(f));
    client.start();
    await waitFor(() => frames.length >= 10);
    expect(client.status.phase).toBe('streaming');
    expect(client.status.contentType).toMatch(/multipart\/x-mixed-replace/);
    expect(client.status.measuredFps).toBeGreaterThan(5);
    for (const f of frames) {
      expect(f[0]).toBe(0xff);
      expect(f[1]).toBe(0xd8);
      expect(f[f.length - 2]).toBe(0xff);
      expect(f[f.length - 1]).toBe(0xd9);
      expect(f.length).toBe(206);
    }
  });

  it('detects a stalled stream', async () => {
    const base = await serve(mjpegHandler({ frames: 3 }));
    client = new CameraClient({ url: base, mode: 'mjpeg', snapshotIntervalMs: 250, autoReconnect: false, stallMs: 400, deadMs: 5000 });
    client.start();
    await waitFor(() => client!.status.phase === 'stalled');
    expect(client.status.frameCount).toBe(3);
  });

  it('gives a useful error when the endpoint serves single images', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(fakeJpeg(1));
    });
    client = new CameraClient({ url: base, mode: 'mjpeg', snapshotIntervalMs: 250, autoReconnect: true });
    client.start();
    await waitFor(() => client!.status.phase === 'error');
    expect(client.status.error).toMatch(/Snapshot/);
  });

  it('reports HTTP errors and retries a bounded number of times', async () => {
    let hits = 0;
    const base = await serve((_req, res) => {
      hits++;
      res.writeHead(404);
      res.end();
    });
    client = new CameraClient({ url: base, mode: 'mjpeg', snapshotIntervalMs: 250, autoReconnect: true, maxReconnectAttempts: 1 });
    client.start();
    await waitFor(() => client!.status.phase === 'error', 5000);
    expect(client.status.error).toMatch(/HTTP 404.*Gave up after 1/);
    expect(hits).toBe(2);
  });

  it('refuses authentication-protected endpoints without retrying', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(401);
      res.end();
    });
    client = new CameraClient({ url: base, mode: 'mjpeg', snapshotIntervalMs: 250, autoReconnect: true });
    client.start();
    await waitFor(() => client!.status.phase === 'error');
    expect(client.status.error).toMatch(/authentication/);
  });

  it('reports an unreachable camera', async () => {
    const base = await serve(() => {});
    const url = base;
    server!.close();
    server = null;
    client = new CameraClient({ url, mode: 'mjpeg', snapshotIntervalMs: 250, autoReconnect: false });
    client.start();
    await waitFor(() => client!.status.phase === 'error');
    expect(client.status.error).toMatch(/Cannot reach camera/);
  });

  it('bounds memory when a stream never closes a frame', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace;boundary=x' });
      res.write(Buffer.from([0xff, 0xd8]));
      const chunk = Buffer.alloc(64 * 1024, 0x11);
      const iv = setInterval(() => res.write(chunk), 5);
      res.on('close', () => clearInterval(iv));
    });
    client = new CameraClient({ url: base, mode: 'mjpeg', snapshotIntervalMs: 250, autoReconnect: false, maxFrameBytes: 300_000 });
    client.start();
    await waitFor(() => client!.status.phase === 'error');
    expect(client.status.error).toMatch(/maximum size/);
  });

  it('stop() closes the connection and stops emitting', async () => {
    let closed = false;
    const base = await serve((req, res) => {
      mjpegHandler()(req, res);
      res.on('close', () => (closed = true));
    });
    let frames = 0;
    client = new CameraClient({ url: base, mode: 'mjpeg', snapshotIntervalMs: 250, autoReconnect: true });
    client.on('frame', () => frames++);
    client.start();
    await waitFor(() => frames > 2);
    client.stop();
    const at = frames;
    await waitFor(() => closed);
    await new Promise((r) => setTimeout(r, 150));
    expect(frames).toBe(at);
    expect(client.status.phase).toBe('idle');
  });
});

describe('snapshot mode', () => {
  it('polls single JPEG images', async () => {
    let n = 0;
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(fakeJpeg(n++));
    });
    let frames = 0;
    client = new CameraClient({ url: `${base}/capture`, mode: 'snapshot', snapshotIntervalMs: 100, autoReconnect: false });
    client.on('frame', () => frames++);
    client.start();
    await waitFor(() => frames >= 4);
    expect(client.status.phase).toBe('streaming');
  });

  it('rejects a non-JPEG body', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end('<html>not an image</html>');
    });
    client = new CameraClient({ url: base, mode: 'snapshot', snapshotIntervalMs: 100, autoReconnect: false });
    client.start();
    await waitFor(() => client!.status.phase === 'error');
    expect(client.status.error).toMatch(/not a JPEG/);
  });
});
