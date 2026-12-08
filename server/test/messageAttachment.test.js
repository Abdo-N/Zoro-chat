import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DB_PATH = ':memory:';
const [{ sendMessage, ServiceError }, usersRepo] = await Promise.all([
  import('../src/services/messageService.js'),
  import('../src/db/usersRepo.js'),
]);

test('message service stores a supported image attachment with optional text', async () => {
  const sender = usersRepo.createUser('attachment_sender', 'hash');
  const recipient = usersRepo.createUser('attachment_recipient', 'hash');
  const attachment = {
    mimeType: 'image/gif',
    fileName: 'wave.gif',
    data: Buffer.from('GIF89a').toString('base64'),
  };

  const result = await sendMessage(sender.id, {
    uuid: 'gif-service-test',
    recipient_id: recipient.id,
    group_id: null,
    body: '',
    sent_at: '2026-12-08T00:00:00.000Z',
    attachment,
  });

  assert.equal(result.created, true);
  assert.equal(result.message.body, '');
  assert.deepEqual(result.message.attachment, attachment);
});

test('message service rejects unsupported or mismatched attachment data', async () => {
  const sender = usersRepo.createUser('invalid_attachment_sender', 'hash');
  const recipient = usersRepo.createUser('invalid_attachment_recipient', 'hash');
  const base = {
    senderId: sender.id,
    recipient_id: recipient.id,
    group_id: null,
    body: '',
    sent_at: '2026-12-08T00:00:00.000Z',
  };

  await assert.rejects(sendMessage(base.senderId, {
    ...base,
    uuid: 'invalid-type-test',
    attachment: {
      mimeType: 'image/svg+xml',
      fileName: 'image.svg',
      data: Buffer.from('<svg/>').toString('base64'),
    },
  }), ServiceError);

  await assert.rejects(sendMessage(base.senderId, {
    ...base,
    uuid: 'mismatched-type-test',
    attachment: {
      mimeType: 'image/png',
      fileName: 'fake.png',
      data: Buffer.from('GIF89a').toString('base64'),
    },
  }), /does not match/);
});
