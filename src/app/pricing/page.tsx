import type { Metadata } from 'next';
import Link from 'next/link';
import { SignedIn, SignedOut } from '@clerk/nextjs';
import { CreditCostTable } from '@/components/billing/CreditCostTable';
import { CreditEstimator } from '@/components/billing/CreditEstimator';
import { PlanComparison } from '@/components/billing/PlanComparison';
import { PlanGrid } from '@/components/billing/PlanGrid';
import { Button } from '@/components/ui/button';
import { CheckoutReturn } from '@/components/billing/CheckoutReturn';

export const metadata: Metadata = {
  title: 'Pricing',
  description:
    'One-time credit packs for YouTube thumbnails, Shorts covers and blog covers. No subscription.',
};

// Only claims the code backs up: no renewal or expiry logic exists, refunds
// on failure come from refundCredits in the generate and edit routes.
const FAQ = [
  {
    q: 'Is this a subscription?',
    a: 'No. Every pack is a single payment. Nothing renews and nothing is charged again unless you buy another pack.',
  },
  {
    q: 'Do credits expire?',
    a: 'No. Credits stay on your balance until you spend them, and new packs add to whatever you already have.',
  },
  {
    q: 'What if a generation fails?',
    a: 'The credits it took are returned to your balance automatically. You do not need to contact anyone.',
  },
  {
    q: 'Can I get a refund?',
    a: 'No. Credit packs are delivered instantly and are non-refundable, which is why your first thumbnail is free to try. If you are charged twice or your credits never arrive, email us and we will fix it.',
  },
  {
    q: 'Draft or Quality?',
    a: 'Draft runs on GPT Image 2 and costs 1 credit, which suits trying out ideas. Quality runs on Nano Banana 3 and costs 3 credits, with sharper lettering and a higher resolution. Thumbnails with you in them run on Seedream 5.5, which keeps your real face, for the same 3 credits.',
  },
  {
    q: 'What is different about Business Elite?',
    a: 'It renders in our most detailed mode, which plans the image for longer and helps with busy designs, faces and lettering, and you can switch on 4K for the same credits. Credits also cost less each.',
  },
  {
    q: 'What if I buy a smaller pack later?',
    a: 'You keep the quality of the best pack you have bought. A refunded pack does not count.',
  },
  {
    q: 'How do I pay?',
    a: 'Prices are in US dollars. Checkout runs through Dodo Payments, which takes cards, Apple Pay and Google Pay plus local methods such as UPI where available, and handles sales tax and VAT for your country. Credits are added as soon as the payment is confirmed.',
  },
  {
    q: 'What do I get for free?',
    a: 'One thumbnail when you sign up, made in 1K from a prompt, your photo or a blog post. No card required. Edits, drafts and larger sizes come with a credit pack.',
  },
];

export default function PricingPage() {
  return (
    <main className='min-h-screen bg-background'>
      <CheckoutReturn />
      <div className='mx-auto max-w-6xl px-4 pt-28 pb-24 sm:px-6 sm:pt-32 lg:px-8'>
        <header className='max-w-3xl'>
          <h1 className='font-serif text-5xl leading-[1.02] tracking-tight sm:text-6xl lg:text-7xl'>
            Buy credits once.
            <br />
            Spend them on thumbnails.
          </h1>
          <p className='mt-5 max-w-xl text-base text-muted-foreground sm:text-lg'>
            No subscription and no monthly bill. Pick a pack, and each image
            draws from your balance: one credit for a draft thumbnail, three for
            quality.
          </p>
        </header>

        <section className='mt-14' aria-label='Plans'>
          <PlanGrid includeFree />
        </section>

        <section className='mt-24'>
          <h2 className='font-serif text-4xl tracking-tight sm:text-5xl'>
            What each plan makes
          </h2>
          <p className='mt-3 mb-8 max-w-xl text-muted-foreground'>
            Your images are made at the level of the best pack you have bought.
            1K already covers YouTube&apos;s 1280 × 720; 2K and 4K stay sharp
            when you crop, zoom or reuse the image somewhere bigger.
          </p>
          <PlanComparison />
        </section>

        <section className='mt-24 grid gap-8 lg:grid-cols-[1fr_1.3fr] lg:gap-14'>
          <div>
            <h2 className='font-serif text-4xl tracking-tight sm:text-5xl'>
              What a credit buys
            </h2>
            <p className='mt-4 max-w-md text-muted-foreground'>
              A pack&apos;s credit count is not its thumbnail count. Each image
              costs credits based on the model behind it. Try ideas on Draft,
              then spend three credits on the one you publish.
            </p>
          </div>
          <CreditCostTable />
        </section>

        <section className='mt-24'>
          <h2 className='font-serif text-4xl tracking-tight sm:text-5xl'>
            Not sure which pack?
          </h2>
          <p className='mt-3 mb-8 max-w-xl text-muted-foreground'>
            Tell us what you make in a typical week and we will suggest the pack
            that lasts about a month.
          </p>
          <CreditEstimator compact />
        </section>

        <section className='mt-24 grid gap-8 lg:grid-cols-[1fr_1.6fr] lg:gap-14'>
          <h2 className='font-serif text-4xl tracking-tight sm:text-5xl'>
            Questions
          </h2>
          <div className='divide-y border-y'>
            {FAQ.map((item) => (
              <details key={item.q} className='group py-1'>
                <summary className='flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-base font-medium [&::-webkit-details-marker]:hidden'>
                  {item.q}
                  <span
                    aria-hidden
                    className='font-mono text-lg text-muted-foreground transition-transform group-open:rotate-45'
                  >
                    +
                  </span>
                </summary>
                <p className='pb-5 pr-8 text-sm leading-relaxed text-muted-foreground'>
                  {item.a}
                </p>
              </details>
            ))}
          </div>
        </section>

        <section className='mt-24 rounded-2xl border bg-card px-6 py-12 text-center sm:px-12 sm:py-16'>
          <h2 className='mx-auto max-w-2xl font-serif text-4xl tracking-tight sm:text-5xl'>
            Your first thumbnail is free.
          </h2>
          <p className='mx-auto mt-3 max-w-md text-muted-foreground'>
            Make one, see if it beats what you have, then decide.
          </p>
          <div className='mt-8 flex justify-center'>
            <SignedOut>
              <Button asChild variant='brand' size='xl'>
                <Link href='/sign-up'>Create a free account</Link>
              </Button>
            </SignedOut>
            <SignedIn>
              <Button asChild variant='brand' size='xl'>
                <Link href='/studio/text-to-image'>Open the studio</Link>
              </Button>
            </SignedIn>
          </div>
        </section>
      </div>
    </main>
  );
}
