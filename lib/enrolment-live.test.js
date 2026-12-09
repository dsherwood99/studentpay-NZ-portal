import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authorisedLiveEnrolments,
  extractInvalidField,
} from './enrolment-live.js';
import { SELF_ENROL, SIGNED_STAGE } from './enrolment-notifications.js';

const session = {
  ok: true,
  empty: false,
  role: 'provider',
  providerName: 'Online Learning Institute',
  educationProviderPredicate: "Education_Provider__c = 'Online Learning Institute'",
};

test('preview mode does not query Salesforce', async () => {
  let queried = false;
  const records = await authorisedLiveEnrolments(
    { NZ_ENROLMENT_NOTIFICATIONS: 'preview' },
    session,
    async () => {
      queried = true;
      return { records: [] };
    },
  );
  assert.equal(records, undefined);
  assert.equal(queried, false);
});

test('live inbox queries Self Enrol opportunities for the signed-in provider', async () => {
  const records = await authorisedLiveEnrolments({}, session, async (soql) => {
    assert.match(soql, /Self Enrol/);
    assert.match(soql, /Online Learning Institute/);
    return {
      records: [{
        Id: '006live',
        Enrolment_Type__c: SELF_ENROL,
        Education_Provider__c: 'Online Learning Institute',
        StageName: SIGNED_STAGE,
        Checkout_Status__c: 'Confirmed',
        Plan_Number__c: 'PLN-LIVE',
        Form_Student_First_Name__c: 'Taylor',
        Form_Student_Last_Name__c: 'Morgan',
      }],
    };
  });

  assert.equal(records.length, 1);
  assert.equal(records[0].planNumber, 'PLN-LIVE');
});

test('Salesforce invalid-field errors expose the missing column', () => {
  assert.equal(
    extractInvalidField(new Error("Salesforce query failed: [{\"message\":\"\\nSELECT Foo__c FROM Opportunity\\nERROR at Row:1:Column:8\\nNo such column 'Foo__c' on entity 'Opportunity'.\"}]")),
    'Foo__c',
  );
});
