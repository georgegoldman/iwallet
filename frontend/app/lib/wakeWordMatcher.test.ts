import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractSubdomainWakeLabel,
  matchSubdomainWakePhrase,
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
});
