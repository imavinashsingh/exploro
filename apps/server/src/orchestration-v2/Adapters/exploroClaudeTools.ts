// Claude Code built-ins a QA chat has no use for. Their definitions go with every model request:
// leaving them out cut the first request by about 14.5K tokens (Claude Code 2.1.331).
// Monitor, TaskStop, Agent, SendMessage, ScheduleWakeup and the plan mode tools stay available.
export const EXPLORO_REMOVED_CLAUDE_TOOLS: ReadonlyArray<string> = [
  "Artifact",
  "ArtifactComments",
  "ArtifactData",
  "CronCreate",
  "CronDelete",
  "CronList",
  "DesignSync",
  "EnterWorktree",
  "ExitWorktree",
  "ListAgents",
  "NotebookEdit",
  "PushNotification",
  "RemoteTrigger",
  "ReportFindings",
  "SendToProject",
  "SendToProjectContext",
];
