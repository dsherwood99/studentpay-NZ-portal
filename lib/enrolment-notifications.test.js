import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SELF_ENROL,
  SIGNED_STAGE,
  activationEventId,
  buildActivationEmail,
  buildEnrolmentCsv,
  buildCheckoutConfirmationHistoryQuery,
  buildSelfEnrolDispatchQuery,
  buildSelfEnrolNotificationQuery,
  decideEmail,
  queryDispatchEnrolments,
  querySelfEnrolOpportunities,
  enrolmentCsvResponse,
  enrolmentFromSalesforce,
  enrolmentResponse,
  evaluateSelfEnrol,
  notificationInboxState,
  notificationsForProvider,
  notificationsResponse,
  planEmailDelivery,
  PORTAL_ORIGIN,
  resendResponse,
  sessionFromScope,
  studentNameFromOpportunity,
} from './enrolment-notifications.js';

const oli = {
  ok: true,
  role: 'provider',
  providerName: 'Online Learning Institute',
  displayName: 'Alex',
};

const other = {
  ok: true,
  role: 'provider',
  providerName: 'Southern Skills Institute',
};

const admin = {
  ok: true,
  role: 'admin',
  providerName: '',
  displayName: 'StudentPay admin',
};

const activated = {
  enrolmentType: SELF_ENROL,
  stage: SIGNED_STAGE,
  checkoutStatus: 'Confirmed',
  providerName: 'Online Learning Institute',
};

test('a signed Self Enrol opportunity can notify the provider', () => {
  assert.deepEqual(evaluateSelfEnrol(activated), { notify: true, reason: 'activated' });
  assert.equal(evaluateSelfEnrol({ ...activated, stage: 'Payment Plan Active' }).notify, true);
  assert.equal(evaluateSelfEnrol({ ...activated, checkoutStatus: '' }).notify, true);
});

test('agent assisted, pending, and unconfirmed checkout do not notify', () => {
  assert.equal(evaluateSelfEnrol({ ...activated, enrolmentType: 'Agent Assisted' }).reason, 'not_self_enrol');
  assert.equal(evaluateSelfEnrol({ ...activated, stage: 'Payment Plan Sent' }).reason, 'stage_not_signed');
  assert.equal(evaluateSelfEnrol({ ...activated, checkoutStatus: 'Direct Debit Setup Required' }).reason, 'checkout_not_confirmed');
  assert.equal(evaluateSelfEnrol({ ...activated, providerName: '' }).reason, 'missing_provider');
});

test('event ids stay stable for the same opportunity', () => {
  assert.equal(
    activationEventId('006preview', 'OLI'),
    'self_enrol_confirmed:OLI:006preview',
  );
  assert.equal(activationEventId('006preview', 'oli'), 'self_enrol_confirmed:OLI:006preview');
});

test('email waits for a recorded recipient and a live flag', () => {
  assert.equal(decideEmail({ recipient: '' }).reason, 'No recipient is recorded.');
  const ready = decideEmail({ recipient: 'office@onlinelearninginstitute.example' });
  assert.equal(ready.status, 'ready');
  assert.equal(planEmailDelivery(ready, {}).status, 'pending');
  assert.equal(planEmailDelivery(ready, { NZ_ENROLMENT_EMAIL: 'live' }).status, 'ready');
  assert.equal(planEmailDelivery(ready, { NZ_ENROLMENT_EMAIL: 'canary' }).status, 'ready');
  assert.equal(planEmailDelivery(ready, {
    NZ_ENROLMENT_EMAIL: 'canary',
    NZ_ENROLMENT_CANARY_RECIPIENT: 'support@studentpay.co.nz',
  }).status, 'ready');
  assert.equal(decideEmail({
    recipient: 'someone@example.edu',
  }, { NZ_ENROLMENT_RECIPIENTS: 'office@onlinelearninginstitute.example' }).status, 'held');
});

test('the activation email names the provider and student and uses the NZ portal link', () => {
  const message = buildActivationEmail({
    eventId: 'self_enrol_confirmed:OLI:preview-oli',
    providerName: 'Online Learning Institute',
    courseName: 'Sample Online Course',
    planNumber: 'PLN-0000099001',
    firstName: ' Taylor ',
    lastName: 'Morgan',
    dateOfBirth: '2004-03-12',
    street: '1 Example Street',
    recipientEmail: 'office@onlinelearninginstitute.example',
  });
  assert.match(message.subject, /Sample Online Course/);
  assert.match(message.text, /Status: Confirmed/);
  assert.match(message.text, /^Hi Online Learning Institute team,\n\nCongratulations on your new online enrolment!/);
  assert.match(message.text, /Student: Taylor Morgan/);
  assert.doesNotMatch(message.subject, /Taylor Morgan/);
  assert.doesNotMatch(message.text, /office@onlinelearninginstitute\.example/);
  assert.match(message.href, new RegExp(`^${PORTAL_ORIGIN}/notifications/`));
  assert.equal(message.text.includes('2004-03-12'), false);
  assert.equal(message.text.includes('Example Street'), false);
});

