import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import { createRegistry, defineExtension, Harness, section, type Storage } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { createReadTool, createBashTool } from "@earendil-works/pi-durable/tools";
import { createWorkflow, type WorkflowDependencies } from "./workflow.js";
import { Repositories } from "./state.js";

export async function openReviewer(storage: Storage, models: Models, dependencies: WorkflowDependencies, context: Context = BACKGROUND_CONTEXT) {
  const sandbox = new CodemodeSandbox();
  const registry = createRegistry();
  const read = createReadTool();
  const bash = createBashTool();
  const codemode = createCodemodeExtension({ sandbox, models: false });
  const workflow = createWorkflow({ ...dependencies, agent: { ...dependencies.agent, tools: [read, bash, ...(codemode.tools ?? [])] } });
  registry.install(defineExtension({ name: "review-tools", tools: [read, bash] }));
  registry.install(codemode);
  registry.install(defineExtension({
    name: "wormtamer", tasks: [workflow.task],
    sections: [
      section("cwd", (input) => input.env?.cwd),
      section("repositories", async (input, ctx) => {
        const data = await input.read.snapshot(Repositories, input.conversationId, ctx);
        return data?.repositories.length ? JSON.stringify(data.repositories) : undefined;
      }),
      section("workspace_restoration", async (input, ctx) => {
        const data = await input.read.snapshot(Repositories, input.conversationId, ctx);
        return data?.restored ? "This workspace was rebuilt at the recorded repository revisions to continue the saved review. Previous local edits, generated files, home-directory changes, temporary files and command-output spill files were not restored. Earlier tool results describe the previous workspace." : undefined;
      }),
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
