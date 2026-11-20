import { afterAll, describe, expect, test } from "bun:test"
import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  applyEnvInPlace,
  buildFallbackHostEnv,
  DEFAULT_SHELL_ENV_TIMEOUT_MS,
  mergeProxyEnv,
  parseNullDelimitedEnv,
  resolveHostEnv,
  SHELL_ENV_MAX_BUFFER,
  type HostEnvExecFile,
} from "../src/main/host-env.ts"
import { describeHostEnvironment } from "../src/renderer/state/host-env-view.ts"
import type { BotView } from "../src/shared/model.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)

describe("parseNullDelimitedEnv", () => {
  test("parses NUL-delimited entries including multiline values, equals signs, and empty values", () => {
    const raw = [
      "PATH=/opt/homebrew/bin:/usr/bin",
      "CERT=-----BEGIN CERT-----\nline1\nline2=abc\n-----END CERT-----",
      "TOKEN=abc=123==xyz",
      "EMPTY=",
      "MALFORMED_NO_EQUALS",
      "BAD KEY=ignored",
      "BASH_FUNC_fn%%=() { echo hi; }",
    ].join("\0") + "\0"
    expect(parseNullDelimitedEnv(raw)).toEqual({
      PATH: "/opt/homebrew/bin:/usr/bin",
      CERT: "-----BEGIN CERT-----\nline1\nline2=abc\n-----END CERT-----",
      TOKEN: "abc=123==xyz",
      EMPTY: "",
    })
  })

  test("recovers the first variable when a shell rc prints banner lines before env -0", () => {
    const raw = "Welcome to zsh!\nLoaded nvm\nHOME=/Users/alice\0DWS_ENV=prod\0"
    expect(parseNullDelimitedEnv(raw)).toEqual({
      HOME: "/Users/alice",
      DWS_ENV: "prod",
    })
  })
})

