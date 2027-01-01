import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_STATUSES,
  createDbService,
} from '../src/services/db.js';
import {
  createS3Client,
  createStorageService,
} from '../src/services/storage.js';

describe('createDbService', () => {
  it('initializes issues table with status CHECK constraint', async () => {
    const queries = [];
    const pool = {
      async query(sql, params) {
        queries.push({ sql, params });
        return { rows: [], rowCount: 0 };
      },
    };
    const db = createDbService(pool);
    await db.initDatabase();

    assert.equal(queries.length, 1);
    assert.match(queries[0].sql, /CREATE TABLE IF NOT EXISTS issues/i);
    assert.match(queries[0].sql, /'Menunggu'.*'Diproses'.*'Selesai'/s);
  });

  it('creates, lists, updates status, deletes, and pings database', async () => {
    const calls = [];
    const pool = {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes('INSERT INTO issues')) {
          return {
            rows: [
              {
                id: 1,
                title: params[0],
                description: params[1],
                location: params[2],
                photo_key: params[3],
                status: 'Menunggu',
              },
            ],
            rowCount: 1,
          };
        }
        if (sql.includes('SELECT id')) {
          return { rows: [{ id: 1, title: 'AC Mati' }], rowCount: 1 };
        }
        if (sql.includes('UPDATE issues')) {
          return { rows: [{ id: 1, status: params[0] }], rowCount: 1 };
        }
        if (sql.includes('DELETE FROM issues')) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [{ ok: 1 }], rowCount: 1 };
      },
    };
    const db = createDbService(pool);

    const created = await db.createIssue({
      title: '  AC Mati  ',
      description: '  Panas  ',
      location: '  Lab 2  ',
      photoKey: 'issues/a.jpg',
    });
    assert.equal(created.title, 'AC Mati');
    assert.equal(created.photo_key, 'issues/a.jpg');

    const listed = await db.listIssues(20);
    assert.equal(listed.length, 1);
    assert.equal(calls[1].params[0], 20);

    const updated = await db.updateIssueStatus(1, 'Diproses');
    assert.equal(updated.status, 'Diproses');

    await assert.rejects(() => db.updateIssueStatus(1, 'Invalid'), /Invalid status/);
    assert.deepEqual(ALLOWED_STATUSES, ['Menunggu', 'Diproses', 'Selesai']);

    const deleted = await db.deleteIssue(99);
    assert.equal(deleted, null);

    await db.pingDatabase();
    assert.match(calls.at(-1).sql, /SELECT 1/i);
  });
});

describe('createStorageService', () => {
  it('configures S3Client with forcePathStyle and default region', async () => {
    const client = createS3Client({
      s3Endpoint: 'http://rustfs:9000',
      s3Region: 'us-east-1',
      s3AccessKey: 'ak',
      s3SecretKey: 'sk',
    });
    assert.equal(client.config.forcePathStyle, true);
    assert.equal(await client.config.region(), 'us-east-1');
  });

  it('creates missing bucket and applies public-read policy in initBucket', async () => {
    const commands = [];
    const s3 = {
      async send(cmd) {
        commands.push(cmd);
        if (cmd.constructor.name === 'HeadBucketCommand') {
          const err = new Error('NotFound');
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {};
      },
    };
    const storage = createStorageService(s3, 'issues');
    await storage.initBucket();

    assert.deepEqual(
      commands.map((c) => c.constructor.name),
      ['HeadBucketCommand', 'CreateBucketCommand', 'PutBucketPolicyCommand'],
    );
    const policy = JSON.parse(commands[2].input.Policy);
    assert.equal(policy.Statement[0].Principal, '*');
    assert.deepEqual(policy.Statement[0].Action, ['s3:GetObject']);
    assert.deepEqual(policy.Statement[0].Resource, ['arn:aws:s3:::issues/*']);
  });

  it('skips CreateBucket if bucket exists and handles upload, delete, and ping', async () => {
    const commands = [];
    const s3 = {
      async send(cmd) {
        commands.push(cmd);
        return {};
      },
    };
    const storage = createStorageService(s3, 'issues');
    await storage.initBucket();
    await storage.uploadPhoto({
      key: 'issues/1.jpg',
      body: Buffer.from([1, 2, 3]),
      contentType: 'image/jpeg',
    });
    await storage.deletePhoto('issues/1.jpg');
    await storage.pingStorage();

    assert.deepEqual(
      commands.map((c) => c.constructor.name),
      [
        'HeadBucketCommand',
        'PutBucketPolicyCommand',
        'PutObjectCommand',
        'DeleteObjectCommand',
        'HeadBucketCommand',
      ],
    );
    assert.equal(commands[2].input.Key, 'issues/1.jpg');
    assert.equal(commands[2].input.ContentType, 'image/jpeg');
  });
});
