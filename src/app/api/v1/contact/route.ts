import { z } from "zod";
import { handler, ok, ApiHttpError } from "@/lib/contracts/http";
import { clientIp } from "@/lib/auth/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import { sendContactEmail } from "@/lib/domain/email/service";

const ContactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().email().max(320),
  topic: z.enum(["GENERAL", "ENTERPRISE", "BILLING", "SECURITY", "ISSUER"]).default("GENERAL"),
  subject: z.string().trim().max(180).optional().default(""),
  message: z.string().trim().min(10).max(4000),
});

/** Public contact / enterprise inquiry intake. Emails the support inbox; never
 * pretends delivery succeeded when email is unconfigured. */
export const POST = handler(async ({ req, requestId }) => {
  const quota = await rateLimit({ key: `contact:${clientIp(req)}`, limit: 5, windowMs: 10 * 60_000 });
  if (!quota.allowed) throw new ApiHttpError("RATE_LIMITED", "Too many messages. Try again shortly.", true);

  const parsed = ContactSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ApiHttpError("VALIDATION_FAILED", issue?.message ?? "Provide a name, email and message of at least 10 characters.", false);
  }

  const result = await sendContactEmail(parsed.data);
  if (!result.delivered) {
    if (result.provider === "none") {
      throw new ApiHttpError("CONFIGURATION_REQUIRED", "Contact email is not configured on this deployment. Email product@foundrysignal.aiazimara.com directly.", false);
    }
    throw new ApiHttpError("PROVIDER_UNAVAILABLE", "The contact email could not be sent. Try again or email product@foundrysignal.aiazimara.com.", true);
  }

  return { payload: ok({ sent: true }, requestId) };
});
