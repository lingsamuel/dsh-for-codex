import { CodexFileUploadRuntime } from './native-dsh/file-upload.js'
import { installCodexFileScope } from './native-dsh/dual-workspace-files.js'
import { createHistoryCatalog } from './catalog.js'
import { createCodexControllers } from './native-dsh/controllers.js'
import { installLiveStatus } from './native-dsh/live-status.jsx'
import { installMessageSearch } from './native-dsh/message-search.jsx'
import { installArchiveView } from './native-dsh/archive-view.jsx'
import { installTurnChanges } from './native-dsh/turn-changes.jsx'
import { installTurnFork } from './native-dsh/turn-fork.jsx'
import { installForkFeedback } from './native-dsh/fork-feedback.jsx'
import { installTurnRevert } from './native-dsh/turn-revert.jsx'
import { installMessageEdit } from './native-dsh/message-edit.jsx'
import { installFileDownloads } from './native-dsh/file-downloads.jsx'
import { installCommands } from './native-dsh/commands.jsx'
import { installPlanDocuments } from './native-dsh/plan-document.jsx'
import { installModelPicker } from './native-dsh/model-picker.js'
import { installCodexSettings } from './native-dsh/codex-settings.jsx'
import { installHistoryPreferences } from './native-dsh/history-preferences.jsx'
import { installThreadTitleSettings } from './native-dsh/thread-title-settings.jsx'
import { installThreadTitleHistory } from './native-dsh/thread-title-history.jsx'
import { installReadReceipts } from './native-dsh/read-receipts.jsx'
import { installComposer } from './native-dsh/composer.jsx'
import { installAccountQuota } from './native-dsh/account-quota.jsx'
import { installCodexQuestions } from './native-dsh/question-ui.jsx'
import { installCodexApprovals } from './native-dsh/approval-ui.jsx'
import { installVisualizePreview } from './native-dsh/visualize-preview.jsx'
import { installSubagentActivity } from './native-dsh/subagent-activity.jsx'
import { installProjectWorkspaces } from './native-dsh/project-workspaces.js'
import { installFileReferences } from './native-dsh/file-references.js'
import { installWorkspaceLinks } from './native-dsh/workspace-links.jsx'
import { installHistoryDetails } from './native-dsh/history-details.jsx'
import { installThreadReferences } from './native-dsh/thread-references.jsx'
import { installPermissions } from './native-dsh/permissions.js'
import { installBackgroundTerminals } from './native-dsh/background-terminals.jsx'
import { installSidebarTerminals } from './native-dsh/sidebar-terminal.js'
import { installCodexSkills } from './native-dsh/skills.js'
import { installCodexCapabilities } from './native-dsh/codex-capabilities.jsx'
import { installCodexMcpInteractions } from './native-dsh/mcp-interaction.jsx'
import { installWorktrees } from './native-dsh/worktree.jsx'
import { installSidebarBrand } from './native-dsh/branding.jsx'
import { installTrajectory } from './native-dsh/trajectory.jsx'
import { installCodexSchedule } from './native-dsh/schedule.js'

/** 为 DSH 提供 Codex 会话来源及按启动顺序挂载的专属控件。 */
export function createCodexAdapter(ctx, signal, standalone) {
  if (!standalone) installCodexFileScope(ctx)
  const catalog = createHistoryCatalog(signal)
  ctx.slots.provideRoot({ hooks: { codexHistory: catalog.store } })
  // 复用原生上传组件，文件走 Codex 的独立路由。
  ctx.plugin(CodexFileUploadRuntime)
  if (standalone) {
    installSidebarBrand(ctx)
    installCodexFileScope(ctx, false)
  }
  installComposer(ctx, catalog.store)
  installAccountQuota(ctx, catalog.accountRateLimits)
  const moveSidebarTerminals = installSidebarTerminals(ctx)
  const controllers = createCodexControllers(ctx, catalog, installForkFeedback(ctx), moveSidebarTerminals)
  const { sessions, workspaces, startupReady, deleteSession } = controllers
  return {
    sessions,
    workspaces,
    startupReady,
    start() {
      controllers.start()
      installCodexSchedule(ctx, signal)
    },
    installControls() {
      installTrajectory(ctx)
      installProjectWorkspaces(ctx, catalog)
      installFileReferences(ctx, catalog.store)
      installWorkspaceLinks(ctx)
      installHistoryDetails(ctx)
      installThreadTitleHistory(ctx)
      installThreadReferences(ctx, catalog, signal)
      installCodexSkills(ctx)
      installCodexCapabilities(ctx)
      installWorktrees(ctx, catalog)
      installPermissions(ctx, catalog.store, signal)
      installCodexQuestions(ctx)
      installCodexApprovals(ctx)
      installCodexMcpInteractions(ctx)
      installLiveStatus(ctx, catalog.store)
      installMessageSearch(ctx)
      installArchiveView(ctx, deleteSession)
      installTurnChanges(ctx)
      installVisualizePreview(ctx)
      installSubagentActivity(ctx, catalog)
      installTurnFork(ctx)
      installTurnRevert(ctx)
      installMessageEdit(ctx)
      installFileDownloads(ctx)
      const { modelCatalog, loadModelCatalog } = installModelPicker(ctx, signal)
      installCodexSettings(ctx, loadModelCatalog)
      installHistoryPreferences(ctx, signal)
      installThreadTitleSettings(ctx, signal, modelCatalog, loadModelCatalog)
      installCommands(ctx)
      installPlanDocuments(ctx)
      installBackgroundTerminals(ctx, catalog.backgroundTerminals)
      installReadReceipts(ctx, catalog)
    },
  }
}
