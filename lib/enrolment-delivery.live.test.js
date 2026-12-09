import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  CLAIM_STALE_MS,
  claimForSend,
  createSalesforceTaskStore,
  UNKNOWN_SEND_OUTCOME,
} from './enrolment-delivery.js';

function sandboxEnv() {
  const username = String(process.env.NZ_SANDBOX_SF_USERNAME || '').trim();
  const clientId = String(process.env.NZ_SANDBOX_SF_CLIENT_ID || '').trim();
  const loginUrl = String(process.env.NZ_SANDBOX_SF_LOGIN_URL || '').trim().replace(/\/$/, '');
  const privateKey = String(process.env.NZ_SANDBOX_SF_PRIVATE_KEY || '').trim();
  const expectedOrgId = String(process.env.NZ_SANDBOX_SF_EXPECTED_ORG_ID || '').trim();
  if (!username || !clientId || !loginUrl || !privateKey) {
    return null;
  }

  return { username, clientId, loginUrl, privateKey, expectedOrgId };
}

function restorePem(raw) {
  const value = String(raw || '').trim().replaceAll('\\n', '\n');
  const match = value.match(/^-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----$/);
  if (!match) {
    return value;
  }

  const label = match[1];
  const body = match[2].replace(/\s+/g, '');
  const wrapped = body.match(/.{1,64}/g)?.join('\n') || body;
  return `-----BEGIN ${label}-----\n${wrapped}\n-----END ${label}-----`;
}

function signJwt({ issuer, subject, audience, privateKey }) {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    iss: issuer,
    sub: subject,
    aud: audience,
    exp: now + 180,
  })).toString('base64url');
  const unsigned = `${header}.${payload}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), restorePem(privateKey));
  return `${unsigned}.${signature.toString('base64url')}`;
}

async function loginSandbox() {
  const env = sandboxEnv();
  if (!env) {
    return null;
  }

  const params = new URLSearchParams();
  params.append('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  params.append('assertion', signJwt({
    issuer: env.clientId,
    subject: env.username,
    audience: env.loginUrl,
    privateKey: env.privateKey,
  }));

  const response = await fetch(`${env.loginUrl}/services/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params,
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(`Sandbox Salesforce login failed: ${JSON.stringify(data)}`);
  }

  return {
    instanceUrl: data.instance_url,
    accessToken: data.access_token,
    expectedOrgId: env.expectedOrgId,
  };
}

