import type { IncomingMessage, ServerResponse } from 'node:http';
import { app } from '../src/server.js';

let ready: Promise<void> | undefined;

async function ensureReady(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      try {
        await app.ready();
      } catch (err) {
        ready = undefined;
        throw err;
      }
    })();
  }
  await ready;
}

/**
 * Vercel Serverless Function entrypoint wrapping the Fastify application.
 * Waits for response completion so streaming/async responses are not frozen early.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await ensureReady();

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      res.off('finish', onDone);
      res.off('close', onDone);
      res.off('error', onError);
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    res.once('finish', onDone);
    res.once('close', onDone);
    res.once('error', onError);
    app.server.emit('request', req, res);
  });
}
