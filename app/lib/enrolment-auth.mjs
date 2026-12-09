/**
 * Provider Portal → NZ API enrolment auth.
 *
 * The API verifies the Clerk session JWT when PROVIDER_PORTAL_CLERK_SECRET_KEY
 * (or SANDBOX_PROVIDER_PORTAL_CLERK_SECRET_KEY) is set, then reads
 * publicMetadata.role and publicMetadata.providerName from that user.
 * The server-to-server PORTAL_ENROLMENT_API_KEY is still sent; the API
 * requires it only when the Clerk secret is unset. Request-body provider
 * fields are never an identity source.
 */

const SIGNED_IN_ERROR = "You must be signed in.";
const NOT_AUTHORISED =
  "This account is not authorised to create an enrolment.";
const UNAVAILABLE =
  "New enrolment is not available in this environment. Use your existing enrolment form.";
const CREATE_FAILED =
  "The enrolment could not be created. Try again, or use your existing enrolment form.";

export function agentNameFromUser(user) {
  const first = String(user?.firstName || "").trim();
  const last = String(user?.lastName || "").trim();
  const combined = [first, last].filter(Boolean).join(" ");
  return combined || String(user?.fullName || "").trim();
}

export function sessionEmailFromUser(user) {
  return String(user?.primaryEmailAddress?.emailAddress || "")
    .trim()
    .toLowerCase();
}

/**
 * Same contract as the API resolveProviderActor: role=provider and a
 * non-empty providerName on Clerk publicMetadata. Admin is not a provider.
 */
export function resolveEnrolmentActor(user) {
  if (!user) {
    return {
      ok: false,
      status: 401,
      error: SIGNED_IN_ERROR
    };
  }

  const role = String(user.publicMetadata?.role || "").trim();
  const providerName = String(user.publicMetadata?.providerName || "").trim();

  if (role !== "provider" || !providerName) {
    return {
      ok: false,
      status: 403,
      error: NOT_AUTHORISED
    };
  }

  const email = sessionEmailFromUser(user);

  if (!email) {
    return {
      ok: false,
      status: 403,
      error: NOT_AUTHORISED
    };
  }

  return {
    ok: true,
    user,
    role,
    providerName,
    agentName: agentNameFromUser(user),
    email
  };
}

export function clerkSessionToken(value) {
  return String(value || "").trim();
}

export function missingClerkSessionToken(value) {
  return !clerkSessionToken(value);
}

export function enrolmentUpstreamAuthError({ sessionToken, apiKey } = {}) {
  if (missingClerkSessionToken(sessionToken)) {
    return {
      ok: false,
      status: 401,
      error: SIGNED_IN_ERROR
    };
  }

  if (!String(apiKey || "").trim()) {
    return {
      ok: false,
      status: 503,
      error: UNAVAILABLE
    };
  }

  return null;
}

/**
 * Headers the API authenticateProviderPortalRequest accepts.
 * Authorization is the Clerk session JWT. Identity headers are the
 * verified portal session, used only if the API has no Clerk secret.
 */
export function providerApiHeaders({
  sessionToken,
  apiKey,
  providerName,
  agentEmail,
  agentName,
  userId,
  json = true
} = {}) {
  const headers = {
    "x-studentpay-portal-enrolment-key": String(apiKey || ""),
    "x-studentpay-provider-name": String(providerName || ""),
    "x-studentpay-agent-email": String(agentEmail || "").trim().toLowerCase(),
    "x-studentpay-agent-name": String(agentName || ""),
    "x-studentpay-agent-user-id": String(userId || "")
  };

  if (json) {
    headers["Content-Type"] = "application/json";
  }

  const token = clerkSessionToken(sessionToken);

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  return headers;
}

export async function createProviderEnrolmentUpstream({
  apiBase,
  apiKey,
  sessionToken,
  actor,
  agentName,
  body,
  fetchImpl = fetch
} = {}) {
  const authError = enrolmentUpstreamAuthError({ sessionToken, apiKey });

  if (authError) {
    return authError;
  }

  const base = String(apiBase || "").replace(/\/$/, "");

  if (!base) {
    return {
      ok: false,
      status: 503,
      error: UNAVAILABLE
    };
  }

  let upstream;

  try {
    upstream = await fetchImpl(`${base}/v1/provider/enrolments`, {
      method: "POST",
      headers: providerApiHeaders({
        sessionToken,
        apiKey,
        providerName: actor?.providerName,
        agentEmail: actor?.email,
        agentName,
        userId: actor?.user?.id
      }),
      body: JSON.stringify(body || {}),
      cache: "no-store"
    });
  } catch {
    return {
      ok: false,
      status: 502,
      error: CREATE_FAILED
    };
  }

  const payload = await upstream.json().catch(() => ({}));

  if (!upstream.ok || !payload.success) {
    return {
      ok: false,
      status: upstream.status || 502,
      error:
        payload?.error?.message || CREATE_FAILED,
      field: payload?.error?.field || null,
      code: payload?.error?.code || null
    };
  }

  return {
    ok: true,
    status: upstream.status,
    enrolment: payload.enrolment
  };
}
