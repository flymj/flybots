import type { QcaEnvironmentDraft } from "../shared/qca-environment.ts"

// Cursor's published Linux installer: https://cursor.com/docs/origin/cli
// Download first so a failed transfer cannot execute a partial installer.
const ORIGIN_SETUP = [
  "set -eu",
  "installer=$(mktemp)",
  'trap \'rm -f "$installer"\' EXIT',
  'curl --fail --silent --show-error --location --proto "=https" --proto-redir "=https" https://downloads.cursor.com/origin/install.sh -o "$installer"',
  'sh "$installer"',
  '"$HOME/.local/bin/origin" --version',
].join("\n")

export function qcaEnvironmentBody({ name, git, cursorOrigin }: QcaEnvironmentDraft) {
  return {
    name,
    config: {
      type: "cloud",
      ...(cursorOrigin ? { packages: { apt: ["git", "curl", "ca-certificates"] }, setup_script: ORIGIN_SETUP }
        : git ? { packages: { apt: ["git"] } } : {}),
    },
  }
}
