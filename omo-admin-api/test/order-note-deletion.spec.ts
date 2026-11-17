import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import { RepositoryService } from '../src/database/repository.service';

const input = { orderId: 'order-a', noteId: 'note-a', scenicAreaId: 'tianmashan', actorId: 'admin-a', requestId: 'request-a' };
const note = { _id: 'note-a', id: 'note-a', orderId: 'order-a', scenicAreaId: 'tianmashan', content: '本轮删除测试', createdAt: new Date().toISOString(), createdBy: '测试管理员' };

function cloudRepository(document = note, failure?: 'audit' | 'remove') {
  const repository = new RepositoryService(new ConfigService({ DATA_DRIVER: 'memory' }));
  let rows: Record<string, Record<string, any>> = {
    trips: { 'order-a': { _id: 'order-a', scenicAreaId: 'tianmashan' } },
    admin_order_notes: { [document._id]: structuredClone(document) },
    admin_audit_logs: {},
  };
  const database = {
    async runTransaction(operation: (transaction: any) => Promise<void>) {
      const pending = structuredClone(rows);
      const transaction = {
        collection(name: string) {
          return {
            doc(id: string) {
              return {
                async get() { return { data: pending[name][id] ? [structuredClone(pending[name][id])] : [] }; },
                async set(value: any) {
                  if (failure === 'audit') throw new Error('audit write failed');
                  pending[name][id] = structuredClone(value);
                },
                async remove() {
                  if (failure === 'remove') throw new Error('note remove failed');
                  delete pending[name][id];
                },
              };
            },
            where(condition: Record<string, string>) {
              return { limit: (limit: number) => ({ get: async () => ({ data: Object.values(pending[name]).filter(row => Object.entries(condition).every(([key, value]) => row[key] === value)).slice(0, limit) }) }) };
            },
          };
        },
      };
      await operation(transaction);
      rows = pending;
    },
  };
  vi.spyOn(repository, 'isCloudbase').mockReturnValue(true);
  vi.spyOn(repository, 'initialize').mockImplementation(() => undefined);
  (repository as any).db = database;
  return { repository, rows: () => rows };
}

describe('atomic order note deletion', () => {
  it.each([
    ['id', note],
    ['legacy _id', { ...note, id: undefined }],
    ['legacy document key', { ...note, _id: 'legacy-document' }],
  ])('deletes %s notes and audits only once when retried', async (_, document) => {
    const { repository, rows } = cloudRepository(document as typeof note);
    await repository.deleteOrderNote(input);
    await repository.deleteOrderNote(input);
    expect(Object.values(rows().admin_order_notes)).toEqual([]);
    const audits = Object.values(rows().admin_audit_logs);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: input.actorId, action: 'order.note_deleted', targetId: input.orderId, scenicAreaId: input.scenicAreaId, requestId: input.requestId, detail: { noteId: input.noteId, contentLength: note.content.length } });
    expect(audits[0].detail).not.toHaveProperty('content');
  });

  it.each(['audit', 'remove'] as const)('rolls back the whole transaction on %s failure', async failure => {
    const { repository, rows } = cloudRepository(note, failure);
    await expect(repository.deleteOrderNote(input)).rejects.toThrow();
    expect(rows().admin_order_notes['note-a']).toEqual(note);
    expect(Object.values(rows().admin_audit_logs)).toEqual([]);
  });

  it.each([
    { ...note, orderId: 'another-order' },
    { ...note, scenicAreaId: 'another-scenic' },
  ])('rejects notes outside the parent order and scenic', async document => {
    const { repository, rows } = cloudRepository(document);
    await expect(repository.deleteOrderNote(input)).rejects.toThrow('备注不存在或不属于当前订单');
    expect(rows().admin_order_notes['note-a']).toEqual(document);
    expect(Object.values(rows().admin_audit_logs)).toEqual([]);
  });

  it('keeps memory-driver deletion idempotent under simultaneous retries', async () => {
    const repository = new RepositoryService(new ConfigService({ DATA_DRIVER: 'memory' }));
    const added = await repository.appendOrderNote({ orderId: input.orderId, scenicAreaId: input.scenicAreaId, content: note.content, createdAt: note.createdAt, createdBy: note.createdBy });
    await Promise.all([repository.deleteOrderNote({ ...input, noteId: added.id }), repository.deleteOrderNote({ ...input, noteId: added.id })]);
    expect(await repository.listOrderNotes(input.orderId)).toEqual([]);
    expect((repository as any).audits).toHaveLength(1);
  });
});
