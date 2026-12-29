import type { PluginCleanup, PluginRpcContract } from "@getpaseo/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { input as ZodInput, output as ZodOutput, ZodType } from "zod";

type WireInput<Value> = Value extends Uint8Array ? Uint8Array : Value;
import { connect, defaultAuthDeps, disconnect } from "./server/auth";
import { createAgentTools } from "./server/agent-tools";
import { createHandlers } from "./server/handlers";
import { withDemo } from "./server/demo";
import { forgetGlabLogins, listAccounts } from "./server/accounts";
import { setUseGlab, withAccount } from "./server/state";
import { hostForDirectory } from "./server/workspace";
import {
  addCodeCommentRpc,
  addDiffNoteRpc,
  agentPromptRpc,
  attachmentSearchRpc,
  addDraftRpc,
  addNoteRpc,
  applySuggestionRpc,
  deleteDraftRpc,
  draftsRpc,
  mergeRequestActionRpc,
  submitReviewRpc,
  toggleReactionRpc,
  deleteNoteRpc,
  diffsRpc,
  searchLabelsRpc,
  searchUsersRpc,
  setLabelsRpc,
  setPeopleRpc,
  updateItemRpc,
  updateNoteRpc,
  workspaceRpc,
  issueLinksRpc,
  issueMergeRequestsRpc,
  issueBranchesRpc,
  checkoutBranchRpc,
  authConnectRpc,
  authDisconnectRpc,
  authStatusRpc,
  clientLogRpc,
  accountsRpc,
  useGlabRpc,
  aheadBehindRpc,
  boardCardsRpc,
  boardColumnsRpc,
  boardsRpc,
  groupProjectsRpc,
  addBoardColumnRpc,
  createBoardCardRpc,
  createBoardRpc,
  deleteBoardRpc,
  milestonesRpc,
  removeBoardColumnRpc,
  updateBoardRpc,
  moveBoardCardRpc,
  branchesRpc,
  commitsRpc,
  createBranchRpc,
  deleteBranchRpc,
  refCommitsRpc,
  repoTreeRpc,
  fileLinesRpc,
  scopedDiffsRpc,
  versionsRpc,
  deleteQueryRpc,
  markdownPreviewRpc,
  referenceSearchRpc,
  runPipelineRpc,
  savedQueriesRpc,
  saveQueryRpc,
  searchRpc,
  uploadRpc,
  createIssueRpc,
  createMergeRequestRpc,
  detailRpc,
  imageRpc,
  jobActionRpc,
  jobLogRpc,
  listsRpc,
  itemListRpc,
  usersRpc,
  pipelineActionRpc,
  pipelineRpc,
  resolveRpc,
  todoDoneRpc,
} from "./shared/contract";
import { featureSettings } from "./shared/features";

