import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createStripeEventMethods, type StripeEventMethods } from './stripeEvent';
import stripeEventSchema from '~/schema/stripeEvent';

let mongoServer: MongoMemoryServer;
let methods: StripeEventMethods;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  if (!mongoose.models.StripeEvent) {
    mongoose.model('StripeEvent', stripeEventSchema);
  }
  methods = createStripeEventMethods(mongoose);
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

beforeEach(async () => {
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((model) => model.createIndexes()));
});

async function createEvent(eventId: string, type: string, processedAt?: Date) {
  return mongoose.models.StripeEvent.create({
    eventId,
    type,
    ...(processedAt ? { processedAt } : {}),
  });
}

describe('listStripeEvents', () => {
  it('returns events newest first with id, eventId, type and timestamps', async () => {
    await createEvent('evt_1', 'checkout.session.completed', new Date('2024-01-01T00:00:00Z'));
    await createEvent('evt_2', 'customer.subscription.updated', new Date('2024-01-02T00:00:00Z'));
    const events = await methods.listStripeEvents();
    expect(events.map((e) => e.eventId)).toEqual(['evt_2', 'evt_1']);
    expect(events[0]).toMatchObject({
      eventId: 'evt_2',
      type: 'customer.subscription.updated',
      processedAt: new Date('2024-01-02T00:00:00Z'),
    });
    expect(typeof events[0].id).toBe('string');
    expect(events[0].createdAt).toBeInstanceOf(Date);
  });

  it('caps the list at 100', async () => {
    const creates = Array.from({ length: 105 }, (_, i) =>
      createEvent(`evt_${i}`, 'charge.succeeded'),
    );
    await Promise.all(creates);
    expect(await methods.listStripeEvents(100)).toHaveLength(100);
    expect(await methods.listStripeEvents(200)).toHaveLength(100);
    expect(await methods.listStripeEvents(2)).toHaveLength(2);
    expect(await methods.listStripeEvents()).toHaveLength(50);
  });

  it('returns an empty list when no events were processed', async () => {
    expect(await methods.listStripeEvents()).toEqual([]);
  });
});
