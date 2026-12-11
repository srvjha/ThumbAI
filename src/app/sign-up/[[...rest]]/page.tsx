import type { Metadata } from 'next';
import { SignUp } from '@clerk/nextjs';
import { AuthShell, authAppearance } from '@/components/auth/AuthShell';

export const metadata: Metadata = {
  title: 'Create an account',
  description: 'Create a ThumbAI account and make your first thumbnail free.',
};

export default function SignUpPage() {
  return (
    <AuthShell
      heading='Create your account'
      subheading='Your first thumbnail is free. No card needed.'
    >
      <SignUp
        appearance={authAppearance}
        routing='path'
        path='/sign-up'
        signInUrl='/sign-in'
        forceRedirectUrl='/studio/text-to-image'
      />
    </AuthShell>
  );
}
