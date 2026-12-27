// Workspace-scoped quota locking. Every count+create quota operation takes
// this row lock so concurrent requests cannot overshoot a plan limit.

import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { ApiHttpError } from "@/lib/contracts/http";

export async function withWorkspaceLock<T>(
  workspaceId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId} FOR UPDATE
    `;
    if (rows.length === 0) {
      throw new ApiHttpError("NOT_FOUND", "Workspace not found.", false);
    }
    return fn(tx);
  });
}
