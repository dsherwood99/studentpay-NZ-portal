import { auth, currentUser } from "@clerk/nextjs/server";

import {
  createProviderEnrolmentUpstream,
  resolveEnrolmentActor
} from "../../lib/enrolment-auth.mjs";
import {
  enrolmentBodyForApi,
  portalEnrolmentAllowed
} from "../../lib/enrolment-guard.mjs";

function availability(userId = "") {
  return portalEnrolmentAllowed({
    studentPayEnv: process.env.STUDENTPAY_ENV || "",
    apiBaseUrl: process.env.STUDENTPAY_API_BASE_URL || "",
    flag: process.env.PROVIDER_ENROLMENT_ENABLED || "",
    userId,
    canaryUserIds: process.env.PROVIDER_ENROLMENT_CANARY_USER_IDS || "",
    mode: process.env.PROVIDER_ENROLMENT_MODE || ""
  });
}

async function authorisedProvider() {
  return resolveEnrolmentActor(await currentUser());
}

async function sessionTokenFromAuth() {
  const { getToken } = await auth();
  return getToken();
}

export async function GET() {
  const user = await currentUser();
  const gate = availability(user?.id || "");

  if (!gate.enabled) {
    return Response.json({ success: true, enabled: false });
  }

  const session = await authorisedProvider();

  if (!session.ok) {
    return Response.json(
      { success: false, enabled: false, error: session.error },
      { status: session.status }
    );
  }

  return Response.json({
    success: true,
    enabled: true,
    providerName: session.providerName,
    agentName: session.agentName,
    needsAgentName: !session.agentName
  });
}

export async function POST(request) {
  const user = await currentUser();
  const gate = availability(user?.id || "");

  if (!gate.enabled) {
    return Response.json(
      {
        success: false,
        error:
          "New enrolment is not available in this environment. Use your existing enrolment form."
      },
      { status: 403 }
    );
  }

  const session = await authorisedProvider();

  if (!session.ok) {
    return Response.json(
      { success: false, error: session.error },
      { status: session.status }
    );
  }

  let input;

  try {
    input = await request.json();
  } catch {
    return Response.json(
      { success: false, error: "The enrolment could not be read. Try again." },
      { status: 400 }
    );
  }

  const body = enrolmentBodyForApi(input);
  const sessionName = session.agentName;
  const fallbackName = String(body.agent_name || "").trim();
  const agentName = sessionName || fallbackName;

  if (!agentName) {
    return Response.json(
      {
        success: false,
        error: "Your name is not available on this account. Enter your name.",
        field: "agent_name"
      },
      { status: 400 }
    );
  }

  if (sessionName) {
    delete body.agent_name;
  }

  const result = await createProviderEnrolmentUpstream({
    apiBase: process.env.STUDENTPAY_API_BASE_URL || "",
    apiKey: process.env.PORTAL_ENROLMENT_API_KEY || "",
    sessionToken: await sessionTokenFromAuth(),
    actor: session,
    agentName,
    body
  });

  if (!result.ok) {
    return Response.json(
      {
        success: false,
        error: result.error,
        field: result.field || null
      },
      { status: result.status }
    );
  }

  return Response.json(
    { success: true, enrolment: result.enrolment },
    { status: result.status }
  );
}
