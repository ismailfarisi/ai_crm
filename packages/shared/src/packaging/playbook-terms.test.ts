import { describe, expect, it } from 'vitest';
import { playbookQuoteTermsText } from './playbook';

describe('playbookQuoteTermsText', () => {
  it('prints the shop terms once they are set', () => {
    const text = playbookQuoteTermsText({
      replyTerms: {
        sampleLeadTime: '5 working days',
        productionLeadTime: '15 working days from sample approval',
        payment: '50% advance, balance on delivery',
        validityDays: 30,
        taxNote: 'Prices exclude 5% VAT.',
        deliveryNote: '',
      },
    });
    expect(text).toBe(
      [
        'Sample: 5 working days.',
        'Production: 15 working days from sample approval.',
        'Payment: 50% advance, balance on delivery.',
        'These prices are valid for 30 days.',
        'Prices exclude 5% VAT.',
      ].join('\n'),
    );
  });

  it('prints nothing when the shop never set terms or they no longer parse', () => {
    expect(playbookQuoteTermsText(null)).toBeNull();
    expect(playbookQuoteTermsText({ houseRules: {} })).toBeNull();
    expect(playbookQuoteTermsText({ replyTerms: { payment: '' } })).toBeNull();
  });
});
