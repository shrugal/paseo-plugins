#!/usr/bin/env node

import { GitLabClient } from "../server/router/gitlab-client.js";
import { McpServer } from "../server/router/mcp.js";
import { loadConfig, saveConfig, getConfigPath, redactConfig } from "../server/router/config.js";

const args = process.argv.slice(2);
const command = args[0] || "help";

function parseFlags(rawArgs) {
  const flags = {};
  const positional = [];

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      if (rawArgs[i + 1] && !rawArgs[i + 1].startsWith("--")) {
        flags[key] = rawArgs[i + 1];
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }

  return { flags, positional };
}

/** Splits "key=value" on the first "=", so values may contain "=". */
function splitAssignment(item) {
  const index = item.indexOf("=");
  return index > 0 ? [item.slice(0, index), item.slice(index + 1)] : [null, undefined];
}

function printHelp() {
  console.log(`
gitlab (paseo-gitlab) - GitLab CLI and MCP server

USAGE:
  gitlab <command> [arguments...] [options...]

COMMANDS:
  whoami                           Test authentication and print current GitLab user
  todos                            List pending todos (mentions, review requests, assignments)
                                   Options: --state <pending|done> --limit <n>
  mr <iid>                         View Merge Request details
                                   Options: --project <id> (or configured default)
  mr-notes <iid>                   View comments and discussions on an MR
                                   Options: --project <id> --limit <n>
  mr-comment <iid> <text>          Add a comment to a Merge Request
                                   Options: --project <id>
  issue <iid>                      View Issue details
                                   Options: --project <id>
  issue-notes <iid>                View comments on an Issue
                                   Options: --project <id> --limit <n>
  issue-comment <iid> <text>       Add a comment to an Issue
                                   Options: --project <id>
  pipelines                        View recent CI/CD pipelines
                                   Options: --project <id> --scope <branches|finished> --limit <n>
  mcp                              Run the stdio MCP server for Paseo / Claude / Antigravity / OpenCode
  api <endpoint> [key=value...]    Call any GitLab REST API v4 endpoint directly
  config [key=value...]            View or update configuration
                                   (Config file: ${getConfigPath()})

EXAMPLES:
  gitlab whoami
  gitlab todos
  gitlab mr 101
  gitlab config auth=glab          Use glab's login instead of a token
`);
}

