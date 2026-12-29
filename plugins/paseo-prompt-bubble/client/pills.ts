/**
 * Marks what Paseo's own bubble draws as pills: file mentions as inline code, which Paseo's Markdown also
 * links to the file, and commands and skills in bold. In inline code a command would look like an absolute
 * path and link to a file that does not exist. Pure functions, so tests run them directly.
 */

export interface PromptCommand {
  name: string;
  kind?: string;
}

/** `@"path"`, as Paseo's composer writes a file mention: `\` escapes the next character. */
const FILE = String.raw`(?<![\w+])@"((?:\\.|[^"\\\r\n])+)"`;
/** `/name` after whitespace or at the start. */
const SLASH = String.raw`(?<=^|\s)\/([^\s/"']+)(?=\s|$)`;
/** Code spans, links and link targets keep their text: a mention in them is not a pill. */
const SKIP = String.raw`(?<!${"`"})(${"`"}+)(?!${"`"})[^\n]*?(?<!${"`"})\2(?!${"`"})|\[[^\]\n]*\]\([^)\n]*\)|<[^>\s]+>`;
const TOKEN = new RegExp(`(${SKIP})|${FILE}|${SLASH}`, "g");

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const COMMAND_CANDIDATE = /(?:^|\s)\/[^\s/"']/;

/** Whether the text could name a command or skill, so the agent's list is worth asking for. */
export function mayNameCommand(text: string): boolean {
  return COMMAND_CANDIDATE.test(text);
}

/**
 * `atStart` says that the text begins the prompt, the only place where a command can stand. Skills
 * work anywhere. A name the agent does not know stays as written.
 */
export function markPills(text: string, commands: readonly PromptCommand[], atStart: boolean): string {
  const kinds = new Map(commands.map((command) => [command.name, command.kind]));
  let fence: string | null = null;
  let offset = 0;
  return text
    .split("\n")
    .map((line) => {
      const first = atStart && offset === 0;
      offset += line.length + 1;
      const marker = FENCE.exec(line);
      if (fence) {
        if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = null;
        return line;
      }
      if (marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
        fence = marker[1];
        return line;
      }
      return line.replace(TOKEN, (match: string, ...groups: unknown[]) => {
        const [skipped, , path, name, index] = groups as [string?, string?, string?, string?, number?];
        if (skipped !== undefined) return match;
        if (path !== undefined) return codeSpan(path.replace(/\\(.)/g, "$1"));
        const known = name !== undefined && kinds.has(name);
        if (known && ((first && index === 0) || kinds.get(name) === "skill")) return bold(match);
        return match;
      });
    })
    .join("\n");
}

function bold(text: string): string {
  return `**${text.replace(/[\\*_`~[\]<>&]/g, "\\$&")}**`;
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (run) => run[0].length));
  const fence = "`".repeat(longest + 1);
  return longest > 0 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}
