import { z } from "zod";

const VentureQuerySchema = z.object({
  q: z.string().max(200).optional(),
  category: z.string().max(32).optional(),
  status: z.string().max(32).optional(),
  ecosystem: z.string().max(32).optional(),
  hasToken: z.enum(["true", "false"]).optional(),
  hasRepo: z.enum(["true", "false"]).optional(),
  sort: z.enum(["RECENT", "NAME", "ACTIVITY"]).optional(),
  cursor: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(60).optional(),
});

export interface VentureQuery {
  q?: string;
  category?: string;
  status?: string;
  ecosystem?: string;
  hasToken?: boolean;
  hasRepo?: boolean;
  sort?: "RECENT" | "NAME" | "ACTIVITY";
  cursor?: number;
  limit?: number;
}

/** Validates /ventures and /dev/ventures query parameters; invalid values throw ZodError -> 422. */
export function parseVentureQuery(sp: URLSearchParams): VentureQuery {
  const raw = Object.fromEntries(sp.entries());
  const parsed = VentureQuerySchema.parse(raw);
  return {
    q: parsed.q || undefined,
    category: parsed.category || undefined,
    status: parsed.status || undefined,
    ecosystem: parsed.ecosystem || undefined,
    hasToken: parsed.hasToken === "true",
    hasRepo: parsed.hasRepo === "true",
    sort: parsed.sort,
    cursor: parsed.cursor,
    limit: parsed.limit,
  };
}
