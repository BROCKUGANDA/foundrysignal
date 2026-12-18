import { NextResponse } from "next/server";
import { handler } from "@/lib/contracts/http";
import {
  SCIM_ERROR_SCHEMA,
  deleteScimUser,
  getScimUser,
  patchScimUser,
  scimAuthorized,
} from "@/lib/domain/account/scim";

function scimResponse(status: number, body: unknown, headers: Record<string, string> = {}): NextResponse {
  if (status === 204) return new NextResponse(null, { status, headers });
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

function resourceId(req: Parameters<Parameters<typeof handler>[0]>[0]["req"]): string {
  return req.nextUrl.pathname.split("/").filter(Boolean).pop() ?? "";
}

/** SCIM 2.0 Users resource: read, patch (active), replace and deprovision. */
export const GET = handler(async ({ req }) => {
  if (!scimAuthorized(req.headers.get("authorization"))) return unauthorized();
  const result = await getScimUser(resourceId(req));
  if (result.error) return scimResponse(result.error.status, { schemas: [SCIM_ERROR_SCHEMA], ...result.error });
  return scimResponse(200, result.resource);
});

export const PATCH = handler(async ({ req }) => {
  if (!scimAuthorized(req.headers.get("authorization"))) return unauthorized();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const result = await patchScimUser(resourceId(req), body);
  if (result.error) return scimResponse(result.error.status, { schemas: [SCIM_ERROR_SCHEMA], ...result.error });
  return scimResponse(200, result.resource);
});

export const PUT = handler(async ({ req }) => {
  if (!scimAuthorized(req.headers.get("authorization"))) return unauthorized();
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.active !== "boolean") {
    return scimResponse(400, { schemas: [SCIM_ERROR_SCHEMA], status: 400, detail: "PUT requires active." });
  }
  const result = await patchScimUser(resourceId(req), { Operations: [{ op: "replace", path: "active", value: body.active }] });
  if (result.error) return scimResponse(result.error.status, { schemas: [SCIM_ERROR_SCHEMA], ...result.error });
  return scimResponse(200, result.resource);
});

export const DELETE = handler(async ({ req }) => {
  if (!scimAuthorized(req.headers.get("authorization"))) return unauthorized();
  const result = await deleteScimUser(resourceId(req));
  if (result.error) return scimResponse(result.error.status, { schemas: [SCIM_ERROR_SCHEMA], ...result.error });
  return scimResponse(204, null);
});
