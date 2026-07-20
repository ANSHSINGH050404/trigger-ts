import { and, count, eq, gte } from "drizzle-orm";
import { BETA_LIMITS } from "@stepwise/protocol";
import { projects, runs, waitTokens, workerSessions } from "@stepwise/db";
import { db } from "../db";

export class ApiLimitError extends Error {
  status = 429 as const;
  constructor(
    public limit: string,
    message?: string,
  ) {
    super(message ?? `Limit exceeded: ${limit}`);
    this.name = "ApiLimitError";
  }
}

export async function assertProjectLimit(userId: string) {
  const [{ value }] = await db
    .select({ value: count() })
    .from(projects)
    .where(eq(projects.userId, userId));
  if (Number(value) >= BETA_LIMITS.projectsPerUser) {
    throw new ApiLimitError(
      "projectsPerUser",
      `Beta limit: max ${BETA_LIMITS.projectsPerUser} projects per user`,
    );
  }
}

export async function assertPayloadSize(payload: unknown) {
  const bytes = Buffer.byteLength(JSON.stringify(payload ?? {}), "utf8");
  if (bytes > BETA_LIMITS.payloadMaxBytes) {
    throw new ApiLimitError(
      "payloadMaxBytes",
      `Payload exceeds ${BETA_LIMITS.payloadMaxBytes} bytes`,
    );
  }
}

export async function assertStepOutputSize(output: unknown) {
  const bytes = Buffer.byteLength(JSON.stringify(output ?? null), "utf8");
  if (bytes > BETA_LIMITS.stepOutputMaxBytes) {
    throw new ApiLimitError(
      "stepOutputMaxBytes",
      `Step output exceeds ${BETA_LIMITS.stepOutputMaxBytes} bytes`,
    );
  }
}

export async function assertMonthlyRuns(environmentId: string) {
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const [{ value }] = await db
    .select({ value: count() })
    .from(runs)
    .where(
      and(eq(runs.environmentId, environmentId), gte(runs.createdAt, monthStart)),
    );
  if (Number(value) >= BETA_LIMITS.runsPerMonth) {
    throw new ApiLimitError(
      "runsPerMonth",
      `Beta limit: max ${BETA_LIMITS.runsPerMonth} runs per month`,
    );
  }
}

export async function assertOpenWaitTokens(environmentId: string) {
  const [{ value }] = await db
    .select({ value: count() })
    .from(waitTokens)
    .innerJoin(runs, eq(waitTokens.runId, runs.id))
    .where(
      and(eq(runs.environmentId, environmentId), eq(waitTokens.status, "pending")),
    );
  if (Number(value) >= BETA_LIMITS.openWaitTokensPerEnv) {
    throw new ApiLimitError("openWaitTokensPerEnv");
  }
}

export async function assertWorkerCount(environmentId: string) {
  const [{ value }] = await db
    .select({ value: count() })
    .from(workerSessions)
    .where(
      and(
        eq(workerSessions.environmentId, environmentId),
        eq(workerSessions.active, true),
      ),
    );
  if (Number(value) >= BETA_LIMITS.workersPerEnv) {
    throw new ApiLimitError(
      "workersPerEnv",
      `Beta limit: max ${BETA_LIMITS.workersPerEnv} workers per environment`,
    );
  }
}
