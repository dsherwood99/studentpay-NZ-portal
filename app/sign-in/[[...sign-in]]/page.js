import Image from 'next/image';
import { SignIn } from '@clerk/nextjs';

const signInAppearance = {
  variables: {
    colorPrimary: '#0D4E39',
    colorText: '#17211c',
    colorTextSecondary: '#4d5b55',
    colorBackground: '#ffffff',
    colorInputBackground: '#ffffff',
    colorInputText: '#17211c',
    colorDanger: '#8f2d2d',
    borderRadius: '12px',
    fontFamily: 'inherit',
    fontFamilyButtons: 'inherit',
  },
  elements: {
    rootBox: 'auth-clerk-root',
    cardBox: 'auth-clerk-card-box',
    card: 'auth-clerk-card',
    logoBox: 'auth-clerk-logo',
    headerTitle: 'auth-clerk-step-title',
    headerSubtitle: 'auth-clerk-step-subtitle',
    formButtonPrimary: 'auth-clerk-primary',
  },
};

function BenefitIcon({ children }) {
  return (
    <span className="auth-benefit-icon" aria-hidden="true">
      {children}
    </span>
  );
}

export default function SignInPage() {
  return (
    <main className="auth-page">
      <section className="auth-panel">
        <div className="auth-brand">
          <Image
            src="/brand/studentpay-nz-logo.jpg"
            alt="StudentPay NZ"
            width={152}
            height={114}
            className="auth-mark"
            priority
          />
          <h1>
            Supporting educators to help more students{' '}
            <span className="auth-highlight">achieve their goals.</span>
          </h1>
          <p className="auth-lead">
            Access payment plans, track collections and manage your student portfolio in one secure place.
          </p>
          <ul className="auth-benefits">
            <li>
              <BenefitIcon>
                <svg viewBox="0 0 24 24" width="18" height="18">
                  <rect x="4" y="5" width="16" height="14" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M8 10h8M8 14h5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </BenefitIcon>
              <span>
                <strong>Manage payment plans</strong>
                View and track your student portfolio.
              </span>
            </li>
            <li>
              <BenefitIcon>
                <svg viewBox="0 0 24 24" width="18" height="18">
                  <path d="M5 16l4-4 3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M5 19h14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </BenefitIcon>
              <span>
                <strong>Monitor collections</strong>
                Keep up with payments and outstanding balances.
              </span>
            </li>
            <li>
              <BenefitIcon>
                <svg viewBox="0 0 24 24" width="18" height="18">
                  <circle cx="12" cy="9" r="3" fill="none" stroke="currentColor" strokeWidth="1.8" />
                  <path d="M6.5 18c1.2-2.2 3-3.3 5.5-3.3S16.3 15.8 17.5 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </BenefitIcon>
              <span>
                <strong>Support your students</strong>
                Stay informed about student payment progress.
              </span>
            </li>
          </ul>
        </div>
        <div className="auth-form">
          <p className="auth-eyebrow">Welcome back</p>
          <h2>Sign in to your StudentPay Provider Portal</h2>
          <p className="auth-form-lead">Access the StudentPay New Zealand Provider Portal.</p>
          <SignIn
            appearance={signInAppearance}
            routing="path"
            path="/sign-in"
            forceRedirectUrl="/"
          />
        </div>
      </section>
    </main>
  );
}
