# GitHub Board for OpenCode

<img width="2878" height="1722" alt="image" src="https://github.com/user-attachments/assets/842ca930-5be5-41c6-b134-94712feebf59" />


GitHub Board adds a **Github board** item to the OpenCode V2 Desktop sidebar. Its floating, resizable window lists open issues and pull requests for a selected project, opens them on GitHub, and starts a new session draft with a prepared prompt. **Start only fills the draft composer; it never submits the prompt.**

The GUI uses the package's `github-board` server RPC when available. If that RPC is unavailable, it can fall back to the local GitHub CLI.

## Prerequisites

- [OpenCode V2 Desktop](https://opencode.ai/) with GUI plugin contract 1.23 support.
- [GitHub CLI](https://cli.github.com/) installed and authenticated for the CLI fallback:

  ```sh
  gh auth login
  ```

- Access to the selected repository and its GitHub issues and pull requests.

## Install

```sh
opencode plugin add opencode-github-board
```

Or install locally by adding the absolute path to this plugin directory to `~/.config/opencode/opencode.json`:

```json
{
  "plugins": [
    "C:\\Users\\User\\Documents\\opencode-github-board"
  ]
}
```

On macOS or Linux, use the equivalent absolute POSIX path. Restart OpenCode Desktop, approve the requested `server-rpc`, `process`, and `windows` capabilities if prompted, then choose **Github board** in the sidebar.

## Typecheck

From the plugin directory:

```sh
npm install
npx tsc -p gui/tsconfig.json --noEmit
```
