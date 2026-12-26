import { describe, expect, it } from 'vitest';
import { builtinLeadFilter, isClearCustomer } from '../../src/integrations/leadVerifier';

const chat = (text: string) => isClearCustomer({ channel: 'MESSENGER', text });
const mail = (text: string) => isClearCustomer({ channel: 'EMAIL', text });

describe('who counts as a customer', () => {
  it('anyone asking us something in a chat', () => {
    for (const t of ['Is this available?', 'Sir 5 logo ke liye batao', 'Can you tell me more?', 'mujhe jana hai', 'Hello, jankari chahiye', 'क्या मार्च में हो जाएगा', 'Kedarnath', 'I am interested']) expect(chat(t), t).toBe(true);
  });
  it('not greetings, small talk, job seekers, sellers or spam', () => {
    for (const t of ['Hi', 'Hello sir', 'Hello?', 'Jai Shree Ram', 'kaise ho?', 'how are you?', 'ok thanks', '👍', 'Any job vacancy?', 'We provide hotel rooms in Manali, contact us', 'follow me back, link in bio', '[sticker]']) expect(chat(t), t).toBe(false);
  });
  it('mails only when the writer wants the trip themselves', () => {
    for (const t of ['We are looking for a Kerala tour for 4 adults', 'Please share the price of Char Dham package']) expect(mail(t), t).toBe(true);
    for (const t of ['Goa hotel package at the best price', 'Dear Travel Partner, share the details of our hotel rates', 'Goa trip, we want you. Unsubscribe']) expect(mail(t), t).toBe(false);
  });
  it('keeps junk marked as spam', () => {
    expect(builtinLeadFilter({ channel: 'INSTAGRAM', text: 'dm for promo' })).toMatchObject({ valid: false, spam: true });
  });
});