test('preview access stays inside the signed-in provider', () => {
  const preview = { NZ_ENROLMENT_NOTIFICATIONS: 'preview' };
  const oliNotes = notificationsResponse(oli, preview);
  const otherNotes = notificationsResponse(other, preview);
  assert.equal(oliNotes.body.notifications.length, 1);
  assert.equal(oliNotes.body.notifications[0].planNumber, 'PLN-0000099001');
  assert.equal(otherNotes.body.notifications.length, 0);
  assert.equal(oliNotes.body.notifications[0].email, undefined);

  const adminNotes = notificationsResponse(admin, preview);
  assert.equal(adminNotes.body.notifications[0].email.status, 'pending');

  const leaked = enrolmentResponse(other, preview, 'self_enrol_confirmed:OLI:preview-oli');
  assert.equal(leaked.status, 404);
  const own = enrolmentResponse(oli, preview, 'self_enrol_confirmed:OLI:preview-oli');
  assert.equal(own.body.enrolment.courseCode, 'SAMPLE-100');
  assert.equal(own.body.enrolment.totalAmount, 2400);
  assert.equal(own.body.enrolment.suburb, 'Auckland');
});

test('enrolment CSV escapes formulas and leaves bank details out', () => {
  const preview = { NZ_ENROLMENT_NOTIFICATIONS: 'preview' };
  const csv = buildEnrolmentCsv({
    firstName: '=HYPERLINK("https://example.invalid")',
    lastName: 'Morgan',
    dateOfBirth: '2004-03-12',
    email: 'taylor.morgan@example.edu',
    mobile: '+64 21 000 0000',
    street: '1 "Example" Street',
    suburb: 'Auckland',
    state: 'Auckland',
    postcode: '1010',
    country: 'New Zealand',
    courseName: 'Sample Online Course',
    courseCode: 'SAMPLE-100',
    totalAmount: 2400,
    upfrontAmount: 200,
    instalmentAmount: 50,
    instalmentCount: 44,
    frequency: 'Weekly',
    firstPaymentDate: '2026-12-01',
    planNumber: 'PLN-0000099001',
    checkoutId: 'PREVIEW-CHECKOUT-OLI',
    providerOrderId: 'HOSTED-preview-oli',
    activatedAt: '2026-11-19T01:00:00.000Z',
    accountNumber: '12-3456-7890123-00',
  });
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"1 ""Example"" Street"/);
  assert.match(csv, /"First name","Last name"/);
  assert.match(csv, /Suburb/);
  assert.equal(csv.includes('12-3456-7890123-00'), false);
  assert.equal(csv.startsWith('\uFEFF'), true);

  const download = enrolmentCsvResponse(oli, preview, 'self_enrol_confirmed:OLI:preview-oli', {
    downloadedAt: '2026-11-19T03:00:00.000Z',
  });
  assert.equal(download.headers['Content-Type'], 'text/csv; charset=utf-8');
  assert.equal(download.headers['Content-Disposition'], 'attachment; filename="enrolment-PLN-0000099001.csv"');
  assert.equal(download.audit.provider, 'Online Learning Institute');
  const denied = enrolmentCsvResponse(other, preview, 'self_enrol_confirmed:OLI:preview-oli');
  assert.equal(denied.status, 404);
});

test('an administrator resend keeps the original event and does not send while email is disabled', () => {
  const preview = { NZ_ENROLMENT_NOTIFICATIONS: 'preview' };
  const resent = resendResponse(admin, preview, 'self_enrol_confirmed:OLI:preview-oli');
  assert.equal(resent.body.eventId, 'self_enrol_confirmed:OLI:preview-oli');
  assert.equal(resent.body.emailStatus, 'pending');
  assert.equal(resent.body.sent, false);
  const provider = resendResponse(oli, preview, 'self_enrol_confirmed:OLI:preview-oli');
  assert.equal(provider.status, 403);
});

