import cp from "node:child_process";
import type { ChildProcess } from "node:child_process";
import os from "node:os";
import { Type } from "@sinclair/typebox";
import type { TypeBoxAgentTool } from "../../services/session/tool-types.js";
import { bytesToUtf8 } from "../../utils/bytes.js";
import { DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS, clampTimeout, resolveCommandCwd } from "./cwd.js";
import { KILL_GRACE_MS, buildSpawnTarget, killProcessTree, resolveWindowsShell } from "./spawn.js";

const MAX_OUTPUT = 100 * 1024;

const SIGNAL_EXIT_BASE = 128;

const RunCommandParams = Type.Object({
  command: Type.String({
    description:
      "The shell command to execute. Run via sh -c (unix) / PowerShell (windows). On Windows, generate PowerShell syntax ($env:VAR, | object pipeline, cmdlets); avoid PowerShell 7+-only operators like && / || so it also runs on Windows PowerShell 5.1.",
  }),
  cwd: Type.Optional(
    Type.String({
      description:
        "Working directory. Relative paths resolve against the project root; absolute paths and ~/ paths are allowed anywhere within the user's home directory. Defaults to the project root.",
    }),
  ),
  timeout_ms: Type.Optional(
    Type.Number({
      description: `Max execution time in ms. Default ${DEFAULT_TIMEOUT_MS}, max ${MAX_TIMEOUT_MS} (30min). For long-running tasks (builds, installs, training), pass an explicit estimate instead of relying on the default.`,
    }),
  ),
});

export interface CommandCardDetails {
  cardType: "command";
  status: "running" | "completed" | "error";
  command: string;
  cwd?: string;
  stdout: string;
  stderr: string;
  exitCode?: number;
  signal?: string;
  durationMs?: number;
  timedOut?: boolean;
  aborted?: boolean;
}

interface CommandOutcome {
  stdout: string;
  stderr: string;
  exitCode?: number;
  signal?: string;
  timedOut?: boolean;
  aborted?: boolean;
  spawnError?: string;
}

function signalExitCode(signal: string): number | undefined {
  const signum = os.constants.signals[signal as keyof typeof os.constants.signals];
  return typeof signum === "number" ? SIGNAL_EXIT_BASE + signum : undefined;
}

function partialText(command: string, stdout: string, stderr: string): string {
  let text = `Command: ${command}\n--- stdout ---\n${stdout}`;
  if (stderr) text += `\n--- stderr ---\n${stderr}`;
  return text;
}

function finalText(
  command: string,
  details: CommandCardDetails,
  spawnError: string | undefined,
  truncated: boolean,
): string {
  const parts: string[] = [`Command: ${command}`];
  if (details.timedOut) {
    parts.push(`Exit code: (timed out after ${details.durationMs}ms)`);
  } else if (details.aborted) {
    parts.push(`Exit code: (aborted)`);
  } else if (details.signal) {
    parts.push(`Exit code: ${details.exitCode ?? "(unknown)"} (terminated by ${details.signal})`);
  } else if (spawnError) {
    parts.push(`Spawn error: ${spawnError}`);
  } else {
    parts.push(`Exit code: ${details.exitCode ?? "(unknown)"}`);
  }
  parts.push(`--- stdout ---`, details.stdout || "(empty)");
  if (truncated) parts.push("[output truncated]");
  if (details.stderr) parts.push(`--- stderr ---`, details.stderr);
  return parts.join("\n");
}

function abortedResult(
  command: string,
  cwdRel: string,
): { content: { type: "text"; text: string }[]; details: CommandCardDetails } {
  return {
    content: [{ type: "text", text: `Command aborted before execution: ${command}` }],
    details: {
      cardType: "command",
      status: "error",
      command,
      cwd: cwdRel,
      stdout: "",
      stderr: "aborted before execution",
    },
  };
}

export interface RunCommandToolOptions {
  killGraceMs?: number;
}

