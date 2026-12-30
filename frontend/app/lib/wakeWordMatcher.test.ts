import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSpokenPhoneticSkeleton,
  extractSubdomainWakeLabel,
  matchSubdomainWakePhrase,
  normalizeSpokenAgentWakeCall,
} from './wakeWordMatcher.ts';

describe('wakeWordMatcher (.iwallet.sui hands-free subdomain wake)', () => {
  const identity = {
    suinsName: 'georgegoldman.iwallet.sui',
    agentCallName: 'georgegoldman',
    agentPronunciation: 'george goldman',
  };

  it('extracts canonical subdomain label from .iwallet.sui domain', () => {
    assert.equal(extractSubdomainWakeLabel(identity), 'georgegoldman');
    assert.equal(
      extractSubdomainWakeLabel({ suinsName: null, agentCallName: '@Kachi' }),
      'kachi'
    );
  });

  it('matches single-word and multi-word English ASR splits ("George Goldman" === "georgegoldman")', () => {
    const single = matchSubdomainWakePhrase('georgegoldman', identity);
    assert.equal(single.matched, true);
    assert.equal(single.wakeLabel, 'georgegoldman');
    assert.equal(single.trailingCommand, '');

    const splitWords = matchSubdomainWakePhrase('Hey George Goldman!', identity);
    assert.equal(splitWords.matched, true);
    assert.equal(splitWords.trailingCommand, '');
  });

  it('extracts trailing spoken commands after the subdomain wake phrase and phonetic variants', () => {
    const cmd = matchSubdomainWakePhrase(
      'Hey George Goldman, what is my SUI balance?',
      identity
    );
    assert.equal(cmd.matched, true);
    assert.equal(cmd.trailingCommand, 'what is my SUI balance?');

    const fullDomain = matchSubdomainWakePhrase(
      'George Goldman dot iwallet dot sui send 5 USDC to @david',
      identity
    );
    assert.equal(fullDomain.matched, true);
    assert.equal(fullDomain.trailingCommand, 'send 5 USDC to @david');

    const phonetic = matchSubdomainWakePhrase('Jorge Goldmen check balance', identity);
    assert.equal(phonetic.matched, true);
    assert.equal(phonetic.trailingCommand, 'check balance');
  });

  it('ignores unrelated ambient speech when in standby', () => {
    const res = matchSubdomainWakePhrase('the weather outside is really nice today', identity);
    assert.equal(res.matched, false);
    assert.equal(res.trailingCommand, '');
  });

  it('does not treat an @mention recipient as a standby self wake phrase', () => {
    const res = matchSubdomainWakePhrase('send 0.02 sui to @test', {
      suinsName: 'test.iwallet.sui',
      agentCallName: 'test',
      agentPronunciation: 'T-E-S-T',
    });
    assert.equal(res.matched, false);
  });
});

describe('normalizeSpokenAgentWakeCall (@mention & numbered handle protection)', () => {
  it('preserves digits in phonetic skeleton so numbered handles never collide', () => {
    assert.equal(computeSpokenPhoneticSkeleton('test'), 'test');
    assert.equal(computeSpokenPhoneticSkeleton('test2'), 'test2');
    assert.equal(computeSpokenPhoneticSkeleton('T-E-S-T-2'), 'test2');
    assert.equal(computeSpokenPhoneticSkeleton('test22'), 'test22');
    assert.notEqual(
      computeSpokenPhoneticSkeleton('test'),
      computeSpokenPhoneticSkeleton('test2')
    );
    assert.notEqual(
      computeSpokenPhoneticSkeleton('test2'),
      computeSpokenPhoneticSkeleton('test22')
    );
  });

  it('never rewrites selected @test recipient to logged-in @test2 on typed or spoken send prompts', () => {
    const typed = normalizeSpokenAgentWakeCall('send 0.02 sui to @test', {
      callName: 'test2',
      pronunciation: 'T-E-S-T-2',
      allowRewrite: false,
    });
    assert.equal(typed.called, false);
    assert.equal(typed.normalizedText, 'send 0.02 sui to @test');

    const spoken = normalizeSpokenAgentWakeCall('send 0.02 sui to @test', {
      callName: 'test2',
      pronunciation: 'T-E-S-T-2',
      allowRewrite: true,
    });
    assert.equal(spoken.called, false);
    assert.equal(spoken.normalizedText, 'send 0.02 sui to @test');
  });

  it('protects @mentions, .iwallet.sui domains, and recipient targets even when pronunciation equals another handle', () => {
    const mentionRes = normalizeSpokenAgentWakeCall('send 0.02 sui to @test', {
      callName: 'test2',
      pronunciation: 'test',
      allowRewrite: true,
    });
    assert.equal(mentionRes.called, false);
    assert.equal(mentionRes.normalizedText, 'send 0.02 sui to @test');

    const domainRes = normalizeSpokenAgentWakeCall('send 0.02 sui to test.iwallet.sui', {
      callName: 'test2',
      pronunciation: 'test',
      allowRewrite: true,
    });
    assert.equal(domainRes.called, false);
    assert.equal(domainRes.normalizedText, 'send 0.02 sui to test.iwallet.sui');

    const bareRecipient = normalizeSpokenAgentWakeCall('send 0.02 sui to test', {
      callName: 'test2',
      pronunciation: 'test',
      allowRewrite: true,
    });
    assert.equal(bareRecipient.called, false);
    assert.equal(bareRecipient.normalizedText, 'send 0.02 sui to test');
  });

  it('still normalizes genuine spoken wake calls while keeping @test recipient untouched', () => {
    const spokenWake = normalizeSpokenAgentWakeCall('Hey Aliksir, send 0.02 sui to @test', {
      callName: 'Alixir',
      pronunciation: 'Alixir',
      allowRewrite: true,
    });
    assert.equal(spokenWake.called, true);
    assert.equal(spokenWake.normalizedText, 'Hey Alixir, send 0.02 sui to @test');

    const spelledWake = normalizeSpokenAgentWakeCall('Hey T E S T 2, send 0.02 sui to @test', {
      callName: 'test2',
      pronunciation: 'T-E-S-T-2',
      allowRewrite: true,
    });
    assert.equal(spelledWake.called, true);
    assert.equal(spelledWake.normalizedText, 'Hey test2, send 0.02 sui to @test');

    const typedExactWake = normalizeSpokenAgentWakeCall('test2, send 0.02 sui to @test', {
      callName: 'test2',
      pronunciation: 'T-E-S-T-2',
      allowRewrite: false,
    });
    assert.equal(typedExactWake.called, true);
    assert.equal(typedExactWake.normalizedText, 'test2, send 0.02 sui to @test');
  });
});
