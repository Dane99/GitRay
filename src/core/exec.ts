/**
 * Runs git.
 *
 * Arguments are always an array and never pass through a shell, so nothing a remote
 * repository gets to name can be read as shell syntax. And nothing here may ever prompt:
 * GitRay runs on a timer, and a credential dialog on a timer is worse than a missing mark.
 */

import { spawn } from 'node:child_process';

export interface RunOptions {
  /** Sent to git's standard input. */
  input?: string;
  /** Receives output as it arrives, instead of it being collected and returned. */
  onText?: (text: string) => void;
  /** Exit codes, besides 0, that are answers rather than failures. */
  ok?: readonly number[];
  /** Talks to a remote: given minutes rather than seconds, and not counted as local work. */
  network?: boolean;
}

export class GitError extends Error {
  constructor(
    args: readonly string[],
    readonly stderr: string
  ) {
    super(`git ${args.join(' ').slice(0, 200)} failed: ${stderr.trim().split('\n')[0]}`);
    this.name = 'GitError';
  }
}

const LOCAL_TIMEOUT_MS = 60_000;
/** The first fetch of a large repository's pull requests can take a while on a slow line. */
const NETWORK_TIMEOUT_MS = 5 * 60_000;

/**
 * Local git processes allowed at once. Starting one holds the thread every extension
 * shares for a millisecond or two, so a burst is spread out rather than started together.
 */
const MAX_RUNNING = 6;
let running = 0;
const waiting: (() => void)[] = [];

export async function runGit(
  cwd: string,
  args: readonly string[],
  options: RunOptions = {}
): Promise<string> {
  if (options.network) return start(cwd, args, options);

  if (running < MAX_RUNNING) running++;
  // Whoever finishes hands its place straight over, so the count stays right.
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await start(cwd, args, options);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function start(cwd: string, args: readonly string[], options: RunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env: gitEnv(), windowsHide: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill();
      },
      options.network ? NETWORK_TIMEOUT_MS : LOCAL_TIMEOUT_MS
    );

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', options.onText ?? ((text: string) => (stdout += text)));
    child.stderr.on('data', (text: string) => {
      if (stderr.length < 10_000) stderr += text;
    });
    // Git may exit without reading everything it was sent; its exit code is what counts.
    child.stdin.on('error', () => {});
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new GitError(args, error.message));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new GitError(args, 'timed out'));
      else if (code === 0 || options.ok?.includes(code ?? -1)) resolve(stdout);
      else reject(new GitError(args, stderr || `exit code ${code}`));
    });
    child.stdin.end(options.input);
  });
}

let cachedEnv: NodeJS.ProcessEnv | undefined;

/** Built once: copying the environment for every process adds up, on Windows especially. */
function gitEnv(): NodeJS.ProcessEnv {
  cachedEnv ??= {
    ...process.env,
    // Never prompt, in a terminal, through a credential manager's window, or through ssh.
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    SSH_ASKPASS_REQUIRE: 'never',
    // Reading must not take the index lock out from under the user's own git commands.
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    // One error message is recognised by its text; see Git.fetch.
    LC_ALL: 'en_US.UTF-8',
    LANG: 'en_US.UTF-8'
  };
  return cachedEnv;
}
