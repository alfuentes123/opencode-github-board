import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Plugin } from "@opencode/plugin";
import {
  GitHubBoardRpc,
  type BoardIssue,
  type BoardPr,
  type GetRepositoryUrlInput,
  type ListBoardInput,
  type ListBoardOutput,
} from "./rpc.ts";

const execFileAsync = promisify(execFile);

type RawLabel = string | { name?: string | null } | null | undefined;

type RawAuthor = { login?: string | null } | null | undefined;

interface RawIssue {
  number: number;
  title: string;
  state: string;
  url: string;
  issueType?: string | { name?: string | null } | null;
  labels?: RawLabel[] | null;
  author?: RawAuthor;
  body?: string | null;
  updatedAt: string;
}

interface RawPr {
  number: number;
  title: string;
  state: string;
  url: string;
  headRefName: string;
  baseRefName: string;
  isDraft: boolean;
  labels?: RawLabel[] | null;
  author?: RawAuthor;
  body?: string | null;
  updatedAt: string;
}

async function runGh<T>(args: string[], directory: string, signal: AbortSignal): Promise<T> {
  const { stdout } = await execFileAsync("gh", args, {
    cwd: directory,
    signal,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
    encoding: "utf8",
  });
  return JSON.parse(stdout) as T;
}

function normalizeLabels(labels: RawLabel[] | null | undefined): string[] {
  return (labels ?? [])
    .map((label) => (typeof label === "string" ? label : label?.name))
    .filter((name): name is string => typeof name === "string" && name.length > 0);
}

function normalizeIssueType(issueType: RawIssue["issueType"]): string | null {
  if (typeof issueType === "string") return issueType;
  if (issueType && typeof issueType.name === "string") return issueType.name;
  return null;
}

function normalizeIssue(raw: RawIssue): BoardIssue {
  return {
    number: raw.number,
    title: raw.title,
    state: raw.state,
    url: raw.url,
    issueType: normalizeIssueType(raw.issueType),
    labels: normalizeLabels(raw.labels),
    author: raw.author?.login ?? null,
    body: raw.body ?? "",
    updatedAt: raw.updatedAt,
  };
}

function normalizePr(raw: RawPr): BoardPr {
  return {
    number: raw.number,
    title: raw.title,
    state: raw.state,
    url: raw.url,
    headRefName: raw.headRefName,
    baseRefName: raw.baseRefName,
    isDraft: raw.isDraft,
    labels: normalizeLabels(raw.labels),
    author: raw.author?.login ?? null,
    body: raw.body ?? "",
    updatedAt: raw.updatedAt,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default Plugin.define({
  id: "github-board",
  async setup(ctx) {
    const registration = await ctx.rpc.register(GitHubBoardRpc, {
      async listBoard(input, context) {
        const { directory, state = "open", limit = 30 } = input as ListBoardInput;

        try {
          const [rawIssues, rawPrs] = await Promise.all([
            runGh<RawIssue[]>(
              [
                "issue",
                "list",
                "--state",
                state,
                "--limit",
                String(limit),
                "--json",
                "number,title,state,url,labels,body,author,updatedAt,issueType",
              ],
              directory,
              context.signal,
            ),
            runGh<RawPr[]>(
              [
                "pr",
                "list",
                "--state",
                state,
                "--limit",
                String(limit),
                "--json",
                "number,title,state,url,labels,body,author,updatedAt,headRefName,baseRefName,isDraft",
              ],
              directory,
              context.signal,
            ),
          ]);

          const output: ListBoardOutput = {
            issues: rawIssues.map(normalizeIssue),
            prs: rawPrs.map(normalizePr),
          };
          return output;
        } catch (error) {
          const message = errorMessage(error);
          return context.error("gh_error", message, { message });
        }
      },
      async getRepositoryUrl(input, context) {
        const { directory } = input as GetRepositoryUrlInput;

        try {
          const repository = await runGh<{ url: string }>(
            ["repo", "view", "--json", "url"],
            directory,
            context.signal,
          );
          return { url: repository.url };
        } catch (error) {
          const message = errorMessage(error);
          return context.error("gh_error", message, { message });
        }
      },
    });

    return () => registration.dispose();
  },
});