async function main() {
  const { flags, positional } = parseFlags(args.slice(1));
  const client = new GitLabClient();

  try {
    switch (command) {
      case "help":
      case "--help":
      case "-h": {
        printHelp();
        break;
      }

      case "whoami": {
        const user = await client.getCurrentUser();
        console.log(`User:     ${user.name} (@${user.username})`);
        console.log(`ID:       ${user.id}`);
        console.log(`Email:    ${user.email}`);
        console.log(`Web URL:  ${user.web_url}`);
        break;
      }

      case "todos": {
        const todos = await client.getTodos({
          state: flags.state || "pending",
          perPage: parseInt(flags.limit, 10) || 20,
        });

        if (flags.json) {
          console.log(JSON.stringify(todos, null, 2));
        } else {
          console.log(`Pending Todos (${todos.length}):`);
          for (const t of todos) {
            const author = t.author ? `@${t.author.username}` : "someone";
            const target =
              t.target_type === "MergeRequest" ? `!${t.target?.iid}` : `#${t.target?.iid || t.target_id}`;
            console.log(
              `- [${t.id}] [${t.action_name}] ${target} by ${author}: ${t.body || t.target?.title}`,
            );
          }
        }
        break;
      }

      case "mr": {
        const mrIid = positional[0] || flags.mr || flags.iid;
        if (!mrIid) {
          console.error("Error: MR IID is required. Usage: gitlab mr <iid>");
          process.exit(1);
        }

        const projectId = flags.project || client.defaultProjectId;
        const mr = await client.getMergeRequest({ projectId, mrIid: Number(mrIid) });

        if (flags.json) {
          console.log(JSON.stringify(mr, null, 2));
        } else {
          console.log(`MR !${mr.iid}: ${mr.title} (${mr.state})`);
          console.log(`Author:   @${mr.author?.username} (${mr.author?.name})`);
          console.log(`Branch:   ${mr.source_branch} -> ${mr.target_branch}`);
          console.log(`URL:      ${mr.web_url}`);
          console.log(
            `Pipeline: ${mr.head_pipeline ? `${mr.head_pipeline.status} (#${mr.head_pipeline.id})` : "none"}`,
          );
          if (mr.description) {
            console.log(`\nDescription:\n${mr.description}`);
          }
        }
        break;
      }

      case "mr-notes":
      case "notes": {
        const mrIid = positional[0] || flags.mr || flags.iid;
        if (!mrIid) {
          console.error("Error: MR IID is required. Usage: gitlab mr-notes <iid>");
          process.exit(1);
        }

        const projectId = flags.project || client.defaultProjectId;
        const notes = await client.getMergeRequestNotes({
          projectId,
          mrIid: Number(mrIid),
          perPage: parseInt(flags.limit, 10) || 20,
        });

        if (flags.json) {
          console.log(JSON.stringify(notes, null, 2));
        } else {
          console.log(`Notes for MR !${mrIid} (${notes.length}):`);
          for (const n of notes) {
            if (n.system) continue;
            console.log(`----------------------------------------`);
            console.log(`[${n.id}] @${n.author?.username} at ${n.created_at}:`);
            console.log(n.body);
          }
        }
        break;
      }

      case "mr-comment":
      case "comment": {
        const mrIid = positional[0];
        const text = positional[1] || flags.text || flags.body;
        if (!mrIid || !text) {
          console.error('Error: MR IID and text are required. Usage: gitlab mr-comment <iid> "<text>"');
          process.exit(1);
        }

        const projectId = flags.project || client.defaultProjectId;
        const note = await client.createMergeRequestNote({
          projectId,
          mrIid: Number(mrIid),
          body: text,
        });

        console.log(`Note posted to MR !${mrIid} (Note ID: ${note.id})`);
        break;
      }

      case "issue": {
        const issueIid = positional[0] || flags.issue || flags.iid;
        if (!issueIid) {
          console.error("Error: Issue IID is required. Usage: gitlab issue <iid>");
          process.exit(1);
        }

        const projectId = flags.project || client.defaultProjectId;
        const issue = await client.getIssue({ projectId, issueIid: Number(issueIid) });

        if (flags.json) {
          console.log(JSON.stringify(issue, null, 2));
        } else {
          console.log(`Issue #${issue.iid}: ${issue.title} (${issue.state})`);
          console.log(`Author:   @${issue.author?.username}`);
          console.log(`URL:      ${issue.web_url}`);
          if (issue.description) {
            console.log(`\nDescription:\n${issue.description}`);
          }
        }
        break;
      }

      case "issue-notes": {
        const issueIid = positional[0] || flags.issue || flags.iid;
        if (!issueIid) {
          console.error("Error: Issue IID is required. Usage: gitlab issue-notes <iid>");
          process.exit(1);
        }

        const projectId = flags.project || client.defaultProjectId;
        const notes = await client.getIssueNotes({
          projectId,
          issueIid: Number(issueIid),
          perPage: parseInt(flags.limit, 10) || 20,
        });

        if (flags.json) {
          console.log(JSON.stringify(notes, null, 2));
        } else {
          for (const n of notes) {
            if (n.system) continue;
            console.log(`----------------------------------------`);
            console.log(`[${n.id}] @${n.author?.username} at ${n.created_at}:`);
            console.log(n.body);
          }
        }
        break;
      }

      case "issue-comment": {
        const issueIid = positional[0];
        const text = positional[1] || flags.text || flags.body;
        if (!issueIid || !text) {
          console.error('Error: Issue IID and text are required. Usage: gitlab issue-comment <iid> "<text>"');
          process.exit(1);
        }

        const projectId = flags.project || client.defaultProjectId;
        const note = await client.createIssueNote({
          projectId,
          issueIid: Number(issueIid),
          body: text,
        });

        console.log(`Note posted to Issue #${issueIid} (Note ID: ${note.id})`);
        break;
      }

      case "pipelines": {
        const projectId = flags.project || client.defaultProjectId;
        const pipelines = await client.getPipelines({
          projectId,
          scope: flags.scope || "branches",
          perPage: parseInt(flags.limit, 10) || 10,
        });

        if (flags.json) {
          console.log(JSON.stringify(pipelines, null, 2));
        } else {
          console.log(`Recent Pipelines for Project ${projectId}:`);
          for (const p of pipelines) {
            console.log(`- [#${p.id}] status: ${p.status.padEnd(8)} ref: ${p.ref} (${p.web_url})`);
          }
        }
        break;
      }

      case "mcp": {
        const server = new McpServer({ client });
        server.startStdio();
        break;
      }

      case "api": {
        const endpoint = positional[0];
        if (!endpoint) {
          console.error("Error: API endpoint required. Usage: gitlab api <endpoint> [key=value...]");
          process.exit(1);
        }

        const params = {};
        for (let i = 1; i < positional.length; i++) {
          const [k, v] = splitAssignment(positional[i]);
          if (k) params[k] = v;
        }
        for (const [k, v] of Object.entries(flags)) {
          params[k] = v;
        }

        const method = flags.method || "GET";
        const res = await client.request(endpoint, { method, params });
        console.log(JSON.stringify(res, null, 2));
        break;
      }

      case "config": {
        if (positional.length === 0 && Object.keys(flags).length === 0) {
          console.log(JSON.stringify(redactConfig(loadConfig()), null, 2));
        } else {
          const updates = {};
          for (const item of positional) {
            const [k, v] = splitAssignment(item);
            if (k) updates[k] = v;
          }
          for (const [k, v] of Object.entries(flags)) {
            updates[k] = v;
          }
          const saved = saveConfig(updates);
          console.log("Updated configuration:");
          console.log(JSON.stringify(redactConfig(saved), null, 2));
        }
        break;
      }

      default: {
        console.error(`Unknown command: ${command}`);
        printHelp();
        process.exit(1);
      }
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}

main();