async function sfRequest(session, { method = 'GET', path, body, headers = {} }) {
  const response = await fetch(`${session.instanceUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const raw = await response.text();
  let data = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = { raw };
    }
  }

  return {
    ok: response.ok,
    status: response.status,
    data,
    id: data?.id || '',
  };
}

function createLiveTaskStore(session) {
  return createSalesforceTaskStore({
    query: async (soql) => {
      const result = await sfRequest(session, {
        path: `/services/data/v61.0/query?q=${encodeURIComponent(soql)}`,
      });
      if (!result.ok) {
        throw new Error(`Salesforce query failed: ${JSON.stringify(result.data)}`);
      }
      return result.data?.records || [];
    },
    insert: async (fields) => sfRequest(session, {
      method: 'POST',
      path: '/services/data/v61.0/sobjects/Task',
      body: fields,
    }),
    update: async (id, fields, options = {}) => sfRequest(session, {
      method: 'PATCH',
      path: `/services/data/v61.0/sobjects/Task/${id}`,
      body: fields,
      headers: options.ifUnmodifiedSince
        ? { 'If-Unmodified-Since': new Date(options.ifUnmodifiedSince).toUTCString() }
        : undefined,
    }),
  });
}

test('Salesforce Task store elects one winner for competing first sends and retries, and holds unknown send outcomes', async (t) => {
  const session = await loginSandbox();
  if (!session) {
    t.skip('NZ sandbox Salesforce credentials are not configured');
    return;
  }

  const org = await sfRequest(session, {
    path: `/services/data/v61.0/query?q=${encodeURIComponent('SELECT Id, IsSandbox FROM Organization LIMIT 1')}`,
  });
  assert.equal(org.ok, true, JSON.stringify(org.data));
  assert.equal(org.data.records[0].IsSandbox, true);
  if (session.expectedOrgId) {
    assert.equal(String(org.data.records[0].Id).slice(0, 15), session.expectedOrgId.slice(0, 15));
  }

  const opportunities = await sfRequest(session, {
    path: `/services/data/v61.0/query?q=${encodeURIComponent("SELECT Id FROM Opportunity WHERE Enrolment_Type__c = 'Self Enrol' ORDER BY CreatedDate DESC LIMIT 1")}`,
  });
  assert.equal(opportunities.ok, true, JSON.stringify(opportunities.data));
  const opportunityId = opportunities.data.records[0]?.Id;
  assert.match(opportunityId, /^006[a-zA-Z0-9]{12,15}$/);

  const store = createLiveTaskStore(session);
  const suffix = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  const firstEventId = `self_enrol_confirmed:TEST:${suffix}:first`;
  const heldEventId = `self_enrol_confirmed:TEST:${suffix}:held`;
  const createdIds = [];

  async function remember(eventId) {
    const event = await store.get(eventId);
    if (event?.deliveryId) {
      createdIds.push(event.deliveryId);
    }
    const extra = await sfRequest(session, {
      path: `/services/data/v61.0/query?q=${encodeURIComponent(`SELECT Id FROM Task WHERE Subject = '${eventId}'`)}`,
    });
    for (const row of extra.data?.records || []) {
      createdIds.push(row.Id);
    }
    return event;
  }

  t.after(async () => {
    const unique = [...new Set(createdIds.filter(Boolean))];
    await Promise.all(unique.map((id) => sfRequest(session, {
      method: 'DELETE',
      path: `/services/data/v61.0/sobjects/Task/${id}`,
    })));
  });

  const firstEvent = {
    eventId: firstEventId,
    opportunityId,
    providerCode: 'OLI',
  };
  const [first, second] = await Promise.all([
    claimForSend(store, firstEvent),
    claimForSend(store, firstEvent),
  ]);
  await remember(firstEventId);
  const created = [first, second].filter((item) => item.created);
  assert.equal(created.length, 1);
  assert.equal(first.event.deliveryId, second.event.deliveryId);
  assert.equal(first.event.emailStatus, 'sending');

  const failed = await store.save({
    ...first.event,
    emailStatus: 'failed',
    retryable: true,
  });
  const retryEvent = {
    eventId: firstEventId,
    opportunityId,
    providerCode: 'OLI',
  };
  const [retryOne, retryTwo] = await Promise.all([
    claimForSend(store, retryEvent),
    claimForSend(store, retryEvent),
  ]);
  await remember(firstEventId);
  assert.equal([retryOne, retryTwo].filter((item) => item.created).length, 1);
  assert.equal(retryOne.event.deliveryId, failed.deliveryId);
  assert.equal(retryTwo.event.deliveryId, failed.deliveryId);

  const claimedAt = new Date('2026-12-01T00:00:00.000Z');
  const heldClaim = await claimForSend(store, {
    eventId: heldEventId,
    opportunityId,
    providerCode: 'OLI',
  }, { now: claimedAt });
  await remember(heldEventId);
  assert.equal(heldClaim.created, true);
  assert.equal(heldClaim.event.sendAccepted, false);

  const held = await claimForSend(store, {
    eventId: heldEventId,
    opportunityId,
    providerCode: 'OLI',
  }, { now: new Date(claimedAt.getTime() + CLAIM_STALE_MS + 1) });
  await remember(heldEventId);
  assert.equal(held.created, false);
  assert.equal(held.reason, 'held');
  assert.equal(held.event.emailStatus, 'held');
  assert.equal(held.event.reason, UNKNOWN_SEND_OUTCOME);
  assert.equal(held.event.retryable, false);

  const stillHeld = await claimForSend(store, {
    eventId: heldEventId,
    opportunityId,
    providerCode: 'OLI',
  }, { now: new Date(claimedAt.getTime() + CLAIM_STALE_MS * 3) });
  assert.equal(stillHeld.created, false);
  assert.equal(stillHeld.event.emailStatus, 'held');
  assert.equal(stillHeld.event.reason, UNKNOWN_SEND_OUTCOME);
});