test('student names prefer form fields and otherwise require a matching payer contact', () => {
  const row = {
    Form_Student_First_Name__c: 'Taylor',
    Form_Student_Last_Name__c: 'Morgan',
    Email__c: 'taylor.morgan@example.edu',
    Payer_Contact__c: '003student',
    Payer_Contact__r: {
      Id: '003student',
      Email: 'taylor.morgan@example.edu',
      FirstName: 'Other',
      LastName: 'Person',
    },
  };
  assert.deepEqual(studentNameFromOpportunity(row), { firstName: 'Taylor', lastName: 'Morgan' });
  assert.deepEqual(studentNameFromOpportunity({
    Email__c: 'taylor.morgan@example.edu',
    Payer_Contact__c: '003student',
    Payer_Contact__r: {
      Id: '003student',
      Email: 'taylor.morgan@example.edu',
      FirstName: 'Taylor',
      LastName: 'Morgan',
    },
  }), { firstName: 'Taylor', lastName: 'Morgan' });
  assert.deepEqual(studentNameFromOpportunity({
    Email__c: 'taylor.morgan@example.edu',
    Payer_Contact__c: '003student',
    Payer_Contact__r: {
      Id: '003student',
      Email: 'payer@example.edu',
      FirstName: 'Payer',
      LastName: 'Only',
    },
  }), { firstName: '', lastName: '' });
});

test('Salesforce mapping uses NZ fields and keeps processor ids out of the portal record', () => {
  const mapped = enrolmentFromSalesforce({
    Id: '006preview',
    Enrolment_Type__c: SELF_ENROL,
    Provider_Code__c: 'OLI',
    Education_Provider__c: 'Online Learning Institute',
    StageName: SIGNED_STAGE,
    Checkout_Status__c: 'Confirmed',
    Form_Student_First_Name__c: 'Taylor',
    Form_Student_Last_Name__c: 'Morgan',
    Course_Name__c: 'Sample Online Course',
    Enrolment_Course_Code__c: 'SAMPLE-100',
    Email__c: 'taylor.morgan@example.edu',
    Mobile__c: '+64 21 000 0000',
    Street_Address__c: '1 Example Street',
    City_Suburb__c: 'Auckland',
    State_Province_or_Region__c: 'Auckland',
    Postal_Code__c: '1010',
    Country__c: 'New Zealand',
    Amount: 2400,
    Upfront_Payment__c: 200,
    Value_of_Each_Instalment__c: 50,
    Number_of_Installments__c: 44,
    Payment_Frequency__c: 'Weekly',
    Plan_Number__c: 'PLN-0000099001',
    Checkout_ID__c: 'OLI-CHECKOUT',
    Provider_Order_ID__c: 'HOSTED-oli',
    Sales_Agent_Email__c: 'office@onlinelearninginstitute.example',
    GC_Mandate_ID__c: 'MD123',
  });
  assert.equal(mapped.providerStatus, 'Confirmed');
  assert.equal(mapped.firstName, 'Taylor');
  assert.equal(mapped.suburb, 'Auckland');
  assert.equal(mapped.email, 'taylor.morgan@example.edu');
  assert.equal(JSON.stringify(mapped).includes('MD123'), false);
  assert.equal(enrolmentFromSalesforce({
    Id: '006preview',
    Enrolment_Type__c: 'Agent Assisted',
    StageName: SIGNED_STAGE,
    Education_Provider__c: 'Online Learning Institute',
    Checkout_Status__c: 'Confirmed',
  }), null);

  assert.equal(notificationsResponse(oli, {}).body.notifications.length, 0);

  const query = buildSelfEnrolNotificationQuery("Education_Provider__c = 'Online Learning Institute'");
  assert.match(query, /Self Enrol/);
  assert.match(query, /Payment Plan Signed/);
  assert.match(query, /Email__c/);
  assert.match(query, /City_Suburb__c/);
  assert.match(query, /LIMIT 50/);
  assert.match(query, /Agreement_Date__c DESC/);
  assert.equal(query.includes('Checkout_Confirmed_At__c'), false);
  assert.equal(query.includes('EMail__c'), false);
  assert.equal(query.includes('Pinch_'), false);

  const dispatch = buildSelfEnrolDispatchQuery({
    sinceIso: '2026-12-09T00:00:00.000Z',
    cursor: { at: '2026-12-09T01:00:00.000Z', id: '006RE00000page000AAA' },
    pageSize: 200,
  });
  assert.match(dispatch, /Checkout_Confirmed_At__c >= 2026-12-09T00:00:00Z/);
  assert.match(dispatch, /Checkout_Confirmed_At__c ASC, Id ASC/);
  assert.match(dispatch, /LIMIT 200/);
  assert.equal(dispatch.includes('LIMIT 50'), false);
  assert.equal(dispatch.includes('Agreement_Date__c DESC'), false);

  const history = buildCheckoutConfirmationHistoryQuery({
    sinceIso: '2026-12-09T00:00:00.000Z',
  });
  assert.match(history, /OpportunityFieldHistory/);
  assert.match(history, /Checkout_Status__c/);
});