export function createRunCommandTool(
  projectRoot: string,
  options: RunCommandToolOptions = {},
): TypeBoxAgentTool<typeof RunCommandParams, CommandCardDetails> {
  const killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
  const isWindows = process.platform === "win32";
  const shellHint = isWindows
    ? "This instance runs on Windows via PowerShell. Use PowerShell syntax ($env:VAR, | object pipeline, cmdlets); avoid PowerShell 7+-only operators (&& / ||) so commands also run on the built-in Windows PowerShell 5.1"
    : "This instance runs on a unix system via sh -c. Use POSIX shell syntax (bash-compatible: $VAR, | byte pipes, && / ||)";
  return {
    name: "run_command",
    label: "Run Command",
    description: `Execute a shell command and return its stdout/stderr/exit code. ${shellHint}. Requires explicit user approval before each execution — the proposed command is shown to the user who must approve it. The process runs with the user's full privileges (no OS sandbox); prefer project-relative paths and avoid destructive or network commands unless necessary.`,
    parameters: RunCommandParams,
    async execute(_toolCallId, params, signal, onUpdate) {
      const command = params.command;
      const cwdRel = params.cwd ?? ".";
      const timeoutMs = clampTimeout(params.timeout_ms);
      const cwd = resolveCommandCwd(projectRoot, cwdRel);
      const platform = process.platform;
      const winShell = platform === "win32" ? resolveWindowsShell() : "";
      const target = buildSpawnTarget(command, cwd, platform, winShell);

      if (signal?.aborted) {
        return abortedResult(command, cwdRel);
      }

      const startedAt = Date.now();
      let stdout = "";
      let stderr = "";
      let truncated = false;
      const emitUpdate = () => {
        onUpdate?.({
          content: [{ type: "text" as const, text: partialText(command, stdout, stderr) }],
          details: {
            cardType: "command",
            status: "running",
            command,
            cwd: cwdRel,
            stdout,
            stderr,
          },
        });
      };

      return new Promise((resolve) => {
        let settled = false;
        let cancelEscalation: (() => void) | undefined;
        const finish = (result: CommandOutcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          const durationMs = Date.now() - startedAt;
          const terminatedBy = result.signal;
          const exitCode = result.exitCode ?? (terminatedBy !== undefined ? signalExitCode(terminatedBy) : undefined);
          const isSpawnError = result.spawnError !== undefined;
          const isError =
            result.timedOut ||
            result.aborted ||
            isSpawnError ||
            terminatedBy !== undefined ||
            exitCode === undefined ||
            exitCode !== 0;
          const details: CommandCardDetails = {
            cardType: "command",
            status: isError ? "error" : "completed",
            command,
            cwd: cwdRel,
            stdout: result.stdout,
            stderr: result.stderr,
            exitCode,
            signal: terminatedBy,
            durationMs,
            timedOut: result.timedOut,
            aborted: result.aborted,
          };
          const content = finalText(command, details, result.spawnError, truncated);
          resolve({ content: [{ type: "text" as const, text: content }], details });
        };

        const timer = setTimeout(() => {
          cancelEscalation = killProcessTree(child, platform, killGraceMs);
          finish({ stdout, stderr, timedOut: true });
        }, timeoutMs);

        const onAbort = () => {
          cancelEscalation = killProcessTree(child, platform, killGraceMs);
          finish({ stdout, stderr, aborted: true });
        };
        signal?.addEventListener("abort", onAbort, { once: true });

        const appendStdout = (chunk: Uint8Array | string) => {
          if (stdout.length >= MAX_OUTPUT) {
            truncated = true;
            return;
          }
          stdout += (typeof chunk === "string" ? chunk : bytesToUtf8(chunk)).slice(0, MAX_OUTPUT - stdout.length);
          emitUpdate();
        };
        const appendStderr = (chunk: Uint8Array | string) => {
          if (stderr.length >= MAX_OUTPUT) {
            truncated = true;
            return;
          }
          stderr += (typeof chunk === "string" ? chunk : bytesToUtf8(chunk)).slice(0, MAX_OUTPUT - stderr.length);
          emitUpdate();
        };

        let child: ChildProcess;
        try {
          child = cp.spawn(target.file, target.args, {
            cwd,
            env: process.env,
            detached: target.detached,
            stdio: ["ignore", "pipe", "pipe"],
          });
        } catch (err) {
          finish({ stdout, stderr: stderr + (err as Error).message, spawnError: (err as Error).message });
          return;
        }

        child.stdout?.on("data", appendStdout);
        child.stderr?.on("data", appendStderr);
        child.on("error", (err) => {
          finish({ stdout, stderr: stderr + err.message, spawnError: err.message });
        });
        child.on("close", (code, terminatedBy) => {
          cancelEscalation?.();
          finish({ stdout, stderr, exitCode: code ?? undefined, signal: terminatedBy ?? undefined });
        });
      });
    },
  };
}
