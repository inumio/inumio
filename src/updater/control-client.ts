import http from 'node:http';
import type { UpdateControllerStatus, UpdateHistoryView, UpdateJobView } from '../shared/updater.js';

export class UpdateControlError extends Error {
  readonly status: number | undefined;
  readonly code: string | undefined;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = 'UpdateControlError';
    this.status = status;
    this.code = code;
  }
}

interface Response {
  status: number;
  body: Record<string, unknown>;
}

/**
 * The unprivileged application's client for the root controller socket. The socket is
 * restricted by filesystem permissions to the application group; this client never
 * retries a mutating request and never treats a lost response as success.
 */
export class UpdateControlClient {
  private readonly socketPath: string;
  private readonly timeoutMs: number;

  constructor(socketPath: string, options: { timeoutMs?: number } = {}) {
    this.socketPath = socketPath;
    this.timeoutMs = options.timeoutMs ?? 5_000;
  }

  private request(method: string, path: string, body?: unknown): Promise<Response> {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
      const request = http.request(
        {
          socketPath: this.socketPath,
          method,
          path,
          headers: {
            accept: 'application/json',
            ...(data
              ? { 'content-type': 'application/json', 'content-length': String(data.length) }
              : {}),
            connection: 'close',
          },
          timeout: this.timeoutMs,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > 1024 * 1024) {
              request.destroy(new Error('the update controller response is too large'));
              return;
            }
            chunks.push(chunk);
          });
          response.on('end', () => {
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                reject(new UpdateControlError('the update controller returned an invalid response'));
                return;
              }
              resolve({ status: response.statusCode ?? 0, body: parsed as Record<string, unknown> });
            } catch {
              reject(new UpdateControlError('the update controller returned unreadable JSON'));
            }
          });
        },
      );
      request.on('timeout', () => request.destroy(new Error('the update controller did not answer')));
      request.on('error', (error) => {
        reject(new UpdateControlError(error.message));
      });
      if (data) request.write(data);
      request.end();
    });
  }

  private static fail(response: Response): never {
    const message =
      typeof response.body.error === 'string' ? response.body.error : 'the update controller refused the request';
    const code = typeof response.body.code === 'string' ? response.body.code : undefined;
    throw new UpdateControlError(message, response.status, code);
  }

  async status(): Promise<UpdateControllerStatus> {
    const response = await this.request('GET', '/v1/status');
    if (response.status !== 200) UpdateControlClient.fail(response);
    if (response.body.ok !== true || !Array.isArray(response.body.jobs)) {
      throw new UpdateControlError('the update controller returned an incomplete status');
    }
    return response.body as unknown as UpdateControllerStatus;
  }

  async createJob(input: {
    preparationId: string;
    expectedManifestSha256: string;
    intermediate?: Array<{ preparationId: string; expectedManifestSha256: string }>;
  }): Promise<UpdateJobView> {
    const response = await this.request('POST', '/v1/jobs', input);
    if (response.status !== 202) UpdateControlClient.fail(response);
    const job = response.body.job;
    if (!job || typeof job !== 'object') {
      throw new UpdateControlError('the update controller returned an incomplete job');
    }
    return job as UpdateJobView;
  }

  async history(): Promise<UpdateHistoryView> {
    const response = await this.request('GET', '/v1/history');
    if (response.status !== 200) UpdateControlClient.fail(response);
    if (response.body.ok !== true || !Array.isArray(response.body.jobs)) {
      throw new UpdateControlError('the update controller returned an incomplete history');
    }
    return response.body as unknown as UpdateHistoryView;
  }

  async rollback(
    snapshotJobId: string,
    releasePreparation?: { preparationId: string; expectedManifestSha256: string },
  ): Promise<UpdateJobView> {
    const response = await this.request('POST', '/v1/rollbacks', {
      snapshotJobId,
      ...(releasePreparation ?? {}),
    });
    if (response.status !== 202) UpdateControlClient.fail(response);
    const job = response.body.job;
    if (!job || typeof job !== 'object') {
      throw new UpdateControlError('the update controller returned an incomplete job');
    }
    return job as UpdateJobView;
  }

  async job(id: string): Promise<UpdateJobView> {
    const response = await this.request('GET', `/v1/jobs/${encodeURIComponent(id)}`);
    if (response.status !== 200) UpdateControlClient.fail(response);
    const job = response.body.job;
    if (!job || typeof job !== 'object') {
      throw new UpdateControlError('the update controller returned an incomplete job');
    }
    return job as UpdateJobView;
  }
}
