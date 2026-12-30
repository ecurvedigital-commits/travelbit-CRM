import { describe, it, expect } from 'vitest';
import { detectQueryTopic, isPersonalGreeting } from '../../src/services/automation/workflows/sales';

describe('isPersonalGreeting', () => {
  it('skips AI auto-reply for plain greetings and greeting + name', () => {
    expect(isPersonalGreeting('Hi')).toBe(true);
    expect(isPersonalGreeting('Hi Rahul')).toBe(true);
    expect(isPersonalGreeting('Hello Amit ji')).toBe(true);
    expect(isPersonalGreeting('Namaste Deepak bhai')).toBe(true);
    expect(isPersonalGreeting('Hey Rohit!')).toBe(true);
    expect(isPersonalGreeting('Good morning sir')).toBe(true);
    expect(isPersonalGreeting('Hlo Priya')).toBe(true);
  });

  it('allows AI auto-reply when any travel, visa, booking, or question intent is present', () => {
    expect(isPersonalGreeting('Hi need Kedarnath package')).toBe(false);
    expect(isPersonalGreeting('Hi Dubai visa chahiye')).toBe(false);
    expect(isPersonalGreeting('Hello, hotel price?')).toBe(false);
    expect(isPersonalGreeting('Namaste 4 log Char Dham June')).toBe(false);
    expect(isPersonalGreeting('Hi what is the cost for Goa trip')).toBe(false);
  });
});

describe('detectQueryTopic', () => {
  it('detects visa, flight, hotel, cab, package, and general intents accurately', () => {
    expect(detectQueryTopic('Need Dubai tourist visa for 2 adults')).toBe('visa');
    expect(detectQueryTopic('Schengen e-visa requirements please')).toBe('visa');
    expect(detectQueryTopic('Delhi to Goa flight ticket price')).toBe('flight');
    expect(detectQueryTopic('Need 2 hotel rooms in Manali for 3 nights')).toBe('hotel');
    expect(detectQueryTopic('Innova cab from Haridwar to Rishikesh')).toBe('cab');
    expect(detectQueryTopic('Kedarnath 5N/6D tour package price')).toBe('package');
    expect(detectQueryTopic('Please check my message')).toBe('general');
  });
});
