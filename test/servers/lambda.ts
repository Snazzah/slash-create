import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
chai.use(chaiAsPromised);
import 'mocha';
const expect = chai.expect;
import FakeTimers from '@sinonjs/fake-timers';

import { PassThrough, Writable } from 'node:stream';
import nacl from 'tweetnacl';
import { getGlobalDispatcher, MockAgent } from 'undici';
import { AWSLambdaServer } from '../../src/servers/lambda';
import { SlashCreator } from '../../src/node/creator';
import { API_VERSION, Endpoints, InteractionResponseType, InteractionType } from '../../src/constants';
import { createBasicCommand } from '../__util__/commands';
import { basicInteraction, editedMessage, MOCK_TOKEN } from '../__util__/constants';
import { createFollowUp, editMessage } from '../__util__/mockAgent';

interface CapturedStreamOutput {
  metadata?: Record<string, unknown>;
  body: Buffer;
  stream: PassThrough;
}

function createMockLambdaRuntime(captured: CapturedStreamOutput) {
  let streamifiedFn: unknown;
  const mockRuntime = {
    streamifyResponse: (handler: any) => {
      streamifiedFn = handler;
      return handler;
    },
    HttpResponseStream: {
      from: (writable: Writable, metadata: Record<string, unknown>) => {
        captured.metadata = metadata;
        return writable;
      }
    }
  };
  return {
    mockRuntime,
    getStreamifiedFn: () => streamifiedFn
  };
}

function createResponseStream(captured: CapturedStreamOutput): PassThrough {
  const chunks: Buffer[] = [];
  const stream = new PassThrough();
  stream.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
  stream.on('finish', () => {
    captured.body = Buffer.concat(chunks);
  });
  captured.stream = stream;
  return stream;
}

function signRequest(body: string, keyPair: nacl.SignKeyPair, timestamp = '1700000000') {
  const signature = Buffer.from(nacl.sign.detached(Buffer.from(timestamp + body), keyPair.secretKey)).toString('hex');
  return {
    'x-signature-ed25519': signature,
    'x-signature-timestamp': timestamp
  };
}

const mockContext = { functionName: 'test-lambda' } as any;

