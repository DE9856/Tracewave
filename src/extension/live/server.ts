import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { TRACER_PROTOCOL_VERSION, isTracerHello } from '../../core/live-session';
import { NdjsonSplitter } from '../../core/ndjson';
import { log } from '../log';

const HELLO_TIMEOUT_MS = 30_000;

export interface LiveServerEvents {
  onMessage(message: unknown): void;
  /** The tracer disconnected (or never connected and the server was closed). */
  onClose(): void;
}

/**
 * Receives one tracer's NDJSON stream on 127.0.0.1. The first line must be a hello carrying the
 * run's random token; anything else, a second connection, or a line over 1 MiB is dropped.
 */
export class LiveServer {
  readonly token = randomBytes(32).toString('hex');
  private server: Server | undefined;
  private socket: Socket | undefined;
  private closed = false;

  constructor(private readonly events: LiveServerEvents) {}

  /** Starts listening and returns the port. */
  async listen(): Promise<number> {
    const server = createServer((socket) => this.accept(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    return (server.address() as AddressInfo).port;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.socket?.destroy();
    this.server?.close();
    this.events.onClose();
  }

  private accept(socket: Socket): void {
    if (this.socket || this.closed) {
      log.warn('Live mode: refused a second connection');
      socket.destroy();
      return;
    }
    let authenticated = false;
    const splitter = new NdjsonSplitter();
    const decoder = new StringDecoder('utf8');
    const timer = setTimeout(() => {
      if (!authenticated) {
        log.warn('Live mode: no hello from the tracer in time');
        socket.destroy();
      }
    }, HELLO_TIMEOUT_MS);

    socket.on('data', (chunk: Buffer) => {
      let messages: unknown[];
      try {
        messages = splitter.push(decoder.write(chunk));
      } catch (error) {
        log.warn(`Live mode: ${String(error)}; dropping the connection`);
        socket.destroy();
        return;
      }
      for (const message of messages) {
        if (!authenticated) {
          if (!this.isValidHello(message)) {
            log.warn('Live mode: rejected a connection without the right token');
            socket.destroy();
            return;
          }
          authenticated = true;
          this.socket = socket;
          clearTimeout(timer);
        }
        this.events.onMessage(message);
      }
    });
    socket.on('error', (error) => log.debug(`Live mode socket: ${error.message}`));
    socket.on('close', () => {
      clearTimeout(timer);
      if (this.socket === socket) this.close();
    });
  }

  private isValidHello(message: unknown): boolean {
    if (!isTracerHello(message)) return false;
    if (message.v !== TRACER_PROTOCOL_VERSION) {
      log.warn(`Live mode: tracer protocol ${message.v}, expected ${TRACER_PROTOCOL_VERSION}`);
      return false;
    }
    const given = Buffer.from(message.token);
    const expected = Buffer.from(this.token);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}
