import http from "node:http";

const RAW_CAP = 256 * 1024;

export type SseMessage = { id: string | undefined; event: string; data: string };

/** Minimal SSE client over a real socket (inject cannot stream). Parses the wire format by hand. */
export class SseClient {
  status = 0;
  headers: http.IncomingHttpHeaders = {};
  /** Messages with an `event:` field, in arrival order. */
  readonly messages: SseMessage[] = [];
  /** Comment lines (": hb"), without the leading ": ". */
  readonly comments: string[] = [];
  retry: number | undefined;
  /** Everything received, verbatim, up to 256 KiB (for exact wire-format assertions). */
  raw = "";
  /** Body of a non-200 response. */
  body = "";
  ended = false;
  private readonly waiters = new Set<() => void>();
  private parts: string[] = [];
  private lastChar = "";
  private req: http.ClientRequest | undefined;
  private res: http.IncomingMessage | undefined;

  static connect(options: {
    port: number;
    path: string;
    host: string;
    headers?: Record<string, string>;
  }): Promise<SseClient> {
    const client = new SseClient();
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: options.port,
          path: options.path,
          method: "GET",
          agent: false, // no keep-alive pooling: closing the client closes the socket
          headers: { host: options.host, ...options.headers },
        },
        (res) => {
          client.res = res;
          client.status = res.statusCode ?? 0;
          client.headers = res.headers;
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            if (client.status === 200) client.ingest(chunk);
            else client.body += chunk;
          });
          const end = () => {
            client.ended = true;
            client.notify();
          };
          res.on("end", end);
          res.on("close", end);
          res.on("error", end);
          resolve(client);
        },
      );
      client.req = req;
      req.on("error", (error) => {
        client.ended = true;
        client.notify();
        reject(error);
      });
      req.end();
    });
  }

  private ingest(chunk: string): void {
    if (this.raw.length < RAW_CAP) this.raw += chunk;
    // Avoid re-scanning/flattening a large partial message on every chunk (quadratic for big events).
    if (!(this.lastChar + chunk).includes("\n\n")) {
      this.parts.push(chunk);
      this.lastChar = chunk.slice(-1) || this.lastChar;
      this.notify();
      return;
    }
    let buffer = this.parts.join("") + chunk;
    this.parts = [];
    let index = buffer.indexOf("\n\n");
    while (index !== -1) {
      this.parseBlock(buffer.slice(0, index));
      buffer = buffer.slice(index + 2);
      index = buffer.indexOf("\n\n");
    }
    this.parts = buffer === "" ? [] : [buffer];
    this.lastChar = buffer.slice(-1);
    this.notify();
  }

  private parseBlock(block: string): void {
    let id: string | undefined;
    let event: string | undefined;
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) this.comments.push(line.slice(1).trimStart());
      else if (line.startsWith("id:")) id = line.slice(3).trimStart();
      else if (line.startsWith("event:")) event = line.slice(6).trimStart();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      else if (line.startsWith("retry:")) this.retry = Number(line.slice(6).trim());
    }
    if (event !== undefined) this.messages.push({ id, event, data: data.join("\n") });
  }

  private notify(): void {
    for (const wake of [...this.waiters]) wake();
  }

  private tail(): string {
    return `${this.messages.length} messages; raw tail ${JSON.stringify(this.raw.slice(-300))}`;
  }

  /** Resolves when `condition()` holds (checked on every chunk), rejects after `timeoutMs`. */
  async until(condition: () => boolean, what: string, timeoutMs = 4000): Promise<void> {
    if (condition()) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        reject(new Error(`timeout waiting for ${what}; received so far: ${this.tail()}`));
      }, timeoutMs);
      const check = () => {
        if (condition()) {
          clearTimeout(timer);
          this.waiters.delete(check);
          resolve();
        } else if (this.ended) {
          clearTimeout(timer);
          this.waiters.delete(check);
          reject(new Error(`stream ended while waiting for ${what}; received: ${this.tail()}`));
        }
      };
      this.waiters.add(check);
    });
  }

  untilMessages(count: number, timeoutMs?: number): Promise<void> {
    return this.until(() => this.messages.length >= count, `${count} messages`, timeoutMs);
  }

  untilEnded(timeoutMs?: number): Promise<void> {
    return this.until(() => this.ended, "stream end", timeoutMs).catch((error: unknown) => {
      if (this.ended) return;
      throw error;
    });
  }

  /** Domain events received so far, parsed. */
  domainEvents(): { seq: number; eventId: string; eventType: string }[] {
    return this.messages
      .filter((m) => m.event === "domain")
      .map((m) => JSON.parse(m.data) as { seq: number; eventId: string; eventType: string });
  }

  /** Stop reading from the socket (simulates a slow client); data piles up server-side. */
  pause(): void {
    this.res?.pause();
  }

  resume(): void {
    this.res?.resume();
  }

  close(): void {
    this.req?.destroy();
    this.ended = true;
  }
}