describe("resolveHostEnv", () => {
  test("probes the login shell once, merges PATH uniquely, prefers baseEnv on conflict, and sets VOXLOOM_SHELL_ENV_RESOLVED", async () => {
    const calls: Array<{ file: string; args: readonly string[]; timeout: number; maxBuffer: number; encoding: string; envKeys: string[] }> = []
    const fakeExec: HostEnvExecFile = (file, args, options, callback) => {
      calls.push({
        file,
        args,
        timeout: options.timeout,
        maxBuffer: options.maxBuffer,
        encoding: options.encoding,
        envKeys: Object.keys(options.env ?? {}),
      })
      const stdout = [
        "PATH=/opt/homebrew/bin:/Users/alice/.nvm/bin:/usr/bin:/Users/alice/.local/bin",
        "SHELL_ONLY=from-zshrc",
        "SHARED=from-shell",
        "GOOGLE_API_KEY=user-gemini-key",
        "ELECTRON_FROM_SHELL=1",
        "VOXLOOM_PERSONAL_A2A_KEY=stale-key",
      ].join("\0") + "\0"
      callback(null, stdout, "")
    }

    const resolved = await resolveHostEnv({
      platform: "darwin",
      shell: "/bin/zsh",
      homeDir: "/Users/alice",
      execFile: fakeExec,
      baseEnv: {
        HOME: "/Users/alice",
        PATH: "/custom/bin:/opt/homebrew/bin",
        SHARED: "from-launch",
        UNSET_ME: undefined,
        ELECTRON_RUN_AS_NODE: "1",
        CHROME_DESKTOP: "flybots.desktop",
        ORIGINAL_XDG_CURRENT_DESKTOP: "GNOME",
        VOXLOOM_PERSONAL_A2A_ORIGIN: "https://stale.local",
        FLYBOTS_VOXLOOM_BIN: "/opt/voxloom",
      },
    })

    expect(calls).toEqual([{
      file: "/bin/zsh",
      args: ["-lic", "env -0"],
      timeout: DEFAULT_SHELL_ENV_TIMEOUT_MS,
      maxBuffer: SHELL_ENV_MAX_BUFFER,
      encoding: "utf8",
      envKeys: ["HOME", "PATH", "SHARED", "FLYBOTS_VOXLOOM_BIN"],
    }])
    expect(resolved.SHELL_ONLY).toBe("from-zshrc")
    expect(resolved.SHARED).toBe("from-launch")
    expect(resolved.GOOGLE_API_KEY).toBe("user-gemini-key")
    expect(resolved.FLYBOTS_VOXLOOM_BIN).toBe("/opt/voxloom")
    expect(resolved.VOXLOOM_SHELL_ENV_RESOLVED).toBe("1")
    expect(resolved.PATH).toBe([
      "/custom/bin",
      "/opt/homebrew/bin",
      "/Users/alice/.nvm/bin",
      "/usr/bin",
      "/Users/alice/.local/bin",
      "/usr/local/bin",
    ].join(":"))
    for (const stripped of ["ELECTRON_RUN_AS_NODE", "ELECTRON_FROM_SHELL", "CHROME_DESKTOP", "ORIGINAL_XDG_CURRENT_DESKTOP", "VOXLOOM_PERSONAL_A2A_ORIGIN", "VOXLOOM_PERSONAL_A2A_KEY"]) {
      expect(stripped in resolved).toBe(false)
    }
  })

  test("falls back gracefully on timeout or error with extraPathDirs and without VOXLOOM_SHELL_ENV_RESOLVED", async () => {
    const timedOutExec: HostEnvExecFile = (_file, _args, _options, callback) => {
      callback(Object.assign(new Error("timed out"), { killed: true }), "", "")
    }
    const resolved = await resolveHostEnv({
      platform: "linux",
      shell: "/bin/bash",
      homeDir: "/home/bob",
      execFile: timedOutExec,
      baseEnv: {
        HOME: "/home/bob",
        PATH: "/usr/bin:/usr/local/bin",
        ELECTRON_NO_ATTACH_CONSOLE: "1",
      },
    })
    expect(resolved.PATH).toBe("/usr/bin:/usr/local/bin:/home/bob/.local/bin:/opt/homebrew/bin")
    expect("ELECTRON_NO_ATTACH_CONSOLE" in resolved).toBe(false)
    expect("VOXLOOM_SHELL_ENV_RESOLVED" in resolved).toBe(false)

    const throwingExec: HostEnvExecFile = () => { throw new Error("spawn failed") }
    const fallback = await resolveHostEnv({
      platform: "linux",
      shell: "/bin/bash",
      homeDir: "/home/bob",
      execFile: throwingExec,
      baseEnv: { HOME: "/home/bob", PATH: "/bin" },
    })
    expect(fallback.PATH).toBe("/bin:/home/bob/.local/bin:/opt/homebrew/bin:/usr/local/bin")
    expect("VOXLOOM_SHELL_ENV_RESOLVED" in fallback).toBe(false)
  })

  test("skips shell probe when FLYBOTS_SKIP_SHELL_ENV=1 or on Windows", async () => {
    let called = 0
    const spyExec: HostEnvExecFile = (_f, _a, _o, callback) => {
      called += 1
      callback(null, "SHOULD_NOT_RUN=1\0", "")
    }

    const skipped = await resolveHostEnv({
      platform: "darwin",
      homeDir: "/Users/alice",
      execFile: spyExec,
      baseEnv: { FLYBOTS_SKIP_SHELL_ENV: "1", PATH: "/usr/bin", ELECTRON_RUN_AS_NODE: "1" },
    })
    expect(called).toBe(0)
    expect(skipped.PATH).toBe("/usr/bin:/Users/alice/.local/bin:/opt/homebrew/bin:/usr/local/bin")
    expect("ELECTRON_RUN_AS_NODE" in skipped).toBe(false)
    expect("VOXLOOM_SHELL_ENV_RESOLVED" in skipped).toBe(false)

    const win = await resolveHostEnv({
      platform: "win32",
      execFile: spyExec,
      baseEnv: { PATH: "C:\\Windows\\System32", CHROME_CRASHPAD_PIPE_NAME: "x" },
    })
    expect(called).toBe(0)
    expect(win.PATH).toBe("C:\\Windows\\System32")
    expect("CHROME_CRASHPAD_PIPE_NAME" in win).toBe(false)
    expect("VOXLOOM_SHELL_ENV_RESOLVED" in win).toBe(false)
  })

  test("runs a real shell probe end-to-end when pointed at a real shell script", async () => {
    const dir = tempDir()
    const fakeShell = join(dir, "fake-shell")
    const outFile = join(dir, "args.txt")
    writeFileSync(
      fakeShell,
      [
        "#!/bin/sh",
        `printf '%s\n' "$*" > ${JSON.stringify(outFile)}`,
        `printf 'REAL_SHELL_VAR=hello=world\\0MULTILINE=a\\nb\\0PATH=/from/shell:/usr/bin\\0'`,
      ].join("\n"),
    )
    chmodSync(fakeShell, 0o755)
    const env = await resolveHostEnv({
      platform: "linux",
      shell: fakeShell,
      homeDir: dir,
      baseEnv: { PATH: "/usr/bin" },
    })
    expect(env.REAL_SHELL_VAR).toBe("hello=world")
    expect(env.MULTILINE).toBe("a\nb")
    expect(env.VOXLOOM_SHELL_ENV_RESOLVED).toBe("1")
    expect(env.PATH).toContain("/from/shell")
  })

  test("buildFallbackHostEnv and applyEnvInPlace strip old vars and update shared reference", () => {
    const target: Record<string, string | undefined> = buildFallbackHostEnv({
      PATH: "/usr/bin",
      ELECTRON_RUN_AS_NODE: "1",
      CHROME_DESKTOP: "x",
      ORIGINAL_XDG_CURRENT_DESKTOP: "y",
      VOXLOOM_PERSONAL_A2A_KEY: "secret",
    }, { platform: "linux", homeDir: "/home/alice" })
    expect(target.PATH).toBe("/usr/bin:/home/alice/.local/bin:/opt/homebrew/bin:/usr/local/bin")
    expect("ELECTRON_RUN_AS_NODE" in target).toBe(false)
    expect("VOXLOOM_PERSONAL_A2A_KEY" in target).toBe(false)

    const ref = target
    applyEnvInPlace(target, { PATH: "/new/bin", SHELL_VAR: "ok" })
    expect(ref).toEqual({ PATH: "/new/bin", SHELL_VAR: "ok" })
  })
})

