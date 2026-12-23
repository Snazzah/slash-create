import * as chai from 'chai';
import 'mocha';
import { MockAgent } from 'undici';
const expect = chai.expect;

import { DiscordRESTError, SlashCreator } from '../../src';

const BASE_URL = 'https://discord.test';

/** Makes a request that is answered with the given response. */
async function request(statusCode: number, contentType: string | undefined, body: string) {
  const agent = new MockAgent();
  agent.disableNetConnect();
  agent
    .get(BASE_URL)
    .intercept({ method: 'GET', path: '/test' })
    .reply(statusCode, body, { headers: contentType ? { 'Content-Type': contentType } : {} });

  const creator = new SlashCreator({
    applicationID: '1',
    rest: { agent: agent as any, baseURL: BASE_URL, retryLimit: 0 }
  });
  return creator.requestHandler.request('GET', '/test');
}

/** Makes a request that is expected to fail and returns its error. */
async function requestError(statusCode: number, contentType: string | undefined, body: string) {
  try {
    await request(statusCode, contentType, body);
  } catch (error) {
    return error as DiscordRESTError;
  }
  throw new Error('The request did not fail');
}

describe('RequestHandler', () => {
  describe('.request()', () => {
    it('should use the error of JSON responses', async () => {
      const error = await requestError(403, 'application/json', '{"message":"Missing Access","code":50001}');

      expect(error).to.be.an.instanceOf(DiscordRESTError);
      expect(error.code).to.equal(50001);
      expect(error.message).to.equal('Missing Access');
      expect(error.res.status).to.equal(403);
    });

    for (const [name, statusCode, contentType] of [
      ['HTML', 403, 'text/html'],
      ['HTML ratelimit', 429, 'text/html'],
      ['untyped', 404, undefined]
    ] as const) {
      it(`should throw a DiscordRESTError with the status for ${name} responses`, async () => {
        const error = await requestError(statusCode, contentType, 'error code: 1015');

        expect(error).to.be.an.instanceOf(DiscordRESTError);
        expect(error.code).to.equal(-1);
        expect(error.message).to.match(new RegExp(`^${statusCode} `));
        expect(error.res.status).to.equal(statusCode);
        expect(error.response).to.equal(null);
      });
    }
  });
});