export default function contribute(server: PluginServerContext): PluginCleanup {
  const deps = withDemo(defaultAuthDeps());
  const handlers = createHandlers(deps);
  const handle = <InputSchema extends ZodType, OutputSchema extends ZodType>(
    contract: PluginRpcContract<InputSchema, OutputSchema>,
    handler: (
      input: ZodOutput<InputSchema>,
      context: PluginHandlerContext,
    ) => WireInput<ZodInput<OutputSchema>> | Promise<WireInput<ZodInput<OutputSchema>>>,
  ) =>
    server.handle(contract, (input, context) => {
      const { account, ...rest } = input as { account?: string };
      return withAccount(account, () => handler(rest as typeof input, context));
    });
  handle(accountsRpc, async (input) => {
    const accounts = await listAccounts();
    return {
      ...accounts,
      forDirectory: input.directory ? await hostForDirectory(input.directory, accounts.hosts) : null,
    };
  });
  handle(useGlabRpc, async ({ enabled }) => {
    setUseGlab(enabled);
    forgetGlabLogins();
    return listAccounts();
  });
  handle(authStatusRpc, handlers.status);
  handle(authConnectRpc, (input) => connect(deps, input));
  handle(authDisconnectRpc, () => disconnect(deps));
  handle(listsRpc, handlers.lists);
  handle(itemListRpc, (input) => handlers.items(input));
  handle(detailRpc, (input) => handlers.detail(input));
  handle(addNoteRpc, (input) => handlers.addNote(input));
  handle(updateNoteRpc, (input) => handlers.updateNote(input));
  handle(deleteNoteRpc, (input) => handlers.deleteNote(input));
  handle(updateItemRpc, (input) => handlers.updateItem(input));
  handle(setPeopleRpc, (input) => handlers.setPeople(input));
  handle(setLabelsRpc, (input) => handlers.setLabels(input));
  handle(searchUsersRpc, (input) => handlers.searchUsers(input));
  handle(usersRpc, (input) => handlers.users(input));
  handle(searchLabelsRpc, (input) => handlers.searchLabels(input));
  handle(diffsRpc, (input) => handlers.diffs(input));
  handle(addDiffNoteRpc, (input) => handlers.addDiffNote(input));
  handle(workspaceRpc, (input) => handlers.workspace(input));
  handle(issueLinksRpc, (input) => handlers.issueLinks(input));
  handle(issueMergeRequestsRpc, (input) => handlers.issueMergeRequests(input));
  handle(issueBranchesRpc, (input) => handlers.issueBranches(input));
  handle(checkoutBranchRpc, (input) => handlers.checkoutBranch(input));
  handle(versionsRpc, (input) => handlers.versions(input));
  handle(commitsRpc, (input) => handlers.commits(input));
  handle(scopedDiffsRpc, (input) => handlers.scopedDiffs(input));
  handle(fileLinesRpc, (input) => handlers.fileLines(input));
  handle(repoTreeRpc, (input) => handlers.repoTree(input));
  handle(boardsRpc, (input) => handlers.boards(input));
  handle(groupProjectsRpc, (input) => handlers.groupProjects(input));
  handle(boardColumnsRpc, (input) => handlers.boardColumns(input));
  handle(boardCardsRpc, (input) => handlers.boardCards(input));
  handle(moveBoardCardRpc, (input) => handlers.moveBoardCard(input));
  handle(createBoardRpc, (input) => handlers.createBoard(input));
  handle(updateBoardRpc, (input) => handlers.updateBoard(input));
  handle(deleteBoardRpc, (input) => handlers.deleteBoard(input));
  handle(addBoardColumnRpc, (input) => handlers.addBoardColumn(input));
  handle(removeBoardColumnRpc, (input) => handlers.removeBoardColumn(input));
  handle(createBoardCardRpc, (input) => handlers.createBoardCard(input));
  handle(milestonesRpc, (input) => handlers.milestones(input));
  handle(refCommitsRpc, (input) => handlers.refCommits(input));
  handle(branchesRpc, (input) => handlers.branches(input));
  handle(aheadBehindRpc, (input) => handlers.aheadBehind(input));
  handle(createBranchRpc, (input) => handlers.createBranch(input));
  handle(deleteBranchRpc, (input) => handlers.deleteBranch(input));
  handle(addCodeCommentRpc, (input) => handlers.addCodeComment(input));
  handle(referenceSearchRpc, (input) => handlers.referenceSearch(input));
  handle(markdownPreviewRpc, (input) => handlers.markdownPreview(input));
  handle(uploadRpc, (input) => handlers.upload(input));
  handle(searchRpc, (input) => handlers.search(input));
  handle(savedQueriesRpc, () => handlers.savedQueries());
  handle(saveQueryRpc, (input) => handlers.saveQuery(input));
  handle(deleteQueryRpc, (input) => handlers.deleteQuery(input));
  handle(runPipelineRpc, (input) => handlers.runPipeline(input));
  handle(mergeRequestActionRpc, (input) => handlers.mergeRequestAction(input));
  handle(applySuggestionRpc, (input) => handlers.applySuggestion(input));
  handle(toggleReactionRpc, (input) => handlers.toggleReaction(input));
  handle(draftsRpc, (input) => handlers.drafts(input));
  handle(addDraftRpc, (input) => handlers.addDraft(input));
  handle(deleteDraftRpc, (input) => handlers.deleteDraft(input));
  handle(submitReviewRpc, (input) => handlers.submitReview(input));
  handle(createIssueRpc, (input) => handlers.createIssue(input));
  handle(createMergeRequestRpc, (input) => handlers.createMergeRequest(input));
  handle(agentPromptRpc, (input) => handlers.agentPrompt(input));
  handle(attachmentSearchRpc, (input) => handlers.attachmentSearch(input));
  handle(resolveRpc, (input) => handlers.resolve(input));
  handle(imageRpc, (input) => handlers.image(input));
  handle(pipelineRpc, (input) => handlers.pipeline(input));
  handle(jobLogRpc, (input) => handlers.jobLog(input));
  handle(jobActionRpc, (input) => handlers.jobAction(input));
  handle(pipelineActionRpc, (input) => handlers.pipelineAction(input));
  handle(todoDoneRpc, (input) => handlers.todoDone(input));
  handle(clientLogRpc, ({ message }) => {
    console.error(`[gitlab client] ${message}`);
    return { ok: true as const };
  });
  const features = server.registerSettings(featureSettings);
  const agentTools = createAgentTools({
    auth: deps,
    handlers,
    hosts: async () => (await listAccounts()).hosts,
    access: async () => {
      const state = await features.read();
      return state.status === "ready"
        ? { read: state.values.agentTools, write: state.values.agentWrites }
        : { read: false, write: false };
    },
  });
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose === "history" || !request.capabilities.tools) {
      return;
    }
    try {
      const tools = await agentTools(request.cwd);
      return tools.length ? { ...request, tools: [...request.tools, ...tools] } : undefined;
    } catch (error) {
      console.error("[gitlab] Could not attach the agent tools:", error);
      return;
    }
  });
  return () => {};
}
