/**
 * Which remote the pull requests are on, and which GitHub repository that is.
 */

export interface RemoteRepository {
  /** Lower-cased, without a port, `www.`, or credentials. */
  host: string;
  owner: string;
  name: string;
}

export const GITHUB_HOST = 'github.com';

/**
 * `origin` is the obvious choice and the wrong one in a fork, where it is your own copy:
 * no pull requests, and a mainline as old as your last sync. `upstream` is what every fork
 * tutorial calls the real one, and a plain clone does not have it.
 */
const PREFERRED = ['upstream', 'github', 'origin'];

/**
 * The remote to fetch from.
 *
 * A configured name that does not exist gives nothing rather than a fallback: being told the
 * setting is wrong beats quietly watching some other repository.
 */
export function chooseRemote(
  remotes: ReadonlyMap<string, string>,
  configured: string
): { name: string; url: string } | undefined {
  const names = [...remotes.keys()];
  const name = configured || (PREFERRED.find((wanted) => remotes.has(wanted)) ?? names[0]);
  const url = remotes.get(name);
  return url === undefined ? undefined : { name, url };
}

/** The repository a remote URL names, or undefined when it does not name one. */
export function parseRemoteUrl(url: string): RemoteRepository | undefined {
  // Either a real URL, or the `git@github.com:owner/name.git` shorthand that is not one.
  const match =
    /^[a-z][a-z0-9+.-]*:\/\/([^/]+)\/(.+)$/i.exec(url.trim()) ??
    /^([^/:]+):(?!\/)(.+)$/.exec(url.trim());
  if (!match) return undefined;

  // The last two segments: an Enterprise server can sit under a path of its own.
  const [owner, name] = match[2]
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split('/')
    .slice(-2);
  const valid = /^[\w.-]+$/;
  if (!owner || !name || !valid.test(owner) || !valid.test(name)) return undefined;
  return { host: normalizeHost(match[1]), owner, name };
}

/** The host a server address names, spelled the way `parseRemoteUrl` spells one. */
export function hostOf(url: string): string | undefined {
  const authority = url.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0];
  return authority ? normalizeHost(authority) : undefined;
}

function normalizeHost(authority: string): string {
  const host = authority
    // Credentials belong to the connection. They must not end up in a log or a comparison.
    .slice(authority.lastIndexOf('@') + 1)
    .replace(/:\d+$/, '')
    .toLowerCase()
    .replace(/^www\./, '');
  // GitHub's SSH-over-HTTPS-port endpoint: the same repositories through another door.
  return host === 'ssh.github.com' ? GITHUB_HOST : host;
}
