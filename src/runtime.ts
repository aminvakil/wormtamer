import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createRegistry, defineExtension, GenerationTask, Harness, hook, section, ToolTask, type HookApi, type Storage, type ToolHookCall } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createReadTool, createBashTool } from "@earendil-works/pi-durable/tools";
import { createWorkflow, type WorkflowDependencies } from "./workflow.js";
import { Repositories, Review } from "./state.js";

export async function openReviewer(storage: Storage, models: Models, dependencies: WorkflowDependencies, context: Context = BACKGROUND_CONTEXT) {
  const sandbox = new CodemodeSandbox();
  const registry = createRegistry();
  // Pi enables the installed tools by default. Wrap-up opts out with tools: [].
  registry.install(defineExtension({ name: "review-tools", tools: [createReadTool(), createBashTool()] }));
  registry.install(createCodemodeExtension({ sandbox, models: false }));
  const workflow = createWorkflow(dependencies, storage);
  async function logActivity(event: string, api: HookApi, ctx: Context, fields: Record<string, string | number> = {}) {
    if (dependencies.config.log_level !== "debug") return;
    try {
      // Ownership, unlike fork ancestry or the active slot, identifies this attempt.
      const owner = (await storage.conversation(api.conversationId, ctx))?.owner;
      if (!owner) return;
      const job = await api.snapshot(Review, owner.conversationId, ctx);
      if (!job) return;
      dependencies.log("debug", event, {
        key: job.key, project: job.projectPath, mr: job.iid,
        reviewTask: owner.taskId, conversation: api.conversationId, task: api.taskId, ...fields,
      });
    } catch {
      // A failing beforeTool hook blocks execution; logging must never do that.
    }
  }
  const toolFields = (call: ToolHookCall): Record<string, string | number> => ({
    // Unknown names and call IDs are model-controlled, so don't copy them to logs.
    tool: ["read", "bash", "codemode"].includes(call.name) ? call.name : "unknown",
    ...(call.parent ? { parentTask: call.parent.taskId } : {}),
  });
  registry.install(defineExtension({
    name: "wormtamer", tasks: [workflow.task],
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async (_request, api, ctx) => {
          await workflow.beforeRequest(api, ctx);
          await logActivity("review_model_started", api, ctx);
          return undefined;
        },
        afterResponse: (message, api, ctx) => logActivity("review_model_finished", api, ctx, {
          outcome: message.stopReason === "error" || message.stopReason === "aborted" ? message.stopReason : "success",
          stopReason: message.stopReason,
          ...(message.durationMs === undefined ? {} : { durationMs: message.durationMs }),
        }),
      }),
      hook(ToolTask, {
        beforeTool: async (call, api, ctx) => {
          await logActivity("review_tool_started", api, ctx, toolFields(call));
          return undefined;
        },
        afterTool: async (call, result, api, ctx) => {
          await logActivity("review_tool_finished", api, ctx, {
            ...toolFields(call), outcome: result.isError ? "error" : "success",
          });
          return undefined;
        },
      }),
    ],
    sections: [
      section("review_instructions", () => dependencies.config.review_instructions),
      section("cwd", (input) => input.env?.cwd),
      section("repositories", async (input, ctx) => {
        const data = await input.read.snapshot(Repositories, input.conversationId, ctx);
        return data?.repositories.length ? JSON.stringify(data.repositories) : undefined;
      }),
      section("workspace_restoration", async (input, ctx) => {
        const data = await input.read.snapshot(Repositories, input.conversationId, ctx);
        // Wrap-up releases the VM. Keep the notice already shown, not a new VM generation.
        if (!input.agent.tools.length) {
          const shown = input.shown.workspace_restoration;
          if (shown !== undefined || !data?.restored) return shown;
        }
        if (!input.env) return;
        // Pi only appends a section when its text changes, including across restarts.
        const generation = dependencies.environments.restorationId(input.env.cwd, data?.restored);
        if (!generation) return;
        return `<workspace_restoration>\nThe workspace was rebuilt at the recorded repository revisions (generation ${generation}). Local edits, generated files, home-directory changes, temporary files and command-output spill files from the previous VM were not restored. Earlier tool results may describe that VM.\n</workspace_restoration>`;
      }, { tag: false }), // input.shown already includes the tags.
    ],
  }));
  let opened: Harness | undefined;
  try {
    opened = await Harness.open(storage, {
      models, registry,
      env: ({ cwd }) => cwd ? dependencies.environments.env(cwd) : undefined,
      onReport: (report) => dependencies.log("warn", "runtime_report", {
        category: report.kind, ...("task" in report && report.task ? { task: report.task.id } : {}),
      }),
    }, context);
    await workflow.initialize(opened, context);
  } catch (error) {
    try {
      if (opened) await opened.close(BACKGROUND_CONTEXT);
      else await storage.close(BACKGROUND_CONTEXT);
    } finally { await sandbox.close(); }
    throw error;
  }
  const harness = opened;
  return {
    harness,
    reconcile: (ctx: Context) => workflow.reconcile(harness, ctx),
    retry: (key: string, ctx: Context) => workflow.retry(harness, key, ctx),
    continueReview: (key: string, taskId: number, ctx: Context) => workflow.continueReview(harness, key, taskId, ctx),
    async close() {
      try { await harness.close(BACKGROUND_CONTEXT); }
      finally { await sandbox.close(); }
    },
  };
}
