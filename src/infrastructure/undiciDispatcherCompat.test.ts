import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent } from 'undici';

/**
 * LlamaServerClient and OllamaCodeClient pass an undici Agent from the `undici`
 * package to the runtime's built-in fetch. That only works while the package is
 * on a major version the built-in fetch understands; undici 8 broke it
 * ("invalid onRequestStart method"). This guards against upgrading past it.
 */
describe('undici dispatcher with the built-in fetch', () => {
  let server: Server;
  let url: string;

  beforeAll(async () => {
    server = createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('accepts an Agent from the undici package as its dispatcher', async () => {
    const dispatcher = new Agent({ bodyTimeout: 0, headersTimeout: 0 });
    // @ts-expect-error -- dispatcher is valid for Node's fetch but not in the DOM types
    const resp = await fetch(url, { dispatcher });
    expect(await resp.text()).toBe('ok');
    await dispatcher.close();
  });
});
