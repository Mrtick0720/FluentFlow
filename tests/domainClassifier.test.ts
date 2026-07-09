import { beforeEach, describe, expect, it } from 'vitest';
import {
  __clearDomainCacheForTests,
  classifyDomain,
} from '@/services/translation/domainClassifier';

beforeEach(() => {
  __clearDomainCacheForTests();
});

describe('classifyDomain', () => {
  it('classifies known hostnames deterministically', () => {
    expect(classifyDomain({ hostname: 'www.nba.com' })).toBe('sports.nba');
    expect(classifyDomain({ hostname: 'nba.com' })).toBe('sports.nba');
    expect(classifyDomain({ hostname: 'github.com' })).toBe('programming');
    expect(classifyDomain({ hostname: 'www.espn.com' })).toBe('sports');
    expect(classifyDomain({ hostname: 'arxiv.org' })).toBe('ai_research');
  });

  it('does not let a hostname substring match a rule (fakenba.com is not nba.com)', () => {
    expect(classifyDomain({ hostname: 'fakenba.com' })).toBe('general');
  });

  it('falls back to keyword scoring on unknown hosts', () => {
    expect(
      classifyDomain({
        hostname: 'example.com',
        title: 'Markets wrap',
        textSample: 'The stock rallied after earnings beat; inflation cooled and the nasdaq rose.',
      }),
    ).toBe('finance');
    expect(
      classifyDomain({
        hostname: 'some-blog.net',
        title: 'NBA playoffs preview',
        textSample: 'The Raptors face the Clippers in the playoffs.',
      }),
    ).toBe('sports.nba');
  });

  it('returns general when signals are missing or too weak', () => {
    expect(classifyDomain({ hostname: 'example.org' })).toBe('general');
    // A single stray keyword is not enough evidence.
    expect(
      classifyDomain({ hostname: 'example.org', textSample: 'I bought a new smartphone.' }),
    ).toBe('general');
  });

  it('caches the classification by hostname', () => {
    expect(
      classifyDomain({
        hostname: 'example.com',
        textSample: 'stock earnings inflation nasdaq portfolio',
      }),
    ).toBe('finance');
    // Same host, different (medical) text — cached result wins.
    expect(
      classifyDomain({
        hostname: 'example.com',
        textSample: 'patient clinical diagnosis vaccine treatment',
      }),
    ).toBe('finance');
  });
});
