import { NextResponse } from "next/server";
import { handler } from "@/lib/contracts/http";
import { SCIM_ERROR_SCHEMA, createScimUser, listScimUsers, scimAuthorized } from "@/lib/domain/account/scim";

function scimResponse(status: number, body: unknown, headers: Record<string, string> = {}): NextResponse {
  return new NextResponse(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/scim+json", ...headers },
  });
}

function unauthorized(): NextResponse {
  return scimResponse(
    401,
    { schemas: [SCIM_ERROR_SCHEMA], status: 401, detail: "Invalid or missing SCIM bearer token." },
    { "www-authenticate": "Bearer" },
  );
}

/** SCIM 2.0 Users collection: list (with userName filter) and provision. */
export const GET = handler(async ({ req }) => {
  if (!scimAuthorized(req.headers.get("authorization"))) return unauthorized();
  const sp = req.nextUrl.searchParams;
  const startRaw = sp.get("startIndex");
  const countRaw = sp.get("count");
  const startIndex = startRaw === null ? undefined : Number(startRaw);
  const count = countRaw === null ? undefined : Number(countRaw);
  if (startRaw !== null && (startIndex === undefined || !Number.isInteger(startIndex) || startIndex < 1)) {
    return scimResponse(400, { schemas: [SCIM_ERROR_SCHEMA], status: 400, detail: "startIndex must be a positive integer." });
  }
  if (countRaw !== null && (count === undefined || !Number.isInteger(count) || count < 1 || count > 200)) {
    return scimResponse(400, { schemas: [SCIM_ERROR_SCHEMA], status: 400, detail: "count must be an integer between 1 and 200." });
  }
  const result = await listScimUsers({ filter: sp.get("filter"), startIndex, count });
  if (result.error) return scimResponse(result.error.status, { schemas: [SCIM_ERROR_SCHEMA], ...result.error });
  return scimResponse(200, result.list);
});

export const POST = handler(async ({ req }) => {
  if (!scimAuthorized(req.headers.get("authorization"))) return unauthorized();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = await createScimUser(body);
  if (result.error) return scimResponse(result.error.status, { schemas: [SCIM_ERROR_SCHEMA], ...result.error });
  return scimResponse(201, result.resource);
});
