import { Response, Server, ServerRequestHandler } from '../server';
import { joinHeaders, splitHeaders } from '../util/lambdaHeaders';
// @ts-ignore
import type {
  APIGatewayProxyEvent,
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  Context
} from 'aws-lambda';
import type { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { MultipartData } from '../util/multipartData';

/** Options for constructing an {@link AWSLambdaServer}. */
export interface AWSLambdaServerOptions {
  /**
   * Whether to enable AWS Lambda response streaming (`awslambda.streamifyResponse`).
   * Requires invoking the Lambda via a streaming-capable trigger such as a Lambda Function URL
   * (`InvokeMode: RESPONSE_STREAM`) or an API Gateway REST API with streaming enabled
   * (`responseTransferMode: STREAM`). API Gateway HTTP APIs (v2) do not support response streaming.
   */
  streaming?: boolean;
}

type LambdaEvent = APIGatewayProxyEventV2 | APIGatewayProxyEvent;

interface SerializedPayload {
  statusCode: number;
  headers: Record<string, string>;
  body?: string | Buffer;
  isBase64Encoded?: boolean;
}

function getAWSLambdaRuntime(): typeof awslambda | undefined {
  return (globalThis as { awslambda?: typeof awslambda }).awslambda;
}

/**
 * A server for AWS Lambda proxy integrations
 * @see https://aws.amazon.com/lambda/
 * @see https://aws.amazon.com/api-gateway/
 */
export class AWSLambdaServer extends Server {
  private _handler?: ServerRequestHandler;

  /**
   * @param moduleExports The exports for your module, must be `module.exports`
   * @param target The name of the exported lambda handler (buffered mode supports payload version 2.0; streaming mode supports v1.0 and v2.0)
   * @param opts Additional options for configuring the Lambda server
   */
  constructor(moduleExports: any, target = 'interactions', opts?: AWSLambdaServerOptions) {
    super({ alreadyListening: true });

    if (opts?.streaming) {
      const runtime = getAWSLambdaRuntime();
      if (typeof runtime?.streamifyResponse !== 'function' || typeof runtime?.HttpResponseStream?.from !== 'function') {
        throw new Error(
          'AWS Lambda response streaming requires a streaming Lambda runtime (`awslambda.streamifyResponse` is not available).'
        );
      }
      moduleExports[target] = runtime.streamifyResponse(this._onStreamingRequest.bind(this));
    } else {
      moduleExports[target] = this._onRequest.bind(this);
    }
  }

  // --- 1. Shared Request Parsing ---

  private _parseEvent(event: LambdaEvent) {
    const headers = splitHeaders(event.headers);
    if ('multiValueHeaders' in event && event.multiValueHeaders) {
      for (const [key, value] of Object.entries(event.multiValueHeaders)) {
        if (Array.isArray(value) && value.length > 0) {
          headers[key.toLowerCase()] = value.length === 1 ? value[0] : value;
        }
      }
    }

    const rawBody = event.body
      ? event.isBase64Encoded
        ? Buffer.from(event.body, 'base64').toString('utf8')
        : event.body
      : '';

    const body = rawBody ? JSON.parse(rawBody) : {};
    return { headers, rawBody, body };
  }

  // --- 2. Shared Response Serialization ---

  private _serializeResponse(response: Response, encodeBinaryAsBase64: boolean): SerializedPayload {
    const headers = joinHeaders(response.headers);
    const statusCode = response.status || 200;

    if (response.files) {
      const data = new MultipartData();
      headers['Content-Type'] = `multipart/form-data; boundary=${data.boundary}`;
      for (const i in response.files) {
        data.attach(`files[${i}]`, response.files[i].file, response.files[i].name);
      }
      data.attach('payload_json', JSON.stringify(response.body));

      const rawBuffer = Buffer.concat(data.finish());
      return {
        statusCode,
        headers,
        body: encodeBinaryAsBase64 ? rawBuffer.toString('base64') : rawBuffer,
        isBase64Encoded: encodeBinaryAsBase64
      };
    }

    // Content-Type is not set automatically when overwriting headers
    headers['Content-Type'] = 'application/json';
    return {
      statusCode,
      headers,
      body: response.body ? JSON.stringify(response.body) : undefined
    };
  }

  // --- 3. Buffered Mode Handler ---

  private async _onRequest(
    event: APIGatewayProxyEventV2,
    context: Context
  ): Promise<APIGatewayProxyStructuredResultV2> {
    if (event?.version !== '2.0') {
      throw new Error('Only payload format version 2.0 is supported.');
    }
    if (!this._handler) {
      return { statusCode: 503, body: 'Server has no handler.' };
    }

    let parsed: ReturnType<AWSLambdaServer['_parseEvent']>;
    try {
      parsed = this._parseEvent(event);
    } catch {
      return {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Invalid JSON body.' })
      };
    }

    let responded = false;
    let result: APIGatewayProxyStructuredResultV2 | undefined;
    try {
      await this._handler(
        { ...parsed, request: event, response: null },
        async (response) => {
          if (responded) return;
          responded = true;
          const payload = this._serializeResponse(response, true);
          result = {
            statusCode: payload.statusCode,
            headers: payload.headers,
            body: payload.body as string | undefined,
            ...(payload.isBase64Encoded ? { isBase64Encoded: true } : {})
          };
        },
        context
      );
    } catch (e) {
      if (!responded) throw e;
    }

    return result ?? { statusCode: 204 };
  }

  // --- 4. Streaming Mode Handler ---

  private _isSupportedStreamingEvent(event: unknown): event is LambdaEvent {
    if (typeof event !== 'object' || event === null) return false;
    if ('version' in event && event.version !== undefined) {
      return event.version === '2.0' || event.version === '1.0';
    }
    return 'httpMethod' in event && typeof event.httpMethod === 'string';
  }

  private async _writeStream(responseStream: Writable, payload: SerializedPayload): Promise<void> {
    const runtime = getAWSLambdaRuntime();
    if (!runtime?.HttpResponseStream?.from) {
      throw new Error('`awslambda.HttpResponseStream.from` is not available.');
    }
    const stream = runtime.HttpResponseStream.from(responseStream, {
      statusCode: payload.statusCode,
      headers: payload.headers
    });
    const streamFinished = finished(stream);
    if (payload.body !== undefined) stream.write(payload.body);
    stream.end();
    await streamFinished;
  }

  private async _onStreamingRequest(
    event: LambdaEvent,
    responseStream: awslambda.HttpResponseStream,
    context: Context
  ): Promise<void> {
    if (!this._isSupportedStreamingEvent(event)) {
      return this._writeStream(responseStream, {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Only API Gateway v1/v2 or Lambda Function URL events are supported.' })
      });
    }
    if (!this._handler) {
      return this._writeStream(responseStream, {
        statusCode: 503,
        headers: { 'Content-Type': 'text/plain' },
        body: 'Server has no handler.'
      });
    }

    let parsed: ReturnType<AWSLambdaServer['_parseEvent']>;
    try {
      parsed = this._parseEvent(event);
    } catch {
      return this._writeStream(responseStream, {
        statusCode: 400,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ error: 'Invalid JSON body.' })
      });
    }

    let responded = false;
    let responsePromise: Promise<void> | undefined;
    await this._handler(
      { ...parsed, request: event, response: responseStream },
      async (response) => {
        if (responded) return;
        responded = true;
        const payload = this._serializeResponse(response, false);
        const writePromise = this._writeStream(responseStream, payload);
        writePromise.catch(() => {});
        responsePromise = writePromise;
        await writePromise;
      },
      context
    );

    if (responsePromise) {
      await responsePromise;
    } else if (!responded && !responseStream.writableEnded && !responseStream.destroyed) {
      await this._writeStream(responseStream, { statusCode: 204, headers: {} });
    }
  }

  /** @private */
  createEndpoint(path: string, handler: ServerRequestHandler) {
    this._handler = handler;
  }
}
