// Splits a text stream into newline-delimited JSON values (the tracer's wire format).
// Accepts \n and \r\n, and refuses lines longer than `maxLine` characters.

export class LineTooLongError extends Error {
  constructor(readonly limit: number) {
    super(`NDJSON line longer than ${limit} characters`);
  }
}

export class NdjsonSplitter {
  private buffer = '';

  constructor(private readonly maxLine = 1024 * 1024) {}

  /**
   * Parses every complete line in `chunk` (plus what was buffered). Lines that aren't valid
   * JSON are skipped. Throws LineTooLongError when a line exceeds the limit.
   */
  push(chunk: string): unknown[] {
    this.buffer += chunk;
    const values: unknown[] = [];
    let start = 0;
    for (;;) {
      const end = this.buffer.indexOf('\n', start);
      if (end < 0) break;
      if (end - start > this.maxLine) throw new LineTooLongError(this.maxLine);
      const line = this.buffer.slice(start, end).trim();
      start = end + 1;
      if (line === '') continue;
      try {
        values.push(JSON.parse(line) as unknown);
      } catch {
        // A malformed line: skip it, keep the stream going.
      }
    }
    this.buffer = this.buffer.slice(start);
    if (this.buffer.length > this.maxLine) throw new LineTooLongError(this.maxLine);
    return values;
  }
}
