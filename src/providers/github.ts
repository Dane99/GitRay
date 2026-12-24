/**
 * What GitRay asks GitHub: which pull requests are open, and where the mainline is.
 *
 * One request per refresh, made with the session the editor already holds. The token is
 * borrowed for the length of that request and never stored, and nothing about your code is
 * in it. Which files a pull request touches is left out on purpose: git answers that from
 * the fetched branch, completely, and asking GitHub made the request several times slower.
 */

import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import type { PullRequest } from '../core/types.js';
import { GITHUB_HOST, hostOf, type RemoteRepository } from './remote.js';

export interface Listing {
  /** Every open pull request, drafts included, most recently updated first. */
  pullRequests: PullRequest[];
  /** The mainline as GitHub has it. Undefined when the branch asked for does not exist. */
  mainline?: { branch: string; tip: string };
  /** Who you are to GitHub. */
  viewer?: string;
}

export class GitHubError extends Error {
  constructor(
    /** `unreachable` may fix itself; the others need somebody to do something. */
    readonly kind: 'signed-out' | 'refused' | 'unreachable',
    message: string
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 30_000;

/**
 * GitHub has no narrower permission that covers a private repository's pull requests.
 */
const SCOPES = ['repo'];

/** A token GitHub has turned down, so it is not sent again every minute. */
let rejected: string | undefined;

// --- Signing in --------------------------------------------------------------------------

/** The editor's sign-in for a host. Enterprise servers need `github-enterprise.uri` set. */
function providerFor(host: string): string | undefined {
  if (host === GITHUB_HOST) return 'github';
  const server = vscode.workspace.getConfiguration('github-enterprise').get<string>('uri');
  return server && hostOf(server) === host ? 'github-enterprise' : undefined;
}

/** Only ever looks for a session that already exists: a timer must not open a dialog. */
async function tokenFor(host: string): Promise<string> {
  const provider = providerFor(host);
  if (!provider) {
    throw new GitHubError(
      'refused',
      `Your editor has no account for ${host}. Set \`github-enterprise.uri\` to \`https://${host}\` and sign in to GitHub Enterprise.`
    );
  }
  const session = await vscode.authentication.getSession(provider, SCOPES, { silent: true });
  if (!session) throw new GitHubError('signed-out', 'Sign in to GitHub to see open pull requests.');
  if (session.accessToken === rejected) throw rejectedSession();
  return session.accessToken;
}

const rejectedSession = (): GitHubError =>
  new GitHubError('signed-out', 'GitHub rejected your session. Sign in again to see open pull requests.');

/** Ask the user to sign in. Only for a command they invoked. */
export async function signIn(host: string): Promise<boolean> {
  const provider = providerFor(host);
  if (!provider) return false;
  try {
    // A session GitHub has turned down would only be handed straight back.
    const how = rejected ? { forceNewSession: true } : { createIfNone: true };
    await vscode.authentication.getSession(provider, SCOPES, how);
    rejected = undefined;
    return true;
  } catch {
    // Closing the dialog is an answer, not a failure.
    return false;
  }
}

// --- The request -------------------------------------------------------------------------

/**
 * `branch` names the mainline to ask about; empty means the default one. A hundred pull
 * requests is one page, and ordering them on GitHub's side makes it the hundred that matter.
 */
const query = (branch: string): string => `
query GitRay($owner: String!, $name: String!${branch ? ', $branch: String!' : ''}) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    mainline: ${branch ? 'ref(qualifiedName: $branch)' : 'defaultBranchRef'} { name target { oid } }
    pullRequests(first: 100, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number title author { login } headRefName headRefOid baseRefName
        isDraft isCrossRepository updatedAt url
      }
    }
  }
}`;

interface Answer {
  data?: {
    viewer?: Login;
    repository?: {
      mainline?: { name: string; target: { oid: string } } | null;
      pullRequests: { nodes: ((Omit<PullRequest, 'author'> & { author: Login }) | null)[] };
    } | null;
  };
  errors?: { type?: string; message?: string }[];
}
/** Null for an account that has been deleted. */
type Login = { login: string } | null;

export async function listPullRequests(repo: RemoteRepository, branch: string): Promise<Listing> {
  const { host, owner, name } = repo;
  const variables = { owner, name, ...(branch ? { branch: `refs/heads/${branch}` } : {}) };
  const { data, errors } = await post(host, { query: query(branch), variables });

  const repository = data?.repository;
  if (!repository) {
    // GitHub does not say whether a repository is missing or merely off limits.
    if (errors?.[0]?.type === 'NOT_FOUND') {
      throw new GitHubError(
        'refused',
        `${owner}/${name} is not visible to your GitHub account. If it is private, sign in with an account that can see it.`
      );
    }
    const detail = errors?.[0]?.message ?? 'GitHub returned an empty response.';
    throw new GitHubError(errors?.[0]?.type === 'FORBIDDEN' ? 'refused' : 'unreachable', detail);
  }

  const { mainline, pullRequests } = repository;
  return {
    pullRequests: pullRequests.nodes
      .filter((node) => node !== null)
      .map((node) => ({ ...node, author: node.author?.login ?? 'ghost' })),
    mainline: mainline ? { branch: mainline.name, tip: mainline.target.oid } : undefined,
    viewer: data?.viewer?.login
  };
}

async function post(host: string, body: object): Promise<Answer> {
  const token = await tokenFor(host);
  const endpoint =
    host === GITHUB_HOST ? 'https://api.github.com/graphql' : `https://${host}/api/graphql`;

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'GitRay'
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
  } catch (error) {
    throw new GitHubError('unreachable', `GitHub is unreachable: ${reason(error)}`);
  }

  if (response.status === 401) {
    rejected = token;
    throw rejectedSession();
  }
  if (response.headers.get('x-ratelimit-remaining') === '0' && !response.ok) {
    throw new GitHubError('unreachable', 'GitHub’s rate limit is used up. GitRay will pick up again once it resets.');
  }
  if (!response.ok) {
    throw new GitHubError('unreachable', `GitHub answered with HTTP ${response.status}.`);
  }
  try {
    return (await response.json()) as Answer;
  } catch (error) {
    throw new GitHubError('unreachable', `GitHub’s answer could not be read: ${reason(error)}`);
  }
}

/** `fetch` reports every network failure as "fetch failed", with the useful part underneath. */
function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  if (error.name === 'TimeoutError') return 'the request timed out';
  return error.cause instanceof Error && error.cause.message ? error.cause.message : error.message;
}

// --- Links -------------------------------------------------------------------------------

export function pullRequestUrl({ host, owner, name }: RemoteRepository, number: number): string {
  return `https://${host}/${owner}/${name}/pull/${number}`;
}

/**
 * A pull request's changes, scrolled to one file. GitHub anchors each file by a hash of its
 * path as the pull request spells it.
 */
export function pullRequestFileUrl(url: string, path: string): string {
  return `${url}/files#diff-${createHash('sha256').update(path).digest('hex')}`;
}
