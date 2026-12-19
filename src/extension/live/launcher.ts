import { spawn, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import * as vscode from 'vscode';
import { log } from '../log';
import type { PythonCommand } from './python-env';

export interface LaunchOptions {
  python: PythonCommand;
  /** Arguments after the interpreter's own, e.g. ['-m', 'tracewave_tracer', 'main.py']. */
  args: string[];
  cwd: string;
  env: Record<string, string>;
  title: string;
}

/**
 * A child process shown in a terminal (Pseudoterminal): output is printed, typed lines go to
 * its stdin, Ctrl+C or Stop kills the whole process tree. The terminal stays open after exit.
 */
export class LiveProcess implements vscode.Disposable {
  private readonly writeEmitter = new vscode.EventEmitter<string>();
  private readonly exited = new vscode.EventEmitter<number | undefined>();
  private child: ChildProcess | undefined;
  private terminal: vscode.Terminal | undefined;
  private input = '';
  private running = false;
  private killTimer: ReturnType<typeof setTimeout> | undefined;
  /** Everything printed, for the integration tests (capped). */
  output = '';

  /** Fires once with the exit code (undefined when killed by a signal or failed to start). */
  readonly onExit = this.exited.event;

  constructor(private readonly options: LaunchOptions) {}

  /** Opens the terminal; the process starts when the terminal is ready. */
  start(): void {
    const pty: vscode.Pseudoterminal = {
      onDidWrite: this.writeEmitter.event,
      open: () => this.spawn(),
      close: () => this.stop(),
      handleInput: (data) => this.handleInput(data),
    };
    this.terminal = vscode.window.createTerminal({ name: this.options.title, pty });
    this.terminal.show(true);
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Kills the process and everything it started. */
  stop(): void {
    const child = this.child;
    if (!child || !this.running || child.pid === undefined) return;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on(
        'error',
        (error) => log.warn(`taskkill failed: ${error.message}`),
      );
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM'); // the process group (spawned detached)
      } catch {
        child.kill('SIGTERM');
      }
      this.killTimer = setTimeout(() => {
        try {
          if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      }, 2000);
    }
  }

  dispose(): void {
    this.stop();
    this.writeEmitter.dispose();
    this.exited.dispose();
  }

  private spawn(): void {
    const { python, args, cwd, env, title } = this.options;
    this.print(`\x1b[2m[Tracewave] ${title}\x1b[0m\r\n`);
    const child = spawn(python.command, [...python.args, ...args], {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      // Own process group on POSIX, so Stop can kill the whole tree.
      detached: process.platform !== 'win32',
    });
    this.child = child;
    this.running = true;
    const out = new StringDecoder('utf8');
    const err = new StringDecoder('utf8');
    child.stdout?.on('data', (chunk: Buffer) => this.print(out.write(chunk)));
    child.stderr?.on('data', (chunk: Buffer) => this.print(err.write(chunk)));
    child.on('error', (error) => {
      this.print(`\r\n[Tracewave] Could not start ${python.command}: ${error.message}\r\n`);
      this.finish(undefined);
    });
    child.on('close', (code) => {
      this.print(out.end() + err.end());
      this.print(`\r\n\x1b[2m[Tracewave] Process exited with code ${code ?? 'unknown'}\x1b[0m\r\n`);
      this.finish(code ?? undefined);
    });
  }

  private finish(code: number | undefined): void {
    if (!this.running) return;
    this.running = false;
    clearTimeout(this.killTimer);
    this.exited.fire(code);
  }

  private print(text: string): void {
    if (text === '') return;
    if (this.output.length < 1_000_000) this.output += text;
    this.writeEmitter.fire(text.replace(/\r?\n/g, '\r\n'));
  }

  /** A minimal line editor: echo, backspace, Enter sends the line, Ctrl+C stops. */
  private handleInput(data: string): void {
    if (!this.running) return;
    for (const ch of data) {
      if (ch === '\x03') {
        this.writeEmitter.fire('^C\r\n');
        this.stop();
        return;
      }
      if (ch === '\r') {
        this.writeEmitter.fire('\r\n');
        this.child?.stdin?.write(`${this.input}\n`);
        this.input = '';
      } else if (ch === '\x7f' || ch === '\b') {
        if (this.input.length > 0) {
          this.input = this.input.slice(0, -1);
          this.writeEmitter.fire('\b \b');
        }
      } else if (ch >= ' ') {
        this.input += ch;
        this.writeEmitter.fire(ch);
      }
    }
  }
}