describe('AWSLambdaServer', () => {
  const originalAwslambda = (globalThis as { awslambda?: unknown }).awslambda;

  afterEach(() => {
    if (originalAwslambda === undefined) delete (globalThis as { awslambda?: unknown }).awslambda;
    else (globalThis as { awslambda?: unknown }).awslambda = originalAwslambda;
  });

  describe('buffered mode', () => {
    it('exports a 2-argument async handler compatible with AWS Lambda Node.js 24+ on default and custom targets', () => {
      const defaultExports: Record<string, any> = {};
      const defaultServer = new AWSLambdaServer(defaultExports);
      expect(defaultServer.alreadyListening).to.equal(true);
      expect(defaultExports.interactions).to.be.a('function');
      expect(defaultExports.interactions.length).to.equal(2);

      const customExports: Record<string, any> = {};
      new AWSLambdaServer(customExports, 'customTarget');
      expect(customExports.customTarget).to.be.a('function');
      expect(customExports.customTarget.length).to.equal(2);
    });

    it('rejects non-2.0 payload events', async () => {
      const moduleExports: Record<string, any> = {};
      new AWSLambdaServer(moduleExports);

      await expect(moduleExports.interactions({ version: '1.0' }, mockContext)).to.be.rejectedWith(
        'Only payload format version 2.0 is supported.'
      );
    });

    it('returns 503 when no handler is registered', async () => {
      const moduleExports: Record<string, any> = {};
      new AWSLambdaServer(moduleExports);

      const result = await moduleExports.interactions({ version: '2.0', headers: {} }, mockContext);
      expect(result).to.deep.equal({ statusCode: 503, body: 'Server has no handler.' });
    });

    it('handles JSON responses and custom headers in buffered mode', async () => {
      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports);

      let capturedRequest: any;
      server.createEndpoint('/interactions', async (treq, respond) => {
        capturedRequest = treq;
        await respond({
          status: 202,
          headers: { 'X-Custom': ['a', 'b'], Unused: undefined },
          body: { ok: true }
        });
      });

      const raw = JSON.stringify({ hello: 'world' });
      const result = await moduleExports.interactions(
        {
          version: '2.0',
          headers: { 'X-Test': 'one,two' },
          body: raw
        },
        mockContext
      );

      expect(capturedRequest.headers).to.deep.equal({ 'x-test': ['one', 'two'] });
      expect(capturedRequest.body).to.deep.equal({ hello: 'world' });
      expect(capturedRequest.rawBody).to.equal(raw);
      expect(capturedRequest.response).to.equal(null);
      expect(result).to.deep.equal({
        statusCode: 202,
        headers: { 'x-custom': 'a,b', 'Content-Type': 'application/json' },
        body: '{"ok":true}'
      });
    });

    it('encodes multipart file responses as base64 in buffered mode', async () => {
      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports);
      server.createEndpoint('/interactions', async (_treq, respond) => {
        await respond({
          status: 200,
          body: { type: 4, data: { content: 'hi' } },
          files: [{ name: 'note.txt', file: Buffer.from('hello file') }]
        });
      });

      const result = await moduleExports.interactions({ version: '2.0', headers: {}, body: '{}' }, mockContext);

      expect(result.statusCode).to.equal(200);
      expect(result.isBase64Encoded).to.equal(true);
      expect(result.headers['Content-Type']).to.include('multipart/form-data; boundary=');
      const decoded = Buffer.from(result.body, 'base64').toString('utf8');
      expect(decoded).to.include('filename="note.txt"');
      expect(decoded).to.include('hello file');
      expect(decoded).to.include('"content":"hi"');
    });

    it('returns 400 on invalid JSON body in buffered mode', async () => {
      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports);
      server.createEndpoint('/interactions', async () => {});

      const result = await moduleExports.interactions({ version: '2.0', headers: {}, body: '{not-json' }, mockContext);

      expect(result).to.deep.equal({
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Invalid JSON body.' })
      });
    });

    it('decodes base64 request bodies and forwards Lambda context in buffered mode', async () => {
      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports);

      let capturedRequest: any;
      let capturedContext: any;
      server.createEndpoint('/interactions', async (treq, respond, serverContext) => {
        capturedRequest = treq;
        capturedContext = serverContext;
        await respond({ status: 204 });
      });

      const raw = JSON.stringify({ ping: 'pong' });
      const result = await moduleExports.interactions(
        {
          version: '2.0',
          headers: {},
          body: Buffer.from(raw).toString('base64'),
          isBase64Encoded: true
        },
        mockContext
      );

      expect(capturedRequest.rawBody).to.equal(raw);
      expect(capturedRequest.body).to.deep.equal({ ping: 'pong' });
      expect(capturedContext).to.equal(mockContext);
      expect(result).to.deep.equal({
        statusCode: 204,
        headers: { 'Content-Type': 'application/json' },
        body: undefined
      });
    });

    it('supports explicit streaming: false, null events, empty bodies, duplicate responds, and 204 fallback', async () => {
      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports, 'interactions', { streaming: false });

      await expect(moduleExports.interactions(null, mockContext)).to.be.rejectedWith(
        'Only payload format version 2.0 is supported.'
      );

      let capturedRequest: any;
      server.createEndpoint('/interactions', async (treq, respond) => {
        capturedRequest = treq;
        await respond({ status: 202 });
        await respond({ status: 500, body: { ignored: true } });
      });

      const result = await moduleExports.interactions({ version: '2.0', headers: {} }, mockContext);

      expect(capturedRequest.rawBody).to.equal('');
      expect(capturedRequest.body).to.deep.equal({});
      expect(result).to.deep.equal({
        statusCode: 202,
        headers: { 'Content-Type': 'application/json' },
        body: undefined
      });

      server.createEndpoint('/interactions', async () => {});
      const emptyResult = await moduleExports.interactions({ version: '2.0', headers: {}, body: '{}' }, mockContext);
      expect(emptyResult).to.deep.equal({ statusCode: 204 });
    });

    it('handles end-to-end SlashCreator PING, invalid signature, and command replies without callbacks', async () => {
      const keyPair = nacl.sign.keyPair();
      const moduleExports: Record<string, any> = {};
      const creator = new SlashCreator({
        applicationID: '1',
        publicKey: Buffer.from(keyPair.publicKey).toString('hex')
      });
      creator.withServer(new AWSLambdaServer(moduleExports));
      creator.registerCommand(
        createBasicCommand({ name: 'hi-cmd' }, [], async (ctx) => {
          await ctx.send('hello async lambda');
        })
      );

      const badSigRes = await moduleExports.interactions(
        {
          version: '2.0',
          headers: { 'x-signature-ed25519': '00'.repeat(64), 'x-signature-timestamp': '1700000000' },
          body: JSON.stringify({ type: InteractionType.PING })
        },
        mockContext
      );
      expect(badSigRes.statusCode).to.equal(401);

      const cmdBody = JSON.stringify({
        ...basicInteraction,
        data: { ...basicInteraction.data, name: 'hi-cmd' }
      });
      const cmdRes = await moduleExports.interactions(
        {
          version: '2.0',
          headers: signRequest(cmdBody, keyPair),
          body: cmdBody
        },
        mockContext
      );
      expect(cmdRes.statusCode).to.equal(200);
      expect(JSON.parse(cmdRes.body)).to.deep.include({
        type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE
      });
    });
  });

  describe('streaming mode', () => {
    it('throws a clear error if awslambda response streaming runtime is unavailable', () => {
      delete (globalThis as { awslambda?: unknown }).awslambda;
      expect(() => new AWSLambdaServer({}, 'interactions', { streaming: true })).to.throw(
        /AWS Lambda response streaming requires a streaming Lambda runtime/
      );
    });

    it('wraps the exported handler with awslambda.streamifyResponse', () => {
      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      const { mockRuntime, getStreamifiedFn } = createMockLambdaRuntime(captured);
      (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

      const moduleExports: Record<string, any> = {};
      new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });
      expect(moduleExports.interactions).to.equal(getStreamifiedFn());
    });

    it('returns 400 and closes stream for unsupported event payloads', async () => {
      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      const { mockRuntime } = createMockLambdaRuntime(captured);
      (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });
      server.createEndpoint('/interactions', async () => {});

      const stream = createResponseStream(captured);
      await moduleExports.interactions({ version: '3.0', headers: {} }, stream, mockContext);

      expect(stream.writableEnded).to.equal(true);
      expect(captured.metadata).to.deep.equal({
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' }
      });
      expect(JSON.parse(captured.body.toString('utf8'))).to.have.property('error');
    });

    it('returns 503 and closes stream when no handler is registered', async () => {
      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      const { mockRuntime } = createMockLambdaRuntime(captured);
      (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

      const moduleExports: Record<string, any> = {};
      new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });

      const stream = createResponseStream(captured);
      await moduleExports.interactions({ version: '2.0', headers: {} }, stream, mockContext);

      expect(stream.writableEnded).to.equal(true);
      expect(captured.metadata).to.deep.equal({
        statusCode: 503,
        headers: { 'Content-Type': 'text/plain' }
      });
      expect(captured.body.toString('utf8')).to.equal('Server has no handler.');
    });

    it('returns 400 and closes stream on invalid JSON body', async () => {
      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      const { mockRuntime } = createMockLambdaRuntime(captured);
      (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });
      server.createEndpoint('/interactions', async () => {});

      const stream = createResponseStream(captured);
      await moduleExports.interactions({ version: '2.0', headers: {}, body: 'bad-json' }, stream, mockContext);

      expect(stream.writableEnded).to.equal(true);
      expect(captured.metadata).to.deep.equal({
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' }
      });
      expect(captured.body.toString('utf8')).to.equal('{"error":"Invalid JSON body."}');
    });

    it('supports API Gateway REST API v1 proxy events with multiValueHeaders and base64 body', async () => {
      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      const { mockRuntime } = createMockLambdaRuntime(captured);
      (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });

      let receivedTreq: any;
      server.createEndpoint('/interactions', async (treq, respond) => {
        receivedTreq = treq;
        await respond({ status: 200, body: { type: 1 } });
      });

      const raw = JSON.stringify({ type: 1 });
      const stream = createResponseStream(captured);
      await moduleExports.interactions(
        {
          httpMethod: 'POST',
          headers: { 'X-Signature-Timestamp': '123' },
          multiValueHeaders: { 'X-Multi': ['a', 'b'], 'X-Single': ['only'] },
          body: Buffer.from(raw).toString('base64'),
          isBase64Encoded: true
        },
        stream,
        mockContext
      );

      expect(receivedTreq.headers['x-signature-timestamp']).to.equal('123');
      expect(receivedTreq.headers['x-multi']).to.deep.equal(['a', 'b']);
      expect(receivedTreq.headers['x-single']).to.equal('only');
      expect(receivedTreq.body).to.deep.equal({ type: 1 });
      expect(receivedTreq.rawBody).to.equal(raw);
      expect(receivedTreq.response).to.equal(stream);
      expect(stream.writableEnded).to.equal(true);
      expect(captured.metadata).to.deep.equal({
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' }
      });
      expect(captured.body.toString('utf8')).to.equal('{"type":1}');
    });

    it('streams raw binary multipart body when files are attached (not base64)', async () => {
      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      const { mockRuntime } = createMockLambdaRuntime(captured);
      (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });
      server.createEndpoint('/interactions', async (_treq, respond) => {
        await respond({
          status: 200,
          body: { type: 4, data: { content: 'attached' } },
          files: [{ name: 'test.bin', file: Buffer.from('raw-binary-content') }]
        });
      });

      const stream = createResponseStream(captured);
      await moduleExports.interactions({ version: '2.0', headers: {}, body: '{}' }, stream, mockContext);

      expect(stream.writableEnded).to.equal(true);
      expect((captured.metadata?.headers as Record<string, string>)['Content-Type']).to.include(
        'multipart/form-data; boundary='
      );
      const bodyStr = captured.body.toString('utf8');
      expect(bodyStr).to.include('filename="test.bin"');
      expect(bodyStr).to.include('raw-binary-content');
      expect(bodyStr).to.include('"content":"attached"');
    });

    it('ignores duplicate respond calls and closes with 204 if handler finishes without responding', async () => {
      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      const { mockRuntime } = createMockLambdaRuntime(captured);
      (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });

      server.createEndpoint('/interactions', async () => {});
      const emptyStream = createResponseStream(captured);
      await moduleExports.interactions({ version: '2.0', headers: {}, body: '{}' }, emptyStream, mockContext);
      expect(emptyStream.writableEnded).to.equal(true);
      expect(captured.metadata).to.deep.equal({ statusCode: 204, headers: {} });
      expect(captured.body.length).to.equal(0);

      server.createEndpoint('/interactions', async (_treq, respond) => {
        await respond({ status: 200, body: { first: true } });
        await respond({ status: 500, body: { second: true } });
      });
      const dupStream = createResponseStream(captured);
      await moduleExports.interactions({ version: '2.0', headers: {}, body: '{}' }, dupStream, mockContext);
      expect(captured.metadata).to.deep.equal({
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' }
      });
      expect(captured.body.toString('utf8')).to.equal('{"first":true}');
    });

    it('propagates stream errors instead of hanging', async () => {
      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      (globalThis as { awslambda?: unknown }).awslambda = {
        streamifyResponse: (fn: any) => fn,
        HttpResponseStream: {
          from: () =>
            new Writable({
              write(_chunk, _enc, cb) {
                cb(new Error('stream write failed'));
              }
            })
        }
      };

      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });
      server.createEndpoint('/interactions', async (_treq, respond) => {
        await respond({ status: 200, body: { ok: true } });
      });

      const stream = createResponseStream(captured);
      await expect(
        moduleExports.interactions({ version: '2.0', headers: {}, body: '{}' }, stream, mockContext)
      ).to.be.rejectedWith('stream write failed');
    });

    it('validates HttpResponseStream availability and supports custom streaming export targets', () => {
      (globalThis as { awslambda?: unknown }).awslambda = {
        streamifyResponse: (fn: any) => fn
      };
      expect(() => new AWSLambdaServer({}, 'interactions', { streaming: true })).to.throw(
        /AWS Lambda response streaming requires a streaming Lambda runtime/
      );

      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      const { mockRuntime, getStreamifiedFn } = createMockLambdaRuntime(captured);
      (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

      const customExports: Record<string, any> = {};
      new AWSLambdaServer(customExports, 'customStreaming', { streaming: true });
      expect(customExports.customStreaming).to.equal(getStreamifiedFn());
    });

    it('handles event validation edge cases, null/empty multiValueHeaders, and base64 invalid JSON', async () => {
      const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
      const { mockRuntime } = createMockLambdaRuntime(captured);
      (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });

      let receivedTreq: any;
      server.createEndpoint('/interactions', async (treq, respond) => {
        receivedTreq = treq;
        await respond({ status: 200, body: { ok: true } });
      });

      await moduleExports.interactions(null, createResponseStream(captured), mockContext);
      expect(captured.metadata?.statusCode).to.equal(400);

      await moduleExports.interactions({ httpMethod: 123 }, createResponseStream(captured), mockContext);
      expect(captured.metadata?.statusCode).to.equal(400);

      await moduleExports.interactions(
        {
          version: '2.0',
          headers: {},
          body: Buffer.from('{bad').toString('base64'),
          isBase64Encoded: true
        },
        createResponseStream(captured),
        mockContext
      );
      expect(captured.metadata?.statusCode).to.equal(400);
      expect(captured.body.toString('utf8')).to.equal('{"error":"Invalid JSON body."}');

      await moduleExports.interactions({ version: '1.0', headers: {} }, createResponseStream(captured), mockContext);
      expect(captured.metadata?.statusCode).to.equal(200);
      expect(receivedTreq.rawBody).to.equal('');
      expect(receivedTreq.body).to.deep.equal({});

      await moduleExports.interactions(
        {
          version: undefined,
          httpMethod: 'POST',
          headers: { 'X-Keep': 'existing' },
          multiValueHeaders: { 'X-Keep': [], 'X-Null': null }
        },
        createResponseStream(captured),
        mockContext
      );
      expect(captured.metadata?.statusCode).to.equal(200);
      expect(receivedTreq.headers).to.deep.equal({ 'x-keep': 'existing' });
    });

    it('awaits un-awaited respond flushes and propagates async stream errors', async () => {
      let streamFinishedFlush = false;
      (globalThis as { awslambda?: unknown }).awslambda = {
        streamifyResponse: (fn: any) => fn,
        HttpResponseStream: {
          from: (writable: Writable) => writable
        }
      };

      const asyncStream = new Writable({
        write(_chunk, _enc, cb) {
          setTimeout(() => {
            streamFinishedFlush = true;
            cb();
          }, 15);
        }
      });

      const moduleExports: Record<string, any> = {};
      const server = new AWSLambdaServer(moduleExports, 'interactions', { streaming: true });
      server.createEndpoint('/interactions', async (_treq, respond) => {
        void respond({ status: 401, body: 'Invalid signature' });
      });

      await moduleExports.interactions({ version: '2.0', headers: {}, body: '{}' }, asyncStream, mockContext);
      expect(streamFinishedFlush).to.equal(true);
      expect(asyncStream.writableEnded).to.equal(true);

      const failingAsyncStream = new Writable({
        write(_chunk, _enc, cb) {
          setTimeout(() => cb(new Error('async stream write failed')), 10);
        }
      });

      await expect(
        moduleExports.interactions({ version: '2.0', headers: {}, body: '{}' }, failingAsyncStream, mockContext)
      ).to.be.rejectedWith('async stream write failed');
    });

    describe('end-to-end SlashCreator interaction lifecycle', () => {
      it('handles PING and invalid signature verification', async () => {
        const keyPair = nacl.sign.keyPair();
        const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
        const { mockRuntime } = createMockLambdaRuntime(captured);
        (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

        const moduleExports: Record<string, any> = {};
        const creator = new SlashCreator({
          applicationID: '1',
          publicKey: Buffer.from(keyPair.publicKey).toString('hex')
        });
        creator.withServer(new AWSLambdaServer(moduleExports, 'interactions', { streaming: true }));

        const unverifiedStream = createResponseStream(captured);
        await moduleExports.interactions(
          {
            version: '2.0',
            headers: { 'x-signature-ed25519': '00'.repeat(64), 'x-signature-timestamp': '1700000000' },
            body: JSON.stringify({ type: InteractionType.PING })
          },
          unverifiedStream,
          mockContext
        );
        expect(captured.metadata?.statusCode).to.equal(401);

        const pingBody = JSON.stringify({
          type: InteractionType.PING,
          version: 1,
          application_id: '1',
          id: '1',
          token: 't'
        });
        const pingStream = createResponseStream(captured);
        await moduleExports.interactions(
          {
            version: '2.0',
            headers: signRequest(pingBody, keyPair),
            body: pingBody
          },
          pingStream,
          mockContext
        );
        expect(captured.metadata?.statusCode).to.equal(200);
        expect(JSON.parse(captured.body.toString('utf8'))).to.deep.equal({
          type: InteractionResponseType.PONG
        });
      });

      it('flushes defer() immediately while keeping the handler alive for follow-up send()', async () => {
        const keyPair = nacl.sign.keyPair();
        const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
        const { mockRuntime } = createMockLambdaRuntime(captured);
        (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

        let resolveSlowWork!: () => void;
        let deferCompletedBeforeSlowWork = false;
        const slowWorkEntered = new Promise<void>((resolve) => {
          resolveSlowWork = resolve;
        });

        let releaseSlowWork!: () => void;
        const slowWorkGate = new Promise<void>((resolve) => {
          releaseSlowWork = resolve;
        });

        const moduleExports: Record<string, any> = {};
        const creator = new SlashCreator({
          applicationID: '1',
          publicKey: Buffer.from(keyPair.publicKey).toString('hex'),
          token: '0'
        });

        creator.withServer(new AWSLambdaServer(moduleExports, 'interactions', { streaming: true }));
        creator.registerCommand(
          createBasicCommand({ name: 'slow-cmd' }, [], async (ctx) => {
            await ctx.defer();
            deferCompletedBeforeSlowWork = captured.stream.writableEnded;
            resolveSlowWork();
            await slowWorkGate;
            await ctx.send('edited');
          })
        );

        const patchRequest = editMessage('@original', editedMessage);
        const rawBody = JSON.stringify({
          ...basicInteraction,
          data: { ...basicInteraction.data, name: 'slow-cmd' }
        });
        const stream = createResponseStream(captured);

        let handlerFinished = false;
        const handlerPromise = moduleExports
          .interactions(
            {
              version: '2.0',
              headers: signRequest(rawBody, keyPair),
              body: rawBody
            },
            stream,
            mockContext
          )
          .then(() => {
            handlerFinished = true;
          });

        // Wait until ctx.defer() finishes and slow async work has started.
        await slowWorkEntered;
        await new Promise((resolve) => setTimeout(resolve, 10));

        // Stream MUST already be ended with DEFERRED response while handler stays alive!
        expect(deferCompletedBeforeSlowWork).to.equal(true);
        expect(stream.writableEnded).to.equal(true);
        expect(captured.metadata?.statusCode).to.equal(200);
        expect(JSON.parse(captured.body.toString('utf8'))).to.deep.equal({
          type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
          data: { flags: 0 }
        });
        expect(handlerFinished).to.equal(false);

        // Now finish slow work and assert follow-up edit runs before handler completes.
        releaseSlowWork();
        await handlerPromise;
        expect(handlerFinished).to.equal(true);
        expect(patchRequest.body).to.deep.include({ content: 'edited' });
      });

      it('flushes auto-defer or send() and still completes subsequent sendFollowUp()', async () => {
        const keyPair = nacl.sign.keyPair();
        const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
        const { mockRuntime } = createMockLambdaRuntime(captured);
        (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

        let releaseFollowUp!: () => void;
        const followUpGate = new Promise<void>((resolve) => {
          releaseFollowUp = resolve;
        });

        let notifyInitialSent!: () => void;
        const initialSent = new Promise<void>((resolve) => {
          notifyInitialSent = resolve;
        });

        const moduleExports: Record<string, any> = {};
        const creator = new SlashCreator({
          applicationID: '1',
          publicKey: Buffer.from(keyPair.publicKey).toString('hex'),
          token: '0'
        });

        creator.withServer(new AWSLambdaServer(moduleExports, 'interactions', { streaming: true }));
        creator.registerCommand(
          createBasicCommand({ name: 'followup-cmd' }, [], async (ctx) => {
            await ctx.send('initial');
            notifyInitialSent();
            await followUpGate;
            await ctx.sendFollowUp('follow up!');
          })
        );

        const followUpRequest = createFollowUp(editedMessage);
        const rawBody = JSON.stringify({
          ...basicInteraction,
          data: { ...basicInteraction.data, name: 'followup-cmd' }
        });
        const stream = createResponseStream(captured);

        let handlerFinished = false;
        const handlerPromise = moduleExports
          .interactions(
            {
              version: '2.0',
              headers: signRequest(rawBody, keyPair),
              body: rawBody
            },
            stream,
            mockContext
          )
          .then(() => {
            handlerFinished = true;
          });

        await initialSent;
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(stream.writableEnded).to.equal(true);
        expect(JSON.parse(captured.body.toString('utf8'))).to.deep.include({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE
        });
        expect(handlerFinished).to.equal(false);

        releaseFollowUp();
        await handlerPromise;
        expect(handlerFinished).to.equal(true);
        expect(followUpRequest.body).to.deep.include({ content: 'follow up!' });
      });

      it('flushes 2-second CommandContext auto-defer while keeping handler alive and forwards serverContext', async () => {
        const keyPair = nacl.sign.keyPair();
        const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
        const { mockRuntime } = createMockLambdaRuntime(captured);
        (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

        let capturedServerContext: unknown;
        let commandEnteredResolve!: () => void;
        const commandEntered = new Promise<void>((resolve) => {
          commandEnteredResolve = resolve;
        });
        let releaseCommand!: () => void;
        const commandGate = new Promise<void>((resolve) => {
          releaseCommand = resolve;
        });

        let clockInstalled = true;
        const clock = FakeTimers.install({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          const moduleExports: Record<string, any> = {};
          const creator = new SlashCreator({
            applicationID: '1',
            publicKey: Buffer.from(keyPair.publicKey).toString('hex'),
            token: '0'
          });

          creator.withServer(new AWSLambdaServer(moduleExports, 'interactions', { streaming: true }));
          creator.registerCommand(
            createBasicCommand({ name: 'auto-defer-cmd' }, [], async (ctx) => {
              capturedServerContext = ctx.serverContext;
              commandEnteredResolve();
              await commandGate;
              await ctx.send('edited');
            })
          );

          const patchRequest = editMessage('@original', editedMessage);
          const rawBody = JSON.stringify({
            ...basicInteraction,
            data: { ...basicInteraction.data, name: 'auto-defer-cmd' }
          });
          const stream = createResponseStream(captured);

          let handlerFinished = false;
          const handlerPromise = moduleExports
            .interactions(
              {
                version: '2.0',
                headers: signRequest(rawBody, keyPair),
                body: rawBody
              },
              stream,
              mockContext
            )
            .then(() => {
              handlerFinished = true;
            });

          await commandEntered;
          await clock.tickAsync(2100);

          expect(capturedServerContext).to.equal(mockContext);
          expect(stream.writableEnded).to.equal(true);
          expect(captured.metadata?.statusCode).to.equal(200);
          expect(JSON.parse(captured.body.toString('utf8'))).to.deep.equal({
            type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
            data: { flags: 0 }
          });
          expect(handlerFinished).to.equal(false);

          clock.uninstall();
          clockInstalled = false;
          releaseCommand();
          await handlerPromise;
          expect(handlerFinished).to.equal(true);
          expect(patchRequest.body).to.deep.include({ content: 'edited' });
        } finally {
          if (clockInstalled) clock.uninstall();
        }
      });

      it('flushes 202 empty body for postCallbacks while still completing REST callback', async () => {
        const keyPair = nacl.sign.keyPair();
        const captured: CapturedStreamOutput = { body: Buffer.alloc(0), stream: new PassThrough() };
        const { mockRuntime } = createMockLambdaRuntime(captured);
        (globalThis as { awslambda?: unknown }).awslambda = mockRuntime;

        const moduleExports: Record<string, any> = {};
        const creator = new SlashCreator({
          applicationID: '1',
          publicKey: Buffer.from(keyPair.publicKey).toString('hex'),
          token: '0',
          postCallbacks: true
        });

        creator.withServer(new AWSLambdaServer(moduleExports, 'interactions', { streaming: true }));
        creator.registerCommand(
          createBasicCommand({ name: 'callback-cmd' }, [], async (ctx) => {
            await ctx.send('via rest');
          })
        );

        let callbackBody: unknown;
        (getGlobalDispatcher() as MockAgent)
          .get('https://discord.com')
          .intercept({
            method: 'POST',
            path: `/api/v${API_VERSION}${Endpoints.INTERACTION_CALLBACK(basicInteraction.id, MOCK_TOKEN)}?with_response=true`
          })
          .reply(({ body }) => {
            if (body != null) callbackBody = JSON.parse(String(body));
            return { statusCode: 204, data: '' };
          });

        const rawBody = JSON.stringify({
          ...basicInteraction,
          data: { ...basicInteraction.data, name: 'callback-cmd' }
        });
        const stream = createResponseStream(captured);

        await moduleExports.interactions(
          {
            version: '2.0',
            headers: signRequest(rawBody, keyPair),
            body: rawBody
          },
          stream,
          mockContext
        );

        expect(stream.writableEnded).to.equal(true);
        expect(captured.metadata).to.deep.equal({
          statusCode: 202,
          headers: { 'Content-Type': 'application/json' }
        });
        expect(captured.body.length).to.equal(0);
        expect(callbackBody).to.deep.include({
          type: InteractionResponseType.CHANNEL_MESSAGE_WITH_SOURCE
        });
      });
    });
  });
});
