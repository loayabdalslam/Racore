/**
 * Windows launch normalization for agent CLIs.
 *
 * npm global installs produce `.cmd` shims, and `child_process.spawn` refuses to
 * execute them without a shell (`EINVAL`). ACP launchers are almost always such
 * shims, so every spawn of an external agent goes through this helper.
 */

export type SpawnSpec = {
  command: string;
  args: string[];
};

function quoteForCmd(value: string) {
  return /[\s"&|<>^]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

export function buildSpawnSpec(commandLine: string[]): SpawnSpec {
  const [executable, ...args] = commandLine;
  if (!executable) {
    throw new Error("Cannot launch an agent with an empty command.");
  }

  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(executable)) {
    const comspec = process.env["ComSpec"] ?? process.env["COMSPEC"] ?? "cmd.exe";
    const commandLineText = [quoteForCmd(executable), ...args.map(quoteForCmd)].join(" ");
    return { command: comspec, args: ["/d", "/s", "/c", commandLineText] };
  }

  return { command: executable, args };
}