describe("mergeProxyEnv", () => {
  const base = {
    PATH: "/usr/bin",
    HTTP_PROXY: "http://env-proxy:8080",
    http_proxy: "http://env-proxy:8080",
    HTTPS_PROXY: "http://env-proxy:8443",
    https_proxy: "http://env-proxy:8443",
    ALL_PROXY: "socks5://env:1080",
    all_proxy: "socks5://env:1080",
    NO_PROXY: "localhost",
    no_proxy: "localhost",
  }

  test("system mode preserves env without mutating input", () => {
    const merged = mergeProxyEnv(base, { mode: "system" })
    expect(merged).toEqual(base)
    expect(merged).not.toBe(base)
  })

  test("direct mode clears all uppercase and lowercase proxy variables", () => {
    const merged = mergeProxyEnv(base, { mode: "direct" })
    expect(merged).toEqual({ PATH: "/usr/bin" })
    expect(base.HTTP_PROXY).toBe("http://env-proxy:8080")
  })

  test("manual mode sets configured proxy variables in both cases and clears unconfigured ones", () => {
    const merged = mergeProxyEnv(base, {
      mode: "manual",
      httpProxy: " http://127.0.0.1:7890 ",
      httpsProxy: "http://127.0.0.1:7890",
      noProxy: "127.0.0.1,localhost,.corp.local",
    })
    expect(merged).toEqual({
      PATH: "/usr/bin",
      HTTP_PROXY: "http://127.0.0.1:7890",
      http_proxy: "http://127.0.0.1:7890",
      HTTPS_PROXY: "http://127.0.0.1:7890",
      https_proxy: "http://127.0.0.1:7890",
      NO_PROXY: "127.0.0.1,localhost,.corp.local",
      no_proxy: "127.0.0.1,localhost,.corp.local",
    })
    expect("ALL_PROXY" in merged).toBe(false)
    expect("all_proxy" in merged).toBe(false)
  })
})

describe("describeHostEnvironment", () => {
  const baseBot: BotView = {
    id: "voxloom",
    kind: "voxloom",
    name: "VoxLoom",
    capabilities: { conversations: true, approvals: true, streaming: true, taskGrouping: true, bundles: true, management: true, changes: true, hostApprovals: true, librarySkills: true, changeFields: true, activity: true, models: true },
    removable: false,
    hasKey: false,
  }

  test("reports states cleanly for unavailable, legacy, isolated, empty host, and detected tools", () => {
    expect(describeHostEnvironment(null).summary).toContain("once VoxLoom is running")
    expect(describeHostEnvironment(baseBot).summary).toContain("does not report host environment")
    expect(describeHostEnvironment({ ...baseBot, hostEnvironment: { mode: "isolated", detectedTools: [] } }).summary).toContain("Isolated CLI mode")
    expect(describeHostEnvironment({ ...baseBot, hostEnvironment: { mode: "host", detectedTools: [] } }).detail).toContain("no known host CLIs")

    const withTools = describeHostEnvironment({
      ...baseBot,
      server: "devbox",
      hostEnvironment: {
        mode: "host",
        detectedTools: [
          { id: "dws", cli: "dws", binary: "/Users/alice/.local/bin/dws" },
          { id: "github", cli: "gh", binary: "/opt/homebrew/bin/gh" },
        ],
      },
    })
    expect(withTools.title).toBe("Host environment (devbox)")
    expect(withTools.summary).toContain("Host CLI sharing is active on devbox")
    expect(withTools.tools).toHaveLength(2)
  })
})
