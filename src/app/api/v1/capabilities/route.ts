import { handler, ok } from "@/lib/contracts/http";
import { getTradingReadiness } from "@/lib/domain/trading/gates";
import { getPaystackStatus } from "@/lib/domain/billing/paystack";
import { isAiConfigured } from "@/lib/providers/ai";
import { oidcConfigured, samlConfigured, ssoProtocol } from "@/lib/auth/sso";
import { db } from "@/lib/db";
import { resolveSession } from "@/lib/auth/session";
import { EvmAdapter } from "@/lib/providers/evm";
import { mainnet, sepolia } from "viem/chains";

/** Capability registry — explicit feature-availability flags (Execution Rule 12). */
export const GET = handler(async ({ requestId }) => {
  const session = await resolveSession();
  const user = session ? await db.user.findUnique({ where: { id: session.userId } }) : null;
  // Detailed capability data (env var names, provider config, trading review
  // gates) is platform-administrator-only. Everyone else gets the public
  // availability flags that the shell footer needs — nothing that reads as an
  // owner/admin control surface.
  const isPlatformAdmin =
    !!user && (user.platformRole === "PLATFORM_ADMIN" || user.platformRole === "MODERATOR");
  // Trading availability is computed from the release-gate system, not a
  // hardcoded constant: all review gates APPROVED + kill switch CLEAR +
  // TRADING_ENABLED=true. Until then it reports GATED with the real reason.
  const trading = await getTradingReadiness();
  const billingStatus = await getPaystackStatus();
  const evmMainnet = new EvmAdapter({ chain: mainnet });
  const evmSepolia = new EvmAdapter({ chain: sepolia });
  const capabilities = {
    githubCollection: {
      available: !!process.env.GITHUB_TOKEN,
      level: process.env.GITHUB_TOKEN ? "AUTHENTICATED" : "UNAUTHENTICATED_RATE_LIMITED",
      requiredEnv: process.env.GITHUB_TOKEN ? [] : ["GITHUB_TOKEN"],
    },
    solanaOnchain: { available: true, level: "PUBLIC_RPC", requiredEnv: [], upgrade: "SOLANA_RPC_URL / HELIUS_API_KEY" },
    evmOnchain: {
      available: evmMainnet.isConfigured || evmSepolia.isConfigured,
      level: evmMainnet.isConfigured || evmSepolia.isConfigured ? "CONFIGURED_CHAIN_RPC" : "NOT_CONFIGURED",
      requiredEnv: [
        ...(!evmMainnet.isConfigured ? ["EVM_RPC_URL"] : []),
        ...(!evmSepolia.isConfigured ? ["EVM_SEPOLIA_RPC_URL"] : []),
      ],
    },
    marketData: { available: true, level: "JUPITER_LITE", requiredEnv: [] },
    tradingExecution: {
      available: trading.executionAllowed,
      level: trading.executionAllowed ? "ENABLED" : "GATED",
      reason: trading.executionAllowed
        ? "All review gates approved, kill switch clear, execution env flag set."
        : `Execution disabled pending release gates — ${trading.blockReason}.`,
      requiredEnv: trading.executionAllowed ? [] : ["TRADING_ENABLED=true"],
      reviewGatesComplete: trading.conditions.allReviewsApproved,
      killSwitchClear: trading.conditions.killSwitchClear,
    },
    billing: (() => {
      const status = billingStatus;
      return {
        available: status.configured,
        level: status.configured ? "CONFIGURED_PAYSTACK" : "NOT_CONFIGURED",
        provider: status.provider,
        checkoutReady: status.checkoutReady,
        webhookReady: status.webhookReady,
        requiredEnv: status.missingEnv,
        currency: status.currency,
        reason: status.configured
          ? "Paystack hosted checkout configured — payments are verified server-side before entitlement."
          : "Paystack checkout not configured — checkout surfaces an explicit configuration-required state; no payments are simulated.",
      };
    })(),
    email: (() => {
      const resend = !!process.env.RESEND_API_KEY;
      const smtp = !!process.env.SMTP_URL;
      return {
        available: resend || smtp,
        level: resend ? "CONFIGURED_RESEND" : smtp ? "CONFIGURED_SMTP" : "NOT_CONFIGURED",
        requiredEnv: resend || smtp ? [] : ["RESEND_API_KEY"],
        from: process.env.EMAIL_FROM ?? null,
      };
    })(),
    aiResearch: (() => {
      // Computed from real provider configuration, never assumed: a driver is
      // usable with AI_BASE_URL + AI_API_KEY, GITHUB_TOKEN (GitHub Models), or
      // a valid .z-ai-config file. Without one research runs fail explicitly.
      const available = isAiConfigured();
      return {
        available,
        level: available ? "REAL_LLM" : "NOT_CONFIGURED",
        requiredEnv: available
          ? []
          : [
              "CLOUDFLARE_API_TOKEN or AI_BASE_URL + AI_API_KEY + AI_MODEL or GITHUB_TOKEN or Z_AI_CONFIG (baseUrl + apiKey)",
            ],
        note: available
          ? "AI research analyst is configured."
          : "No AI provider credentials found; research runs fail with an explicit configuration error.",
      };
    })(),
    heliusIndexed: { available: !!process.env.HELIUS_API_KEY, level: process.env.HELIUS_API_KEY ? "CONFIGURED" : "NOT_CONFIGURED", requiredEnv: process.env.HELIUS_API_KEY ? [] : ["HELIUS_API_KEY"] },
    oauth: (() => {
      const github = !!(process.env.GITHUB_OAUTH_CLIENT_ID && process.env.GITHUB_OAUTH_CLIENT_SECRET);
      const google = !!(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET);
      const providers = [github ? "GITHUB" : null, google ? "GOOGLE" : null].filter(Boolean);
      const available = providers.length > 0;
      return {
        available,
        level: available ? "CREDENTIALS_CONFIGURED" : "NOT_CONFIGURED",
        providers,
        requiredEnv: available ? [] : ["GITHUB_OAUTH_CLIENT_ID/GITHUB_OAUTH_CLIENT_SECRET", "GOOGLE_OAUTH_CLIENT_ID/GOOGLE_OAUTH_CLIENT_SECRET"],
        note: available ? "OAuth sign-in is available." : "No OAuth provider configured.",
      };
    })(),
    sso: (() => {
      const protocol = ssoProtocol();
      const available = protocol !== null;
      const requiredEnv = [
        ...(oidcConfigured() ? [] : ["SSO_ISSUER_URL/SSO_CLIENT_ID/SSO_CLIENT_SECRET"]),
        ...(samlConfigured() ? [] : ["SAML_ENTRYPOINT_URL/SAML_ISSUER/SAML_IDP_CERT"]),
      ];
      return {
        available,
        level: !available ? "NOT_CONFIGURED" : protocol === "SAML" ? "CONFIGURED_SAML" : "CONFIGURED_OIDC",
        protocol,
        requiredEnv: available ? [] : requiredEnv,
      };
    })(),
    mfa: (() => {
      // TOTP is implemented in-process and needs the encryption key to store
      // secrets at rest. MFA_PROVIDER_KEY was a placeholder for an external
      // provider that does not exist here, so it must not report availability.
      const available = !!process.env.MFA_ENCRYPTION_KEY;
      return {
        available,
        level: available ? "CONFIGURED_TOTP" : "NOT_CONFIGURED",
        requiredEnv: available ? [] : ["MFA_ENCRYPTION_KEY"],
        note: available ? "Two-factor authentication is available." : "Two-factor authentication is unavailable.",
      };
    })(),
  };
  if (!isPlatformAdmin) {
    return {
      payload: ok(
        {
          public: true,
          tradingExecution: { available: capabilities.tradingExecution.available },
          billing: { available: capabilities.billing.available },
          githubCollection: { available: capabilities.githubCollection.available },
          solanaOnchain: { available: capabilities.solanaOnchain.available },
          evmOnchain: { available: capabilities.evmOnchain.available },
          marketData: { available: capabilities.marketData.available },
          email: { available: capabilities.email.available },
          oauth: { available: capabilities.oauth.available, providers: capabilities.oauth.providers },
          aiResearch: { available: capabilities.aiResearch.available },
          sso: { available: capabilities.sso.available, protocol: capabilities.sso.protocol },
        },
        requestId
      ),
    };
  }
  return { payload: ok(capabilities, requestId) };
});
