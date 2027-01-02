import { Rpc } from "@opencode/plugin/rpc";

export interface BoardIssue {
  number: number;
  title: string;
  state: string;
  url: string;
  issueType: string | null;
  labels: string[];
  author: string | null;
  body: string;
  updatedAt: string;
}

export interface BoardPr {
  number: number;
  title: string;
  state: string;
  url: string;
  headRefName: string;
  baseRefName: string;
  isDraft: boolean;
  labels: string[];
  author: string | null;
  body: string;
  updatedAt: string;
}

export interface ListBoardInput {
  directory: string;
  state?: "open" | "closed" | "all";
  limit?: number;
}

export interface ListBoardOutput {
  issues: BoardIssue[];
  prs: BoardPr[];
}

export interface GetRepositoryUrlInput {
  directory: string;
}

export const GitHubBoardRpc = Rpc.define({
  id: "github-board",
  methods: {
    listBoard: {
      input: {
        type: "object",
        properties: {
          directory: { type: "string" },
          state: { type: "string", enum: ["open", "closed", "all"] },
          limit: { type: "integer" },
        },
        required: ["directory"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          issues: {
            type: "array",
            items: {
              type: "object",
              properties: {
                number: { type: "number" },
                title: { type: "string" },
                state: { type: "string" },
                url: { type: "string" },
                issueType: { type: ["string", "null"] },
                labels: {
                  type: "array",
                  items: { type: "string" },
                },
                author: { type: ["string", "null"] },
                body: { type: "string" },
                updatedAt: { type: "string" },
              },
              required: [
                "number",
                "title",
                "state",
                "url",
                "issueType",
                "labels",
                "author",
                "body",
                "updatedAt",
              ],
              additionalProperties: false,
            },
          },
          prs: {
            type: "array",
            items: {
              type: "object",
              properties: {
                number: { type: "number" },
                title: { type: "string" },
                state: { type: "string" },
                url: { type: "string" },
                headRefName: { type: "string" },
                baseRefName: { type: "string" },
                isDraft: { type: "boolean" },
                labels: {
                  type: "array",
                  items: { type: "string" },
                },
                author: { type: ["string", "null"] },
                body: { type: "string" },
                updatedAt: { type: "string" },
              },
              required: [
                "number",
                "title",
                "state",
                "url",
                "headRefName",
                "baseRefName",
                "isDraft",
                "labels",
                "author",
                "body",
                "updatedAt",
              ],
              additionalProperties: false,
            },
          },
        },
        required: ["issues", "prs"],
        additionalProperties: false,
      },
      errors: {
        gh_error: {
          type: "object",
          properties: {
            message: { type: "string" },
          },
          required: ["message"],
          additionalProperties: false,
        },
      },
    },
    getRepositoryUrl: {
      input: {
        type: "object",
        properties: {
          directory: { type: "string" },
        },
        required: ["directory"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          url: { type: "string" },
        },
        required: ["url"],
        additionalProperties: false,
      },
      errors: {
        gh_error: {
          type: "object",
          properties: {
            message: { type: "string" },
          },
          required: ["message"],
          additionalProperties: false,
        },
      },
    },
  },
  events: {},
});