test('tenant isolation and inbox failure states', () => {
  const filtered = notificationsForProvider([
    { providerName: 'Online Learning Institute', planNumber: 'PLN-1' },
    { providerName: 'Bela Beauty College NZ', planNumber: 'PLN-2' },
  ], 'Online Learning Institute');
  assert.deepEqual(filtered.map((item) => item.planNumber), ['PLN-1']);

  const failed = notificationInboxState({ ok: false, data: { success: false } });
  assert.equal(failed.unavailable, true);
  assert.equal(failed.notifications.length, 0);

  const signedOut = notificationsResponse({ ok: false });
  assert.equal(signedOut.status, 401);

  const session = sessionFromScope(
    { firstName: 'Alex', primaryEmailAddress: { emailAddress: 'alex@example.edu' }, id: 'user_123' },
    {
      ok: true,
      empty: false,
      role: 'provider',
      providerName: 'Online Learning Institute',
      educationProviderPredicate: "Education_Provider__c = 'Online Learning Institute'",
    },
  );
  assert.equal(session.ok, true);
  assert.equal(session.providerName, 'Online Learning Institute');
  assert.equal(session.role, 'provider');
});

test('dispatch selects by confirmation time, not agreement accepted time', async () => {
  const cutoff = '2026-12-09T00:00:00.000Z';
  const records = await queryDispatchEnrolments({
    async query(soql) {
      assert.match(soql, /Checkout_Confirmed_At__c/);
      return {
        records: [{
          Id: '006after',
          Enrolment_Type__c: SELF_ENROL,
          Education_Provider__c: 'Online Learning Institute',
          Provider_Code__c: 'OLI_NZ',
          StageName: SIGNED_STAGE,
          Checkout_Status__c: 'Confirmed',
          Plan_Number__c: 'PLN-AFTER',
          Student_Agreement_Accepted_At__c: '2026-12-08T22:00:00.000Z',
          Checkout_Confirmed_At__c: '2026-12-09T01:00:00.000Z',
          Sales_Agent_Email__c: 'office@oli.example',
        }, {
          Id: '006before',
          Enrolment_Type__c: SELF_ENROL,
          Education_Provider__c: 'Online Learning Institute',
          Provider_Code__c: 'OLI_NZ',
          StageName: SIGNED_STAGE,
          Checkout_Status__c: 'Confirmed',
          Plan_Number__c: 'PLN-BEFORE',
          Student_Agreement_Accepted_At__c: '2026-12-09T02:00:00.000Z',
          Checkout_Confirmed_At__c: '2026-12-08T22:00:00.000Z',
          Sales_Agent_Email__c: 'office@oli.example',
        }],
      };
    },
  }, { NZ_ENROLMENT_EMAIL_SINCE: cutoff });

  assert.equal(records[0].activatedAt, '2026-12-08T22:00:00.000Z');
  assert.equal(records[0].confirmedAt, '2026-12-09T01:00:00.000Z');
  assert.equal(records[1].confirmedAt, '2026-12-08T22:00:00.000Z');
});

test('Salesforce Self Enrol queries skip agent-assisted rows and drop unknown columns', async () => {
  let attempts = 0;
  const records = await querySelfEnrolOpportunities({
    async query(soql) {
      attempts += 1;
      if (soql.includes('Enrolment_Course_Code__c')) {
        const error = new Error('No such column');
        error.column = 'Enrolment_Course_Code__c';
        throw error;
      }
      assert.equal(soql.includes('Enrolment_Course_Code__c'), false);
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
        }, {
          Id: '006agent',
          Enrolment_Type__c: 'Agent Assisted',
          Education_Provider__c: 'Online Learning Institute',
          StageName: SIGNED_STAGE,
          Checkout_Status__c: 'Confirmed',
          Plan_Number__c: 'PLN-AGENT',
        }],
      };
    },
  }, "Education_Provider__c = 'Online Learning Institute'");

  assert.equal(attempts, 2);
  assert.deepEqual(records.map((item) => item.planNumber), ['PLN-LIVE']);
});
