import assert from "node:assert/strict";
import test from "node:test";

import { enrolmentBodyForApi } from "./enrolment-guard.mjs";
import {
  createProviderEnrolmentUpstream,
  enrolmentUpstreamAuthError,
  missingClerkSessionToken,
  providerApiHeaders,
  resolveEnrolmentActor
} from "./enrolment-auth.mjs";

function clerkUser({
  id = "user_provider",
  role = "provider",
  providerName = "Bela Beauty College",
  email = "agent@provider.test",
  firstName = "Alex",
  lastName = "Agent"
} = {}) {
  return {
    id,
    firstName,
    lastName,
    publicMetadata: { role, providerName },
    primaryEmailAddress: { emailAddress: email }
  };
}

const bela = resolveEnrolmentActor(
  clerkUser({ providerName: "Bela Beauty College" })
);
const oca = resolveEnrolmentActor(
  clerkUser({
    id: "user_oca",
    providerName: "Online Courses Australia",
    email: "agent@onlinecourses.test"
  })
);

function enrolmentInput(overrides = {}) {
  return {
    idempotency_key: "11111111-1111-4111-8111-111111111111",
    education_provider: "Bela Beauty College",
    provider_id: "001FORGED",
    provider_name: "Someone else",
    course_name: "Certificate IV in Beauty",
    student: {
      first_name: "Ada",
      last_name: "Student",
      email: "ada@example.test",
      mobile: "021000000"
    },
    plan: {
      amount: "100.00",
      upfront_payment: "0",
      first_payment_date: "2026-10-15",
      payment_frequency: "Monthly",
      term_months: 12
    },
    payer: { student_is_payer: true },
    verbal_consent: true,
    ...overrides
  };
}

test("enrolment actor requires Clerk publicMetadata role=provider and providerName", () => {
  assert.equal(resolveEnrolmentActor(null).status, 401);
  assert.equal(resolveEnrolmentActor(clerkUser({ role: "" })).status, 403);
  assert.equal(
    resolveEnrolmentActor(clerkUser({ role: "admin", providerName: "" }))
      .status,
    403
  );
  assert.equal(
    resolveEnrolmentActor(clerkUser({ providerName: "" })).status,
    403
  );
  assert.equal(
    resolveEnrolmentActor(clerkUser({ email: "" })).status,
    403
  );

  assert.equal(bela.ok, true);
  assert.equal(bela.role, "provider");
  assert.equal(bela.providerName, "Bela Beauty College");
  assert.equal(oca.providerName, "Online Courses Australia");
});

test("missing Clerk session tokens fail closed before the API is called", async () => {
  assert.equal(missingClerkSessionToken(""), true);
  assert.equal(missingClerkSessionToken("   "), true);
  assert.equal(enrolmentUpstreamAuthError({ sessionToken: "", apiKey: "k" }).status, 401);

  let called = 0;
  const result = await createProviderEnrolmentUpstream({
    apiBase: "https://studentpay-nz-api-sandbox.vercel.app",
    apiKey: "portal-test-key",
    sessionToken: "",
    actor: bela,
    agentName: "Alex Agent",
    body: enrolmentBodyForApi(enrolmentInput()),
    fetchImpl: async () => {
      called += 1;
      throw new Error("API must not be called");
    }
  });

  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.equal(called, 0);
});

test("an invalid Clerk session token is forwarded and fails closed", async () => {
  let sent;

  const result = await createProviderEnrolmentUpstream({
    apiBase: "https://studentpay-nz-api-sandbox.vercel.app",
    apiKey: "portal-test-key",
    sessionToken: "invalid.token.value",
    actor: bela,
    agentName: "Alex Agent",
    body: enrolmentBodyForApi(enrolmentInput()),
    fetchImpl: async (url, init) => {
      sent = { url, headers: init.headers, body: JSON.parse(init.body) };
      return {
        ok: false,
        status: 401,
        json: async () => ({
          success: false,
          error: {
            code: "INVALID_CLERK_TOKEN",
            message: "Authentication failed"
          }
        })
      };
    }
  });

  assert.equal(sent.headers.Authorization, "Bearer invalid.token.value");
  assert.equal(sent.headers["x-studentpay-portal-enrolment-key"], "portal-test-key");
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.equal(result.code, "INVALID_CLERK_TOKEN");
});

test("a forged request-body provider cannot override the verified provider", async () => {
  let sent;

  const result = await createProviderEnrolmentUpstream({
    apiBase: "https://studentpay-nz-api-sandbox.vercel.app",
    apiKey: "portal-test-key",
    sessionToken: "session.jwt",
    actor: oca,
    agentName: "Alex Agent",
    body: enrolmentBodyForApi(enrolmentInput()),
    fetchImpl: async (url, init) => {
      sent = { headers: init.headers, body: JSON.parse(init.body) };
      return {
        ok: true,
        status: 201,
        json: async () => ({
          success: true,
          enrolment: { education_provider: "Online Courses Australia" }
        })
      };
    }
  });

  assert.equal(result.ok, true);
  assert.equal(
    sent.headers["x-studentpay-provider-name"],
    "Online Courses Australia"
  );
  assert.equal(sent.headers["x-studentpay-agent-user-id"], "user_oca");
  assert.equal(sent.body.provider_name, undefined);
  assert.equal(sent.body.provider_id, undefined);
  assert.equal(sent.body.education_provider, undefined);
  assert.equal(result.enrolment.education_provider, "Online Courses Australia");
});

test("Bela and OCA use the same verified-identity headers", () => {
  const belaHeaders = providerApiHeaders({
    sessionToken: "bela.jwt",
    apiKey: "portal-test-key",
    providerName: bela.providerName,
    agentEmail: bela.email,
    agentName: bela.agentName,
    userId: bela.user.id
  });
  const ocaHeaders = providerApiHeaders({
    sessionToken: "oca.jwt",
    apiKey: "portal-test-key",
    providerName: oca.providerName,
    agentEmail: oca.email,
    agentName: oca.agentName,
    userId: oca.user.id
  });

  assert.equal(belaHeaders.Authorization, "Bearer bela.jwt");
  assert.equal(ocaHeaders.Authorization, "Bearer oca.jwt");
  assert.equal(belaHeaders["x-studentpay-provider-name"], "Bela Beauty College");
  assert.equal(
    ocaHeaders["x-studentpay-provider-name"],
    "Online Courses Australia"
  );
});

test("the server enrolment key stays on the server headers, not the body", async () => {
  let sent;

  await createProviderEnrolmentUpstream({
    apiBase: "https://studentpay-nz-api-sandbox.vercel.app",
    apiKey: "portal-test-key",
    sessionToken: "session.jwt",
    actor: bela,
    agentName: "Alex Agent",
    body: enrolmentBodyForApi(enrolmentInput()),
    fetchImpl: async (url, init) => {
      sent = { headers: init.headers, body: JSON.parse(init.body) };
      return {
        ok: true,
        status: 201,
        json: async () => ({ success: true, enrolment: {} })
      };
    }
  });

  assert.equal(sent.headers["x-studentpay-portal-enrolment-key"], "portal-test-key");
  assert.equal(sent.body.api_key, undefined);
  assert.equal(sent.body.portal_enrolment_api_key, undefined);
});
